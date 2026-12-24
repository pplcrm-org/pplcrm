import type { Kysely, Transaction } from 'kysely';
import { sql } from 'kysely';
import { z } from 'zod';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { logger } from '../../logger';
import type { NewsletterPauseCause } from '../../modules/newsletters/pause-notifications';
import { notifyNewsletterPaused } from '../../modules/newsletters/pause-notifications';

/**
 * Who may send the next batch of a newsletter, and where a stopped send resumes.
 *
 * Two positions exist and they mean different things:
 *
 *  - The JOB PAYLOAD holds the position CLAIMED: it is moved past a batch before that batch is
 *    handed to SendGrid, so a crash can never mail the batch twice.
 *  - The NEWSLETTER ROW (`send_offset` / `send_cursor`) holds the position DELIVERED: it is moved
 *    past a batch only after SendGrid accepted it. A resume by the user starts from here.
 *
 * When the payload is ahead of the row, the batch in between was claimed and not confirmed.
 * `claimFailed` on the payload says it is known not to have been delivered: the row stays where it
 * is, and both the job's automatic retry and a resume by the user start from the row and mail those
 * people. Without it the outcome is unknown (a crash, a timeout), and the row is moved forward to
 * the claimed position: those people are skipped rather than risk mailing them twice (product
 * decision of 2026-07-24).
 */

/** Statuses of a newsletter whose send is in progress. Any other status means: do not send. */
const SENDING_STATUSES = ['queuing', 'sending'] as const;

const CONTINUATION_MAX_ATTEMPTS = 3;

/** The claim a worker holds on a `background_jobs` row. `workerId` is unique to each claim. */
export type JobClaim = {
  jobId: string;
  /** `locked_by` as written by claimNextPendingJob; null only for a row processed without a claim. */
  workerId: string | null;
};

export type NewsletterSendProgress = {
  tenantId: string;
  newsletterId: string;
  userId: string;
  offset: number;
  cursor: string | null;
  deliveredCount: number;
};

type SendPosition = Pick<NewsletterSendProgress, 'cursor' | 'offset'>;

type NewsletterRef = Pick<NewsletterSendProgress, 'newsletterId' | 'tenantId'>;

/** Why a running send must not continue. */
type SendStopReason = 'job-claim-lost' | 'newsletter-not-sending' | 'other-job-ahead';

/** The parts of a stored `send-newsletter` payload this file reads back out of a job row. */
const storedSendPayloadSchema = z.looseObject({
  tenantId: z.coerce.string(),
  newsletterId: z.coerce.string(),
  offset: z.number().nullish(),
  cursor: z.string().nullish(),
  claimFailed: z.boolean().nullish(),
});

export function isSendInProgress(status: unknown): boolean {
  return SENDING_STATUSES.some((s) => s === status);
}

/** `claimFailed`: the batch between the newsletter row's position and this one is known NOT delivered. */
function sendNewsletterPayload(progress: NewsletterSendProgress, claimFailed = false): string {
  return JSON.stringify({
    type: 'send-newsletter',
    newsletterId: progress.newsletterId,
    tenantId: progress.tenantId,
    userId: progress.userId,
    offset: progress.offset,
    deliveredCount: progress.deliveredCount,
    cursor: progress.cursor,
    ...(claimFailed ? { claimFailed: true } : {}),
  });
}

/**
 * Locks the newsletter and job rows for the rest of the transaction and decides whether this
 * execution may keep going. Null means yes.
 *
 * The job check compares `locked_by`, not only the status: once another worker has re-claimed the
 * row its status is 'processing' again, and only the worker id tells the two claims apart.
 */
async function findStopReason(
  trx: Transaction<Models>,
  claim: JobClaim | undefined,
  progress: NewsletterSendProgress,
): Promise<SendStopReason | null> {
  const newsletter = await trx
    .selectFrom('newsletters')
    .select('status')
    .where('tenant_id', '=', progress.tenantId)
    .where('id', '=', progress.newsletterId)
    .forUpdate()
    .executeTakeFirst();
  if (!isSendInProgress(newsletter?.status)) return 'newsletter-not-sending';

  // A direct call of the handler has no job row, so there is no claim to lose.
  if (!claim) return null;

  const ownJob = await trx
    .selectFrom('background_jobs')
    .select('id')
    .where('id', '=', claim.jobId)
    .where('status', '=', 'processing')
    .where('locked_by', 'is not distinct from', claim.workerId)
    .forUpdate()
    .executeTakeFirst();
  if (!ownJob) return 'job-claim-lost';

  // A second unfinished job for this newsletter (one left behind by a deploy of the code that
  // allowed it, or inserted by hand) has its own intact claim, so the check above cannot see it.
  // The job with the furthest claimed position keeps going and the other one stops. Claims are
  // serialized by the newsletter row lock, so two jobs at the same position cannot both advance.
  const otherJobs = await trx
    .selectFrom('background_jobs')
    .select('payload')
    .where('tenant_id', '=', progress.tenantId)
    .where('status', 'in', ['pending', 'processing'])
    .where('id', '!=', claim.jobId)
    .where(sql<boolean>`payload->>'type' = 'send-newsletter'`)
    .where(sql<boolean>`payload->>'newsletterId' = ${progress.newsletterId}`)
    .execute();
  const otherIsAhead = otherJobs.some((job) => {
    const other = storedSendPayloadSchema.safeParse(job.payload);
    return other.success && (other.data.offset ?? 0) > progress.offset;
  });
  return otherIsAhead ? 'other-job-ahead' : null;
}

/** Runs `write` only while this execution may keep sending, in one transaction with that check. */
async function whileSendAllowed(
  db: Kysely<Models>,
  claim: JobClaim | undefined,
  progress: NewsletterSendProgress,
  write: (trx: Transaction<Models>) => Promise<void>,
): Promise<boolean> {
  const stopReason = await db.transaction().execute(async (trx) => {
    const reason = await findStopReason(trx, claim, progress);
    if (reason === null) await write(trx);
    return reason;
  });
  if (stopReason === null) return true;
  logger.warn(
    {
      tenantId: progress.tenantId,
      newsletterId: progress.newsletterId,
      jobId: claim?.jobId,
      offset: progress.offset,
      stopReason,
    },
    'Newsletter send stopped: this job may no longer send it',
  );
  return false;
}

/**
 * Claims the batch that ends at `next` before it is sent. Returns false when this execution must
 * stop without sending it.
 */
export function claimNewsletterBatch(
  db: Kysely<Models>,
  claim: JobClaim | undefined,
  current: NewsletterSendProgress,
  next: SendPosition,
): Promise<boolean> {
  return whileSendAllowed(db, claim, current, async (trx) => {
    if (!claim) return;
    await trx
      .updateTable('background_jobs')
      // The outcome of this batch is unknown until it is recorded, so this also clears `claimFailed`.
      .set({ payload: sendNewsletterPayload({ ...current, ...next }), updated_at: new Date() })
      .where('id', '=', claim.jobId)
      .execute();
  });
}

/**
 * Records on the job row that its last claimed batch is known not to have been delivered. Returns
 * false when this worker no longer holds the job; the batch then counts as unknown and is skipped.
 */
export async function markClaimFailed(
  db: Kysely<Models>,
  claim: JobClaim,
  claimed: NewsletterSendProgress,
): Promise<boolean> {
  const marked = await db
    .updateTable('background_jobs')
    .set({ payload: sendNewsletterPayload(claimed, true), updated_at: new Date() })
    .where('id', '=', claim.jobId)
    .where('status', '=', 'processing')
    .where('locked_by', 'is not distinct from', claim.workerId)
    .executeTakeFirst();
  return Number(marked.numUpdatedRows) > 0;
}

/**
 * Where a job execution starts sending. Normally that is the position in its payload, which also
 * settles a batch an earlier attempt claimed without recording the outcome (it is skipped). When
 * the payload says its last batch is known not to have been delivered, it is the delivered position
 * from the newsletter row, so the people in that batch are sent to again.
 */
export async function findSendStart(
  db: Kysely<Models>,
  ref: NewsletterRef,
  claimed: SendPosition & { claimFailed: boolean },
  delivered: SendPosition,
): Promise<SendPosition> {
  if (claimed.claimFailed) return delivered;
  await skipUnconfirmedBatches(db, { ...ref, ...claimed });
  return { offset: claimed.offset, cursor: claimed.cursor };
}

/**
 * Moves the newsletter row's position forward to `progress`. Called after every accepted batch,
 * whether or not the job is still ours: the mail has gone out either way. Never moves backwards,
 * and never touches a newsletter that is finished or archived.
 */
export async function recordDeliveredPosition(db: Kysely<Models>, progress: NewsletterSendProgress): Promise<void> {
  await db
    .updateTable('newsletters')
    .set({
      send_offset: progress.offset,
      send_cursor: progress.cursor,
      delivered_count: progress.deliveredCount,
      updated_at: new Date(),
    })
    .where('tenant_id', '=', progress.tenantId)
    .where('id', '=', progress.newsletterId)
    .where('status', 'in', [...SENDING_STATUSES, 'paused'])
    .where((eb) => eb.or([eb('send_offset', 'is', null), eb('send_offset', '<', progress.offset)]))
    .execute();
}

/**
 * Saves the addresses of an accepted batch. "Resend to non-openers" may only write to these. If the
 * server stops before this, the delivery events of those people make up for it.
 */
export async function recordNewsletterRecipients(
  db: Kysely<Models>,
  { tenantId, newsletterId }: NewsletterRef,
  emails: string[],
): Promise<void> {
  if (emails.length === 0) return;
  await db
    .insertInto('newsletter_recipients')
    .values(emails.map((email) => ({ tenant_id: tenantId, newsletter_id: newsletterId, email })))
    .onConflict((oc) => oc.doNothing())
    .execute();
}

/**
 * Treats batches claimed earlier with an unknown outcome as delivered, so no later resume mails
 * them again. Does nothing when the payload is not ahead or the batches are known undelivered.
 */
async function skipUnconfirmedBatches(
  db: Kysely<Models>,
  position: NewsletterRef & SendPosition & { claimFailed: boolean },
): Promise<void> {
  const { tenantId, newsletterId, offset, cursor, claimFailed } = position;
  if (claimFailed || cursor === null) return;
  const moved = await db
    .updateTable('newsletters')
    .set({ send_offset: offset, send_cursor: cursor, updated_at: new Date() })
    .where('tenant_id', '=', tenantId)
    .where('id', '=', newsletterId)
    .where('status', 'in', [...SENDING_STATUSES, 'paused'])
    .where((eb) => eb.or([eb('send_offset', 'is', null), eb('send_offset', '<', offset)]))
    .executeTakeFirst();
  if (Number(moved.numUpdatedRows) > 0) {
    logger.warn(
      { tenantId, newsletterId, offset, cursor },
      'Newsletter batch was claimed but its delivery was never confirmed — skipping it so nobody is mailed twice',
    );
  }
}

/**
 * Pauses a send that is in progress. The resume position is already on the newsletter row, so it is
 * deliberately not written here: the job's own position may be past people who received nothing.
 * The people concerned are told in the same transaction, and only when this call did the pausing.
 */
export async function pauseNewsletterSend(
  db: Kysely<Models>,
  { tenantId, newsletterId }: NewsletterRef,
  cause: NewsletterPauseCause,
  failure?: string,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const paused = await trx
      .updateTable('newsletters')
      .set({ status: 'paused', updated_at: new Date() })
      .where('tenant_id', '=', tenantId)
      .where('id', '=', newsletterId)
      .where('status', 'in', [...SENDING_STATUSES])
      .executeTakeFirst();
    if (Number(paused.numUpdatedRows) > 0)
      await notifyNewsletterPaused(trx, { tenantId, newsletterId, cause, failure });
  });
}

/**
 * Ends this job execution early and hands the remainder of the send to a continuation job that
 * becomes runnable after `delayMs`. Two callers, same mechanism, different delay: the per-tenant
 * rate cap (wait until the rolling window frees up) and the pool-fairness yield (resume at once in
 * a fresh slot). Inserts nothing when the job row is no longer this worker's, because whoever holds
 * that row continues the send itself.
 */
export async function deferRemainderOfSend(
  db: Kysely<Models>,
  claim: JobClaim | undefined,
  progress: NewsletterSendProgress,
  delayMs: number,
): Promise<void> {
  await whileSendAllowed(db, claim, progress, async (trx) => {
    await trx
      .insertInto('background_jobs')
      .values({
        tenant_id: progress.tenantId,
        queue: 'default',
        status: 'pending',
        payload: sendNewsletterPayload(progress),
        run_at: new Date(Date.now() + delayMs),
        max_attempts: CONTINUATION_MAX_ATTEMPTS,
      })
      .execute();
  });
}

/**
 * Marks the newsletter sent. Returns false, writing nothing, when it was paused or archived during
 * the last batch or when this job no longer owns the send.
 *
 * `delivered_count` is a best-effort figure, not an audited one: it sums the batches this send (and
 * its continuations) observed SendGrid accept, so a batch lost to a crash is missing from it. The
 * real delivery numbers come from the SendGrid event webhook aggregates.
 */
export function markNewsletterSent(
  db: Kysely<Models>,
  claim: JobClaim | undefined,
  progress: NewsletterSendProgress,
): Promise<boolean> {
  return whileSendAllowed(db, claim, progress, async (trx) => {
    await trx
      .updateTable('newsletters')
      .set({
        status: 'sent',
        delivered_count: progress.deliveredCount,
        send_offset: null,
        send_cursor: null,
        send_date: new Date(),
        updatedby_id: progress.userId,
        updated_at: new Date(),
      })
      .where('tenant_id', '=', progress.tenantId)
      .where('id', '=', progress.newsletterId)
      .execute();
  });
}

/**
 * A send job was given up for good. Moves its newsletter out of queuing/sending, where it could be
 * neither resent nor edited, to 'paused' so the owner can resume it. `jobPayload` must be the
 * payload stored on the job row now, not the one the worker started with: it says which batch was
 * claimed last and whether that batch is known to have failed.
 */
export async function pauseNewsletterAfterFailedJob(
  db: Kysely<Models>,
  jobPayload: unknown,
  failure?: string,
): Promise<void> {
  const parsed = storedSendPayloadSchema.safeParse(jobPayload);
  if (!parsed.success) return;
  const { tenantId, newsletterId, offset, cursor, claimFailed } = parsed.data;
  await skipUnconfirmedBatches(db, {
    tenantId,
    newsletterId,
    offset: offset ?? 0,
    cursor: cursor ?? null,
    claimFailed: claimFailed ?? false,
  });
  await pauseNewsletterSend(db, { tenantId, newsletterId }, 'send_failed', failure);
  logger.warn({ tenantId, newsletterId }, 'Newsletter send permanently failed — moved to paused for supervised resume');
}
