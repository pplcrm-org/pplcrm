import { donationDocumentEmail } from '../../lib/mail/messages/supporter';
import { statementsReadyEmail } from '../../lib/mail/messages/staff';
import crypto from 'node:crypto';
import type { Kysely } from 'kysely';
import { sql } from 'kysely';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { DonationReceiptsController } from '../../modules/donations/receipts/controller';
import { donorAddressLines } from '../../modules/donations/receipts/services/receipt-pdf.service';
import {
  coverageYearRef,
  ReceiptsRepo,
  type ReceiptRow,
  type StatementRunRow,
} from '../../modules/donations/repositories/receipts.repo';
import { logger } from '../../logger';
import { torontoDateString, UnprintableTextError } from '../../lib/pdf/pdf-common';
import { buildStatementPdf } from '../../lib/pdf/statement-pdf';
import { TransactionalEmailService, type MailAttachment } from '../../lib/mail/transactional-mail.service';
import {
  TransactionalSendBlockedError,
  type TransactionalSendBlockReason,
} from '../../lib/mail/transactional-send-guard';
import { StorageService } from '../../lib/storage.service';
import { notificationEnabled } from '../../lib/profile-preferences';
import { findUserToNotify } from '../../lib/tenant-members';
import { OUTSIDE_SERVICE_MAX_ATTEMPTS, outsideServiceRetryDelayMs } from '../../lib/jobs/job-errors';
import type { JobFailureHook } from '../../lib/jobs/job-failure-hook';
import type { JobPayloadOf } from '../../lib/jobs/job-payloads';
import { queueUnusedUploadCleanup } from '../../lib/jobs/unused-upload-queue';

/**
 * Donation-document jobs: acknowledge a gift the moment it commits, render + email one document,
 * and the year-end batch. All PDF and mail work lives here in the worker — attachments only exist
 * on the direct sendMail path, and payment webhooks / tRPC mutations must never wait on (or fail
 * because of) a PDF.
 */

/** Donors handled per execution before yielding the worker slot (newsletter-batch rationale). */
const STATEMENT_BATCH_DONORS = 50;
/** Continuation delay when the hourly contact-mail cap blocks a send (rolling window frees up). */
const RATE_CAP_DEFER_MS = 20 * 60 * 1000;
/**
 * How long a cap-blocked donor email keeps being retried before it is left to staff. The cap is a
 * rolling hour, so a document that is still blocked a day after it was issued is not waiting on the
 * window to move — the workspace is sending more than its cap allows, and re-queueing the job every
 * twenty minutes forever would never deliver it. The PDF is stored throughout, so staff can
 * download the document and send it by hand.
 */
const RATE_CAP_DEFER_WINDOW_MS = 24 * 60 * 60 * 1000;

const mailService = new TransactionalEmailService({ defaultAudience: 'contact' });

// ── Acknowledge a gift ──────────────────────────────────────────────────────

export async function handleIssueDonationAcknowledgement(
  job: JobPayloadOf<'issue-donation-acknowledgement'>,
): Promise<void> {
  const controller = new DonationReceiptsController();
  const { receipt, skipped } = await controller.issueAcknowledgement(job.tenant_id, job.donation_id, job.user_id);
  if (receipt) {
    logger.info(
      { tenantId: job.tenant_id, donationId: job.donation_id, number: receipt.receipt_number },
      'Acknowledged donation',
    );
  } else {
    // Deliberately success, not failure: the reasons an acknowledgement is skipped (gift reversed,
    // no donor linked) are not fixed by retrying.
    logger.info({ tenantId: job.tenant_id, donationId: job.donation_id, skipped }, 'Acknowledgement skipped');
  }
}

/** Gifts acknowledged per execution before yielding the worker slot. */
const BACKFILL_BATCH_GIFTS = 100;

/**
 * One-time sweep giving a receipt to gifts recorded before acknowledgements existed.
 *
 * Nothing is emailed. The PDF is stored and the row appears in the ledger, which is the whole
 * point — a donor receiving a receipt for a gift from four months ago would be worse than the gap.
 *
 * Enqueued once per workspace by the migration that introduced it. On a workspace whose gifts are
 * all already acknowledged, the first pass finds nothing and the job ends.
 */
export async function handleBackfillDonationAcknowledgements(
  job: JobPayloadOf<'backfill-donation-acknowledgements'>,
  db: Kysely<Models>,
): Promise<void> {
  const controller = new DonationReceiptsController();
  const repo = new ReceiptsRepo();
  const gifts = await repo.listUnacknowledgedDonations(job.tenant_id, job.cursor ?? null, BACKFILL_BATCH_GIFTS);
  if (gifts.length === 0) {
    logger.info({ tenantId: job.tenant_id }, 'Acknowledgement backfill finished');
    return;
  }

  let acknowledged = 0;
  let cursor = job.cursor ?? null;
  for (const gift of gifts) {
    const { receipt, skipped } = await controller.issueAcknowledgement(job.tenant_id, String(gift.id), job.user_id, {
      email: false,
    });
    if (receipt) acknowledged += 1;
    else logger.info({ tenantId: job.tenant_id, donationId: gift.id, skipped }, 'Backfill skipped a gift');
    cursor = String(gift.id);
  }
  logger.info({ tenantId: job.tenant_id, acknowledged, cursor }, 'Acknowledgement backfill batch done');

  // Always continue: a gift the loop skipped stays unacknowledged, so the cursor — not an empty
  // result — is what moves the sweep forward. The next pass ends it when nothing is left.
  await db
    .insertInto('background_jobs')
    .values({
      tenant_id: job.tenant_id,
      queue: 'default',
      status: 'pending',
      payload: JSON.stringify({ ...job, cursor }),
      run_at: new Date(),
      max_attempts: 3,
    })
    .execute();
}

// ── Render + deliver one document ───────────────────────────────────────────

/**
 * The year a document covers, for anything a donor reads. `year` is the numbering year and is the
 * issue year on numbered receipts; `coverage_year` is NULL only on rows written before that column
 * existed, where `year` was the covered year.
 */
function coveredYear(receipt: ReceiptRow): number {
  return receipt.coverage_year ?? receipt.year;
}

function receiptFilename(receipt: ReceiptRow): string {
  if (receipt.kind === 'statement') return `Giving-statement-${coveredYear(receipt)}.pdf`;
  const number = (receipt.receipt_number ?? String(receipt.id)).replace(/[^A-Za-z0-9-]/g, '');
  return receipt.kind === 'acknowledgement' ? `Donation-receipt-${number}.pdf` : `Receipt-${number}.pdf`;
}

async function buildPdf(
  controller: DonationReceiptsController,
  tenantId: string,
  receipt: ReceiptRow,
): Promise<Buffer> {
  if (receipt.kind === 'acknowledgement') return controller.buildPdfForAcknowledgement(tenantId, receipt);
  if (receipt.kind !== 'statement') return controller.buildPdfForReceipt(tenantId, receipt);

  const issuer = (
    receipt.issuer_snapshot && typeof receipt.issuer_snapshot === 'object' ? receipt.issuer_snapshot : {}
  ) as { org_legal_name?: string; org_address?: string };
  return buildStatementPdf({
    year: coveredYear(receipt),
    orgName: issuer.org_legal_name ?? '',
    orgAddress: issuer.org_address,
    donorName: receipt.donor_name,
    donorAddressLines: donorAddressLines(receipt),
    gifts: await controller.getStatementGifts(tenantId, receipt.id),
    totalCents: receipt.amount_cents,
    currency: receipt.currency,
    generatedAt: new Date(receipt.issued_at),
  });
}

/** Donor-facing subject, heading and opening line, by document kind. */
function donorMailCopy(receipt: ReceiptRow, orgName: string): { subject: string; heading: string; intro: string } {
  const number = receipt.receipt_number ? ` (${receipt.receipt_number})` : '';
  switch (receipt.kind) {
    case 'statement':
      return {
        subject: `Your ${coveredYear(receipt)} giving statement from ${orgName}`,
        heading: `Your ${coveredYear(receipt)} giving statement`,
        intro: `Thank you for supporting ${orgName}. A summary of the gifts you made in ${coveredYear(receipt)} is attached as a PDF.`,
      };
    case 'acknowledgement':
      return {
        subject: `Your donation receipt from ${orgName}`,
        heading: 'Thank you for your gift',
        intro: `Your receipt${number} from ${orgName} is attached as a PDF. It is not an official receipt for income tax purposes.`,
      };
    default:
      return {
        subject: `Your official tax receipt from ${orgName}`,
        heading: 'Thank you for your gift',
        intro: `Your official tax receipt${number} from ${orgName} is attached as a PDF. Keep it for your tax return.`,
      };
  }
}

/** The receipt was cancelled or otherwise changed after its PDF was drawn, so that PDF is wrong. */
class ReceiptChangedError extends Error {
  constructor() {
    super('The receipt changed while its PDF was drawn.');
    this.name = 'ReceiptChangedError';
  }
}

function readReceipt(db: Kysely<Models>, tenantId: string, receiptId: string): Promise<ReceiptRow | undefined> {
  return db
    .selectFrom('donation_receipts')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('id', '=', receiptId)
    .executeTakeFirst();
}

/**
 * Store the PDF of one document if it has none yet, and return the row as it then stands.
 *
 * The PDF is drawn and uploaded before the transaction starts, so a slow storage account does not
 * hold a database connection. The transaction then decides whether the upload is used. Two callers can
 * reach the same receipt at once: issuing an official receipt queues a render-receipt-pdf job, and the
 * year-end batch renders the same receipt straight away. Both may upload; an advisory lock keyed on the
 * receipt makes them take turns to record the file, and the second one finds the first one's and
 * deletes its own. A `delete-unused-upload` job queued before the upload removes a file left behind by a
 * process that stopped in between.
 */
async function ensureReceiptFile(
  db: Kysely<Models>,
  controller: DonationReceiptsController,
  tenantId: string,
  receiptId: string,
  userId: string | null,
): Promise<ReceiptRow | undefined> {
  const drawn = await readReceipt(db, tenantId, receiptId);
  if (!drawn || drawn.file_id) return drawn;

  const pdf = await buildPdf(controller, tenantId, drawn);
  const storageKey = `receipts/${tenantId}/${crypto.randomUUID()}.pdf`;
  await queueUnusedUploadCleanup(tenantId, storageKey);
  await new StorageService().upload(storageKey, pdf, 'application/pdf');

  try {
    const { receipt, used } = await recordReceiptFile(db, tenantId, drawn, userId, { pdf, storageKey });
    if (!used) await deleteUnusedReceiptFile(tenantId, storageKey);
    return receipt;
  } catch (err) {
    // After any other failure it is not certain that nothing was stored, so the queued job decides.
    if (err instanceof ReceiptChangedError) await deleteUnusedReceiptFile(tenantId, storageKey);
    throw err;
  }
}

/** Point the receipt at its uploaded PDF, unless it has one by now. */
async function recordReceiptFile(
  db: Kysely<Models>,
  tenantId: string,
  drawn: ReceiptRow,
  userId: string | null,
  upload: { pdf: Buffer; storageKey: string },
): Promise<{ receipt: ReceiptRow | undefined; used: boolean }> {
  const receiptId = String(drawn.id);
  return db.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtext(${`receipt-file:${receiptId}`}))`.execute(trx);
    const current = await readReceipt(trx, tenantId, receiptId);
    if (!current || current.file_id) return { receipt: current, used: false };

    const fileRow = await trx
      .insertInto('files')
      .values({
        tenant_id: tenantId,
        filename: receiptFilename(drawn),
        mime_type: 'application/pdf',
        size_bytes: upload.pdf.length,
        storage_key: upload.storageKey,
        sha256_hex: crypto.createHash('sha256').update(upload.pdf).digest('hex'),
        uploaded_by: userId ?? drawn.createdby_id,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const fileId = String(fileRow.id);
    const saved = await trx
      .updateTable('donation_receipts')
      // Storing the PDF clears any earlier failure, as ReceiptsRepo.setFile does.
      .set({ file_id: fileId, pdf_failed_at: null, pdf_error: null, updated_at: new Date() })
      .where('tenant_id', '=', tenantId)
      .where('id', '=', receiptId)
      .where('status', '=', drawn.status)
      .executeTakeFirst();
    // Cancelled while it was drawn: this PDF lacks the CANCELLED mark. The job is tried again, and the
    // cancellation queued a drawing of its own.
    if (saved.numUpdatedRows === 0n) throw new ReceiptChangedError();
    return { receipt: { ...current, file_id: fileId }, used: true };
  });
}

/** Best effort: the job queued before the upload tries again a day later. */
async function deleteUnusedReceiptFile(tenantId: string, storageKey: string): Promise<void> {
  try {
    await new StorageService().delete(storageKey);
  } catch (err) {
    logger.warn({ err, tenantId, storageKey }, 'An unused receipt PDF was not deleted yet');
  }
}

/**
 * Idempotent render-then-email for one document: a retry re-enters wherever it left off (file
 * exists → skip to email; emailed_at set → done). Safe to call twice at once for the same receipt:
 * the render and the email are each serialized by an advisory lock on the receipt, and the row is
 * re-read under the lock. Returns what happened; rethrows TransactionalSendBlockedError so the
 * caller can decide between deferring and dropping.
 *
 * emailed_at is written only AFTER the send succeeds, inside the same lock. A failed send leaves it
 * empty, so the retry or the next pass offers the document again. A process killed after the
 * provider accepted the message but before the commit leaves it empty too, and the donor may get
 * the document twice — the operator's choice: a rare duplicate over a receipt that shows as
 * emailed but never arrived.
 */
export async function renderAndDeliverReceipt(
  db: Kysely<Models>,
  tenantId: string,
  receiptId: string,
  opts: { email: boolean; userId: string | null },
): Promise<'emailed' | 'stored' | 'missing'> {
  const controller = new DonationReceiptsController();
  const current = await ensureReceiptFile(db, controller, tenantId, receiptId, opts.userId);
  if (!current) return 'missing';

  // A receipt cancelled between issue and this job must not be emailed — the donor would get a
  // thank-you for a reversed gift. The PDF above is still rendered and stored (a cancelled document
  // stays downloadable, stamped CANCELLED); only the email is skipped.
  if (!opts.email || current.status !== 'issued' || current.emailed_at || !current.donor_email) return 'stored';
  // Drawn before the transaction: a receipt with a signature image reads that image from storage.
  const pdf = await buildPdf(controller, tenantId, current);
  const emailed = await db.transaction().execute(async (trx) => {
    // Held until commit: a second delivery of the same document waits here, then sees emailed_at.
    await sql`SELECT pg_advisory_xact_lock(hashtext(${`receipt-email:${receiptId}`}))`.execute(trx);
    const fresh = await trx
      .selectFrom('donation_receipts')
      .select(['status', 'emailed_at', 'donor_email'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', receiptId)
      .executeTakeFirst();
    if (!fresh || fresh.status !== 'issued' || fresh.emailed_at || !fresh.donor_email) return false;
    await sendReceiptEmail(db, tenantId, current, pdf, fresh.donor_email);
    const sentAt = new Date();
    await trx
      .updateTable('donation_receipts')
      .set({ emailed_at: sentAt, email_failed_at: null, email_error: null, updated_at: sentAt })
      .where('tenant_id', '=', tenantId)
      .where('id', '=', receiptId)
      .execute();
    return true;
  });
  if (!emailed) return 'stored'; // another delivery of this document already emailed it
  return 'emailed';
}

/** Build and send the donor email for one stored document. */
async function sendReceiptEmail(
  db: Kysely<Models>,
  tenantId: string,
  current: ReceiptRow,
  pdf: Buffer,
  donorEmail: string,
): Promise<void> {
  const receiptId = String(current.id);
  const attachment: MailAttachment = {
    name: receiptFilename(current),
    contentBase64: pdf.toString('base64'),
    contentType: 'application/pdf',
  };
  const issuer = (
    current.issuer_snapshot && typeof current.issuer_snapshot === 'object' ? current.issuer_snapshot : {}
  ) as { org_legal_name?: string };
  const orgName = issuer.org_legal_name || 'the organization';
  const copy = donorMailCopy(current, orgName);

  // Every donor document email carries a fresh giving-portal link (all three kinds flow through
  // here, so this one seam covers acknowledgements, tax receipts, and statements). Best-effort:
  // a link that cannot be minted must never block the receipt itself.
  let givingPageUrl: string | null = null;
  if (current.person_id) {
    try {
      const { DonorPortalController } = await import('../../modules/donor-portal/controller');
      const { donorPortalUrl } = await import('../../modules/donor-portal/portal-url');
      const tenantRow = await db.selectFrom('tenants').select('slug').where('id', '=', tenantId).executeTakeFirst();
      if (tenantRow?.slug) {
        const minted = await new DonorPortalController().mintLink(tenantId, String(current.person_id), null);
        givingPageUrl = donorPortalUrl(String(tenantRow.slug), minted.token);
      }
    } catch (err) {
      logger.warn({ err, tenantId, receiptId }, 'Could not add a giving-portal link to the receipt email');
    }
  }

  await mailService.sendMail({
    to: donorEmail,
    ...donationDocumentEmail({ ...copy, givingPageUrl }),
    tenant_id: tenantId,
    audience: 'contact',
    fromOrganization: true,
    attachments: [attachment],
  });
}

/** What staff read on a document whose email was withheld and is not tried again. */
const WITHHELD_EMAIL_REASONS: Record<TransactionalSendBlockReason, string> = {
  suspended: 'Not emailed, because this workspace is suspended.',
  sending_paused: 'Not emailed, because sending is paused for this workspace.',
  demo_mode: 'Not emailed, because demo data is still loaded.',
  rate_capped: 'Not emailed, because the workspace stayed over its hourly email limit for a day.',
};

export async function handleRenderReceiptPdf(
  job: JobPayloadOf<'render-receipt-pdf'>,
  db: Kysely<Models>,
): Promise<void> {
  try {
    const outcome = await renderAndDeliverReceipt(db, job.tenant_id, job.receipt_id, {
      email: job.email,
      userId: job.user_id ?? null,
    });
    logger.info({ tenantId: job.tenant_id, receiptId: job.receipt_id, outcome }, 'Receipt PDF render job finished');
  } catch (err) {
    if (err instanceof TransactionalSendBlockedError) {
      // Donation documents are the exception to the guard's drop-don't-retry contract, for EVERY
      // kind. The hourly cap is a rolling condition that clears by itself as the window moves, so
      // the send is retried rather than thrown away: a donor who gives online and hears nothing back
      // assumes the payment failed, and an official tax receipt that the row says was issued must
      // not sit stored and never sent. Re-delivery is idempotent — renderAndDeliverReceipt skips a
      // stored PDF and stops on emailed_at — so a retry costs one render and nothing else.
      //
      // A send blocked because the workspace is suspended or its sending is paused is a standing
      // state a retry cannot resolve, so those are still dropped. The PDF is stored either way, so
      // staff can always download the document and send it by hand. Retrying also stops after
      // RATE_CAP_DEFER_WINDOW_MS so a workspace permanently over its cap cannot re-queue forever.
      const receipt = await new ReceiptsRepo().getReceiptById(job.tenant_id, job.receipt_id);
      const issuedAgoMs = receipt ? Date.now() - new Date(receipt.issued_at).getTime() : Infinity;
      if (err.reason === 'rate_capped' && issuedAgoMs < RATE_CAP_DEFER_WINDOW_MS) {
        await db
          .insertInto('background_jobs')
          .values({
            tenant_id: job.tenant_id,
            queue: 'default',
            status: 'pending',
            payload: JSON.stringify(job),
            run_at: new Date(Date.now() + RATE_CAP_DEFER_MS),
            max_attempts: 3,
          })
          .execute();
        logger.warn(
          { tenantId: job.tenant_id, receiptId: job.receipt_id },
          'Donation document email hit the hourly cap — deferred',
        );
        return;
      }
      // Guard contract: drop, don't retry — the PDF is stored; staff can download and send it.
      logger.warn({ tenantId: job.tenant_id, receiptId: job.receipt_id, err: err.message }, 'Receipt email withheld');
      // Tell staff, or the document reads as delivered. Not while a year-end run may still deliver
      // it: that run skips documents marked after it started.
      const runWillSend =
        err.reason === 'rate_capped' &&
        receipt?.kind === 'cumulative' &&
        (await new ReceiptsRepo().findRunningStatementRun(job.tenant_id, coveredYear(receipt))) !== undefined;
      if (!runWillSend) {
        await new ReceiptsRepo().markEmailFailed(job.tenant_id, job.receipt_id, WITHHELD_EMAIL_REASONS[err.reason]);
      }
      return;
    }
    throw err;
  }
}

// ── Year-end statement batch ────────────────────────────────────────────────

async function updateRunCounters(
  db: Kysely<Models>,
  tenantId: string,
  runId: string,
  set: Partial<{
    cursor_person_id: string | null;
    generated_count: number;
    official_count: number;
    emailed_count: number;
    skipped_no_email: number;
    failed_count: number;
    status: string;
    error: string | null;
  }>,
): Promise<void> {
  await db
    .updateTable('receipt_statement_runs')
    .set({ ...set, updated_at: new Date() })
    .where('tenant_id', '=', tenantId)
    .where('id', '=', runId)
    .execute();
}

async function enqueueContinuation(
  db: Kysely<Models>,
  job: JobPayloadOf<'run-year-end-statements'>,
  cursor: string | null,
  delayMs: number,
  retry: number = job.retry ?? 0,
): Promise<void> {
  await db
    .insertInto('background_jobs')
    .values({
      tenant_id: job.tenant_id,
      queue: 'default',
      status: 'pending',
      payload: JSON.stringify({ ...job, cursor, retry }),
      run_at: new Date(Date.now() + delayMs),
      max_attempts: 3,
    })
    .execute();
}

/** Failures in a row after which the mail or storage service is taken to be down. */
const FAILURES_IN_A_ROW_LIMIT = 3;

/** Postmark's answer when it refuses this message or this address; sending it again changes nothing. */
const POSTMARK_REFUSED = /^Postmark API responded with status 422\b/;

/** The most useful text in a delivery error: the mail service wraps the provider's own message. */
function deliveryErrorText(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  return err.cause instanceof Error ? err.cause.message : err.message;
}

/** What staff read when a run stops because this workspace may not send email. */
function blockedRunMessage(err: TransactionalSendBlockedError): string {
  switch (err.reason) {
    case 'suspended':
      return 'This workspace is suspended, so statements cannot be emailed.';
    case 'demo_mode':
      return 'Demo data is still loaded, so donors cannot be emailed. Remove the demo data, then run the year again.';
    default:
      return 'Sending is paused for this workspace. Resolve the pause, then run the year again.';
  }
}

/** Donors named in the message about the donors a run left out. */
const LEFT_OUT_LISTED = 10;

/** What staff read when donors got no document for want of a name and an email address. */
function leftOutMessage(donors: { phone: string | null; gift_at: Date }[], year: number): string | null {
  if (donors.length === 0) return null;
  const listed = donors
    .slice(0, LEFT_OUT_LISTED)
    .map((donor) => {
      const gift = `gift of ${torontoDateString(donor.gift_at)}`;
      return donor.phone ? `${donor.phone} (${gift})` : gift;
    })
    .join('; ');
  const more = donors.length > LEFT_OUT_LISTED ? `; and ${donors.length - LEFT_OUT_LISTED} more` : '';
  const who = donors.length === 1 ? '1 donor has' : `${donors.length} donors have`;
  return (
    `${who} no name and no email address on file, so no document was made: ${listed}${more}. ` +
    `Add a name to the person, then run ${year} again.`
  );
}

interface RunCounters {
  generated: number;
  official: number;
  emailed: number;
  skippedNoEmail: number;
  failed: number;
}

/**
 * Delivers the documents of one execution of a run. One document that cannot be delivered never
 * stops the others:
 *  - a refused address, or text the PDF cannot print, is recorded on its receipt and not tried again
 *    in this run;
 *  - any other failure may pass, so the document is left waiting and the run tries it again later.
 *    On the run's last try (`giveUp`) it is recorded on the receipt instead.
 * Only a blocked send (TransactionalSendBlockedError) is thrown, for the caller to handle.
 */
class YearEndDelivery {
  /** True once a document was left waiting because of a failure that may pass. */
  public leftWaiting = false;
  private failuresInARow = 0;

  constructor(
    private readonly db: Kysely<Models>,
    private readonly repo: ReceiptsRepo,
    private readonly job: JobPayloadOf<'run-year-end-statements'>,
    private readonly counters: RunCounters,
    private readonly giveUp: boolean,
  ) {}

  /** Whether to stop for now: several documents in a row failed, so the service is probably down. */
  public get serviceSeemsDown(): boolean {
    return !this.giveUp && this.failuresInARow >= FAILURES_IN_A_ROW_LIMIT;
  }

  public resetFailuresInARow(): void {
    this.failuresInARow = 0;
  }

  public async deliver(receiptId: string): Promise<void> {
    const { tenant_id: tenantId, user_id: userId } = this.job;
    try {
      const outcome = await renderAndDeliverReceipt(this.db, tenantId, receiptId, { email: true, userId });
      if (outcome === 'emailed') this.counters.emailed += 1;
      this.failuresInARow = 0;
    } catch (err) {
      if (err instanceof TransactionalSendBlockedError) throw err;
      const reason = deliveryErrorText(err);
      const refused = err instanceof UnprintableTextError || POSTMARK_REFUSED.test(reason);
      logger.error({ err, tenantId, receiptId, year: this.job.year, refused }, 'Year-end document not delivered');
      // A refusal is an answer, so the service is up.
      this.failuresInARow = refused ? 0 : this.failuresInARow + 1;
      if (!refused && !this.giveUp) {
        this.leftWaiting = true;
        return;
      }
      // Each of the two writes only when it applies: PDF missing, or PDF stored and email not sent.
      await this.repo.markRenderFailed(tenantId, receiptId, reason);
      await this.repo.markEmailFailed(tenantId, receiptId, reason);
      this.counters.failed += 1;
    }
  }
}

/**
 * Deliver documents an earlier execution or an earlier run generated but did not deliver. Returns
 * true when there may be more than this batch reached.
 */
async function deliverWaitingDocuments(
  repo: ReceiptsRepo,
  delivery: YearEndDelivery,
  job: JobPayloadOf<'run-year-end-statements'>,
  run: StatementRunRow,
): Promise<boolean> {
  const waiting = await repo.listUndeliveredYearEndDocuments(
    job.tenant_id,
    job.year,
    new Date(run.created_at),
    STATEMENT_BATCH_DONORS,
  );
  for (const row of waiting) {
    if (delivery.serviceSeemsDown) break;
    await delivery.deliver(String(row.id));
  }
  return waiting.length === STATEMENT_BATCH_DONORS;
}

/**
 * One execution of a year-end run. It ends in one of three ways: the run is finished ('completed'
 * or 'failed'), or a follow-up job is queued, or it throws and the worker retries it. When the
 * worker gives the job up, `yearEndRunFailureHook` marks the run failed. A run is therefore never
 * left 'running' with nothing working on it, which would refuse every later run of that year.
 */
export async function handleRunYearEndStatements(
  job: JobPayloadOf<'run-year-end-statements'>,
  db: Kysely<Models>,
): Promise<void> {
  const tenantId = job.tenant_id;
  const controller = new DonationReceiptsController();
  const repo = new ReceiptsRepo();

  const run = await repo.findStatementRun(tenantId, job.run_id);
  if (!run || run.status !== 'running') return; // cancelled or already finished

  // A paused/suspended tenant cannot email donors; fail the run visibly instead of stalling.
  const tenant = await db
    .selectFrom('tenants')
    .select(['suspended_at', 'sending_paused_at'])
    .where('id', '=', tenantId)
    .executeTakeFirst();
  if (tenant?.suspended_at || tenant?.sending_paused_at) {
    await updateRunCounters(db, tenantId, job.run_id, {
      status: 'failed',
      error: tenant.suspended_at
        ? 'This workspace is suspended, so statements cannot be emailed.'
        : 'Sending is paused for this workspace. Resolve the pause, then run the year again.',
    });
    return;
  }

  const counters: RunCounters = {
    generated: run.generated_count,
    official: run.official_count,
    emailed: run.emailed_count,
    skippedNoEmail: run.skipped_no_email,
    failed: run.failed_count,
  };
  let cursor = job.cursor ?? run.cursor_person_id ?? null;
  const saveProgress = (): Promise<void> =>
    updateRunCounters(db, tenantId, job.run_id, {
      cursor_person_id: cursor,
      generated_count: counters.generated,
      official_count: counters.official,
      emailed_count: counters.emailed,
      skipped_no_email: counters.skippedNoEmail,
      failed_count: counters.failed,
    });

  const retry = job.retry ?? 0;
  const delivery = new YearEndDelivery(db, repo, job, counters, retry >= OUTSIDE_SERVICE_MAX_ATTEMPTS - 1);

  // Whether this workspace can issue official tax receipts at all, decided ONCE for the execution:
  // the check reads every receipts.* setting, and per donor it would repeat that read for the whole
  // workspace. Null means every donor gets a giving summary instead, which is the right document
  // for a workspace that issues no tax receipts.
  const issuanceSettings = await controller.cumulativeIssuanceSettings(tenantId);

  let moreWaiting: boolean;
  let moreDonors: boolean;
  try {
    // First, deliver documents a previous execution generated but could not email (cap hit).
    moreWaiting = await deliverWaitingDocuments(repo, delivery, job, run);
    await saveProgress();
    // A few documents that always fail collect at the front of that list and look like an outage.
    // The donors below decide whether it is one.
    delivery.resetFailuresInARow();

    const donors = await repo.listStatementDonors(tenantId, job.year, cursor, STATEMENT_BATCH_DONORS);
    moreDonors = donors.length === STATEMENT_BATCH_DONORS;
    for (const { person_id } of donors) {
      if (delivery.serviceSeemsDown) {
        moreDonors = true;
        break;
      }
      let receipt: ReceiptRow | null = null;
      try {
        receipt = await controller.generateYearEndDocumentForDonor(
          tenantId,
          person_id,
          job.year,
          job.user_id,
          issuanceSettings,
        );
      } catch (err) {
        counters.failed += 1;
        logger.error({ err, tenantId, personId: person_id, year: job.year }, 'Year-end document failed for donor');
      }
      if (receipt) {
        counters.generated += 1;
        if (receipt.kind === 'cumulative') counters.official += 1;
        if (!receipt.donor_email) counters.skippedNoEmail += 1;
      }
      // Before the delivery: the document exists now, so if the delivery is cut short the pass
      // above picks it up, and this donor is not counted twice.
      cursor = person_id;
      if (receipt) await delivery.deliver(String(receipt.id));
      await saveProgress();
    }
  } catch (err) {
    if (!(err instanceof TransactionalSendBlockedError)) throw err;
    await saveProgress();
    if (err.reason !== 'rate_capped') {
      await repo.failRunningStatementRun(tenantId, job.run_id, blockedRunMessage(err));
      return;
    }
    // Hourly contact cap: progress is already persisted per donor; resume when the window rolls.
    logger.warn({ tenantId, year: job.year }, 'Statement run hit the hourly mail cap — deferring');
    await enqueueContinuation(db, job, cursor, RATE_CAP_DEFER_MS);
    return;
  }

  // Wait only when nothing else can be done now: the service seems down, or the documents left
  // waiting are all that remains. On the last try nothing is left waiting, so this ends.
  if (delivery.serviceSeemsDown || (delivery.leftWaiting && !moreDonors)) {
    await enqueueContinuation(db, job, cursor, outsideServiceRetryDelayMs(retry + 1), retry + 1);
    return;
  }
  if (moreDonors || moreWaiting) {
    await enqueueContinuation(db, job, cursor, 0);
    return;
  }

  // Recount the print pile from the table rather than trusting increments across continuations.
  // Coverage year again: a cumulative receipt for job.year's gifts is stamped with the year it was
  // issued in, so counting on `year` would report zero for the receipts this very run produced.
  const noEmail = await db
    .selectFrom('donation_receipts')
    .select(({ fn }) => [fn.countAll<string>().as('total')])
    .where('tenant_id', '=', tenantId)
    .where('kind', 'in', ['statement', 'cumulative'])
    .where(coverageYearRef(), '=', job.year)
    .where('status', '=', 'issued')
    .where('donor_email', 'is', null)
    .executeTakeFirst();
  counters.skippedNoEmail = Number(noEmail?.total ?? 0);

  await updateRunCounters(db, tenantId, job.run_id, {
    status: 'completed',
    error: leftOutMessage(await repo.listUnnameableStatementDonors(tenantId, job.year), job.year),
    cursor_person_id: null,
    generated_count: counters.generated,
    official_count: counters.official,
    emailed_count: counters.emailed,
    skipped_no_email: counters.skippedNoEmail,
    failed_count: counters.failed,
  });

  await notifyRunComplete(db, tenantId, job, counters);
}

async function notifyRunComplete(
  db: Kysely<Models>,
  tenantId: string,
  job: JobPayloadOf<'run-year-end-statements'>,
  counters: { generated: number; official: number; emailed: number; skippedNoEmail: number; failed: number },
): Promise<void> {
  try {
    // Live members of this workspace only: a user deactivated while the run went is not told.
    const user = await findUserToNotify(db, tenantId, job.user_id);
    if (!user) return;

    const summaries = counters.generated - counters.official;
    const summary =
      `${counters.official} official tax receipts and ${summaries} giving summaries generated, ` +
      `${counters.emailed} emailed` +
      (counters.skippedNoEmail > 0 ? `, ${counters.skippedNoEmail} to print (no email on file)` : '') +
      (counters.failed > 0 ? `, ${counters.failed} failed` : '') +
      '.';

    if (notificationEnabled(user.profile_preferences, 'statements_ready_in_app')) {
      const { NotificationsRepo } = await import('../../modules/notifications/repositories/notifications.repo');
      await new NotificationsRepo().pushNotification({
        tenant_id: tenantId,
        user_id: job.user_id,
        title: `${job.year} statements ready`,
        message: summary,
        type: 'export',
        link: '/donations/receipts',
      });
    }

    if (notificationEnabled(user.profile_preferences, 'statements_ready') && user.email) {
      // Staff notice about the batch — not donor mail.
      const staffMail = new TransactionalEmailService({ defaultAudience: 'staff' });
      await staffMail.sendMail({
        to: user.email,
        ...statementsReadyEmail({
          firstName: user.first_name,
          year: job.year,
          official: counters.official,
          summaries,
          emailed: counters.emailed,
          toPrint: counters.skippedNoEmail,
          failed: counters.failed,
        }),
        notificationSettingsLink: true,
        tenant_id: tenantId,
      });
    }
  } catch (err) {
    logger.error({ err, tenantId, runId: job.run_id }, 'Failed to notify statement-run completion');
  }
}

/**
 * Stamp the receipt so the screens can say "the PDF could not be generated" and offer a retry.
 * Without this the row is indistinguishable from one still rendering, and the download button
 * stays disabled for ever under a tooltip promising it is on its way.
 */
export const receiptPdfFailureHook: JobFailureHook = {
  name: 'receipt-pdf',
  matches: (payload) =>
    payload.type === 'render-receipt-pdf' && Boolean(payload.receipt_id) && Boolean(payload.tenant_id),
  async onPermanentFailure({ errorMsg, payload }) {
    const repo = new ReceiptsRepo();
    // Each writes only when it applies: PDF missing, or PDF stored and email not sent.
    await repo.markRenderFailed(String(payload.tenant_id), String(payload.receipt_id), errorMsg);
    if (payload.email === true) {
      await repo.markEmailFailed(String(payload.tenant_id), String(payload.receipt_id), errorMsg);
    }
  },
};

/**
 * End the run when its job is given up. A run left 'running' refuses every later run of that year
 * ("already in progress"), so staff could never send the remaining documents.
 */
export const yearEndRunFailureHook: JobFailureHook = {
  name: 'year-end-run',
  requiresRowMarkedFailed: true,
  matches: (payload) =>
    payload.type === 'run-year-end-statements' && Boolean(payload.run_id) && Boolean(payload.tenant_id),
  async onPermanentFailure({ payload }) {
    await new ReceiptsRepo().failRunningStatementRun(
      String(payload.tenant_id),
      String(payload.run_id),
      'The run stopped before it finished. Run the year again: donors who already have a document are not sent a second one.',
    );
  },
};
