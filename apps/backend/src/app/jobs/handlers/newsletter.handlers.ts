import type { ExpressionBuilder, Kysely, Selectable } from 'kysely';
import { sql } from 'kysely';
import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { env } from '../../../env';
import { logger } from '../../logger';
import { TRPCError } from '@trpc/server';
import { ConflictError, InternalError, PreconditionFailedError } from '../../errors/app-errors';
import { isAppErrorLike } from '../../errors/to-trpc-errors';
import type { NewsletterAttachment, NewsletterRecipient } from '../../lib/mail/newsletter-mail.service';
import { NewsletterEmailService, NewsletterSendError } from '../../lib/mail/newsletter-mail.service';
import {
  extractMergeTokens,
  htmlToPlainText,
  markTextTokens,
  renderNewsletterHtml,
  resolveMergeSubstitutions,
} from '../../lib/mail/newsletter-render';
import {
  LONG_STATEMENT_TIMEOUT_MS,
  executeWithStatementTimeout,
  extendStatementTimeout,
  withStatementTimeout,
} from '../../lib/statement-timeout';
import { UserActivityRepo } from '../../lib/user-activity.repo';
import { CRON_JOBS } from '../../lib/jobs/cron-registry';
import type { JobFailureHook } from '../../lib/jobs/job-failure-hook';
import type { JobPayloadOf } from '../../lib/jobs/job-payloads';
import type { JobClaim, NewsletterSendProgress } from '../../lib/jobs/newsletter-send-state';
import {
  claimNewsletterBatch,
  deferRemainderOfSend,
  findSendStart,
  isSendInProgress,
  markClaimFailed,
  markNewsletterSent,
  pauseNewsletterAfterFailedJob,
  pauseNewsletterSend,
  recordDeliveredPosition,
  recordNewsletterRecipients,
} from '../../lib/jobs/newsletter-send-state';
import { DAY_MS, scheduleNextRun } from '../../lib/jobs/reschedule';
import { findStaffAlertRecipient, findUserToNotify } from '../../lib/tenant-members';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { isSendableFromAddress, loadFromAddressPolicy } from '../../lib/mail/from-address-policy';
import { FilesRepo } from '../../modules/files/repositories/files.repo';
import { StorageService } from '../../lib/storage.service';
import { getPlanDef } from '@common';
import { getPlanLimits } from '../../modules/billing/usage-limits';
import { markNewsletterImagesSent } from '../../lib/newsletter-images';
import { SHORTEST_EVENT_RETENTION_DAYS } from '../../modules/newsletters/services/newsletter-statistics';
import { encodeUnsubscribeToken } from '../../modules/newsletters/unsubscribe-token';
import {
  hasPaymentHold,
  assertTenantMaySendNewsletter,
  loadSendingTenant,
  logNewsletterBatch,
  remainingSendAllowance,
} from '../../modules/newsletters/send-guards';
import { html } from '../../lib/html-escape';

const scheduledSendMailService = new TransactionalEmailService();

const NEWSLETTER_BATCH_SIZE = 500;
const BATCH_DELAY_MS = 1000;
// How long a rate-capped send waits before its continuation job retries (rolling windows free
// up gradually, so a short fixed delay converges without busy-waiting a worker slot).
const RATE_CAP_DEFER_MS = 15 * 60 * 1000;
// Pool fairness (NOT rate limiting): a single large send would otherwise hold one of the worker's
// few concurrent slots for its entire duration (batch + BATCH_DELAY_MS sleep, repeated), starving
// every other tenant's jobs. After this many batches in one execution the send hands its remainder
// to a continuation job with run_at = now, so the slot is released and the send resumes immediately.
const MAX_BATCHES_PER_EXECUTION = 10;
// How long past its send time a scheduled newsletter keeps being tried after temporary errors.
const SCHEDULED_SEND_GIVE_UP_MS = 60 * 60 * 1000;
// The yield is not a backoff: the continuation is runnable the moment a slot frees up.
const YIELD_DEFER_MS = 0;

/** The columns the send loop selects from the recipient query. */
type RecipientRow = Pick<
  Selectable<Models['persons']>,
  'email' | 'first_name' | 'home_phone' | 'id' | 'last_name' | 'mobile'
>;

/**
 * The message of a deliberate refusal to send (a failed check, a limit, a paused workspace), or null
 * for anything else, such as a database error. A refusal repeats until somebody changes something and
 * its message is written for the user. Anything else can pass, and its message must not be shown.
 */
function sendRefusalMessage(err: unknown): string | null {
  if (err instanceof TRPCError) return err.code === 'INTERNAL_SERVER_ERROR' ? null : err.message;
  return isAppErrorLike(err) && err.status < 500 ? err.message : null;
}

export async function handleSendNewsletter(
  payload: JobPayloadOf<'send-newsletter'>,
  db: Kysely<Models>,
  claim?: JobClaim,
): Promise<void> {
  const newsletterMailSvc = new NewsletterEmailService();
  const { tenantId, newsletterId, userId } = payload;

  // 1. Fetch newsletter to get settings, targets, segments, and content
  const newsletter = await db
    .selectFrom('newsletters')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('id', '=', newsletterId)
    .executeTakeFirst();

  if (!newsletter) {
    logger.warn(`Newsletter ${newsletterId} not found.`);
    return;
  }

  // Defense in depth: only a newsletter the kickoff actually claimed should be sent by this job.
  // The atomic claim in sendNewsletter already guarantees one job per send, but if a duplicate job
  // ever appears (a stale requeue, a hand-inserted row), refuse to send one that is already 'sent'
  // or was reverted to draft/archived — never re-blast an audience off a stray job. 'paused' is
  // refused too: resuming goes through sendNewsletter, which sets 'queuing' before it adds a job.
  if (!isSendInProgress(newsletter.status)) {
    logger.warn(
      { tenantId, newsletterId, status: newsletter.status },
      'Skipping send job for a newsletter that is not in a sendable state',
    );
    return;
  }

  // Scope for the per-recipient one-click unsubscribe below: a newsletter belongs to exactly one
  // campaign, and the header must stop only that campaign so it agrees with the footer link.
  const campaignId = newsletter.campaign_id ? String(newsletter.campaign_id) : null;

  // 2. Build the recipient query using NewslettersController
  const { NewslettersController } = await import('../../modules/newsletters/controller');
  const controller = new NewslettersController();
  const baseQuery = await controller.buildRecipientQuery(tenantId, newsletter);

  // 3. Find where to start, then count total recipients. A retry after a refused batch starts from
  // the newsletter's delivered position; any other start is the position in the payload.
  const start = await findSendStart(
    db,
    { tenantId, newsletterId },
    { offset: payload.offset ?? 0, cursor: payload.cursor ?? null, claimFailed: payload.claimFailed === true },
    { offset: Number(newsletter.send_offset ?? 0), cursor: newsletter.send_cursor ?? null },
  );
  let offset = start.offset;
  let deliveredCount = payload.deliveredCount ?? 0;
  // Keyset cursor: the last email address sent. Recipients are walked in ascending email order with
  // `WHERE email > cursor` instead of OFFSET, so unsubscribes/new sign-ups landing mid-send can't
  // shift the window and skip or double-send a boundary recipient. `offset` is kept only as a
  // progress counter (and the loop's upper bound), never as the pagination key.
  let cursor: string | null = start.cursor;
  const progress = (): NewsletterSendProgress => ({
    tenantId,
    newsletterId,
    userId,
    offset,
    cursor,
    deliveredCount,
  });

  // Before the first email, work out who is in the targeted smart lists now. Never on a send that has
  // started: it must finish with the audience it started with. When a refresh fails the job fails and
  // is tried again, because the old members may miss new people or mail people who are now excluded.
  const isFirstBatch = offset === 0 && cursor === null;
  const refreshedLists = isFirstBatch ? await controller.refreshTargetLists(tenantId, newsletter, userId) : 0;

  const [countResult] = await executeWithStatementTimeout<{ count: string }>(
    db,
    LONG_STATEMENT_TIMEOUT_MS,
    baseQuery.select(({ fn }: ExpressionBuilder<Models, 'persons'>) =>
      fn.count(sql`DISTINCT persons.email`).as('count'),
    ),
  );
  const totalRecipients = Number(countResult?.count || 0);

  if (offset === 0) {
    // Preflight TOCTOU guard: the send-time content gate ran against whatever content was stored
    // when `send` was called, but the worker reads the content fresh here — so re-score the actual
    // content about to go out. If it was swapped for something in the blocked band after the gate,
    // refuse to send it and revert to draft rather than blasting unscored content.
    const { newsletterPreflight } = await import('../../modules/newsletters/preflight.service');
    try {
      if (refreshedLists > 0) {
        if (totalRecipients === 0) {
          throw new PreconditionFailedError('No one who can be emailed matches its lists and tags any more.');
        }
        // The plan and daily limits were checked against the audience before the refresh.
        if (totalRecipients > Number(newsletter.total_recipients ?? 0)) {
          await assertTenantMaySendNewsletter(db, tenantId, totalRecipients);
        }
      }
      await newsletterPreflight.assertNewsletterContentSendable(db, tenantId, {
        id: newsletterId,
        subject: newsletter.subject ?? null,
        html_content: newsletter.html_content ?? null,
        plain_text_content: newsletter.plain_text_content ?? null,
      });
    } catch (err) {
      const refusal = sendRefusalMessage(err);
      // A temporary error: let the job try again instead of putting the newsletter back to draft.
      if (refusal === null) throw err;
      logger.warn(
        { err, tenantId, newsletterId },
        'Newsletter failed the send-time re-check — reverting to draft instead of sending',
      );
      const { notifyNewsletterReturnedToDraft } = await import('../../modules/newsletters/pause-notifications');
      await db.transaction().execute(async (trx) => {
        const reverted = await trx
          .updateTable('newsletters')
          .set({ status: 'draft', send_offset: null, send_cursor: null, updated_at: new Date() })
          .where('tenant_id', '=', tenantId)
          .where('id', '=', newsletterId)
          .where('status', 'in', ['queuing', 'sending'])
          .executeTakeFirst();
        if (Number(reverted.numUpdatedRows) === 0) return;
        await notifyNewsletterReturnedToDraft(trx, {
          tenantId,
          newsletterId,
          senderId: userId,
          refusal,
        });
      });
      return;
    }

    await db
      .updateTable('newsletters')
      .set({
        status: 'sending',
        total_recipients: totalRecipients,
        updated_at: new Date(),
      })
      .where('tenant_id', '=', tenantId)
      .where('id', '=', newsletterId)
      // Paused or archived since it was read above: leave that status; the first batch claim stops.
      .where('status', 'in', ['queuing', 'sending'])
      .execute();
  }

  // Load communications/settings from database
  const settingsRows = await db
    .selectFrom('settings')
    .select(['key', 'value'])
    .where('tenant_id', '=', tenantId)
    .where('key', 'in', [
      'communications.sendgrid_api_key',
      'communications.sendgrid_subuser_username',
      'communications.default_from_name',
      'communications.default_from_email',
      'communications.reply_to',
      'communications.footer_disclaimer',
      'communications.verified_emails',
      'organization.name',
      'organization.address',
    ])
    .execute();

  const settingsMap: Record<string, string> = {};
  let verifiedEmails: string[] = [];
  for (const row of settingsRows) {
    if (typeof row.value === 'string') {
      settingsMap[row.key] = row.value;
    } else if (row.key === 'communications.verified_emails' && Array.isArray(row.value)) {
      verifiedEmails = (row.value as unknown[]).map((e) => String(e).toLowerCase().trim());
    }
  }

  const sendgridApiKey = settingsMap['communications.sendgrid_api_key'];
  // Free-tier traffic on the platform key defaults to the shared free-tier subuser so its
  // sending reputation is isolated from paying customers'. A tenant-specific whitelabel
  // subuser (or a tenant-owned API key) always wins — its domain auth lives there.
  const sendingTenant = await loadSendingTenant(db, tenantId);
  const freeTierSubuser = sendingTenant.plan === 'free' && !sendgridApiKey ? env.sendgridFreeTierSubuser : undefined;
  const subuserUsername = settingsMap['communications.sendgrid_subuser_username'] || freeTierSubuser;
  // The composer's own choice of sender identity wins; NULL on the row means "workspace default".
  const chosenFromName = typeof newsletter.from_name === 'string' ? newsletter.from_name.trim() : '';
  const chosenFromEmail = typeof newsletter.from_email === 'string' ? newsletter.from_email.toLowerCase().trim() : '';
  // A stored address is only used while it still passes the shared From-address policy (a
  // DKIM-verified domain, or this tenant's own address on the platform sending domain) — the same
  // rule the composer's save and the send claim apply. Re-checked here because the domain can be
  // deleted between claim and delivery. The click-verified list (verifiedEmails) is deliberately
  // NOT the test: the platform sending address can never be in that list, so a list check silently
  // swapped exactly those tenants' sends to the workspace default (REVIEW6 T2-9).
  const chosenFromEmailIsVerified =
    chosenFromEmail !== '' && isSendableFromAddress(chosenFromEmail, await loadFromAddressPolicy(db, tenantId));
  if (chosenFromEmail && !chosenFromEmailIsVerified) {
    logger.warn(
      { tenantId, newsletterId },
      'Stored newsletter From address is no longer a sendable sender identity — using the workspace default',
    );
  }
  const fromName = chosenFromName || settingsMap['communications.default_from_name'] || 'pplCRM Team';
  // A newsletter is the tenant's mail to their own supporters, so it must send from the tenant's own
  // verified-domain address — never a pplCRM address. assertTenantMaySendNewsletter (the verified-
  // domain gate) runs before this job is enqueued, so a permitted broadcast always has this set; fail
  // loudly rather than silently send from the platform domain if that gate is ever bypassed.
  const fromEmail = chosenFromEmailIsVerified ? chosenFromEmail : settingsMap['communications.default_from_email'];
  if (!fromEmail) {
    throw new Error(`Newsletter ${newsletterId}: no verified From address (send-guard invariant violated)`);
  }

  // Reply-to is only honored when it has been verified (mirrors settings save-time validation).
  const replyToRaw = (settingsMap['communications.reply_to'] || '').toLowerCase().trim();
  const replyTo = replyToRaw && verifiedEmails.includes(replyToRaw) ? replyToRaw : undefined;

  // Mandatory footer appended server-side so it cannot be removed from the editor: org name and
  // address, tenant disclaimer, and a SendGrid-substituted unsubscribe link.
  const footer = buildNewsletterFooter(
    settingsMap['organization.name'],
    settingsMap['organization.address'],
    settingsMap['communications.footer_disclaimer'],
  );

  // Render the stored editor HTML into email-ready HTML once (block-JSON stripped, relative image
  // URLs made absolute against APP_URL, preview text injected as a hidden preheader). Merge tokens
  // are left in the content and resolved per-recipient via SendGrid substitutions below.
  const renderedHtml = renderNewsletterHtml(newsletter.html_content || '', {
    baseUrl: env.appUrl,
    previewText: newsletter.preview_text,
  });
  // Uploaded images in this newsletter are going out in an email and must never be swept. Marked
  // before the first batch, and again on a resumed send (a no-op for rows already marked).
  await markNewsletterImagesSent(db, tenantId, newsletter.html_content);
  // Always send a text/plain part — HTML-only email is a spam-filter signal. When the composer
  // didn't provide one, derive it from the rendered HTML. The tokens come from the text as sent: the
  // derived text has "&" where the HTML has "&amp;", which makes a different token.
  const textContent = newsletter.plain_text_content || htmlToPlainText(renderedHtml);
  const mergeTokens = extractMergeTokens(newsletter.subject, renderedHtml, textContent);
  const finalHtml = renderedHtml + footer.html;
  const finalText = markTextTokens(textContent) + footer.text;

  const originalId = newsletter.resend_of_id ? String(newsletter.resend_of_id) : undefined;
  const attachments = await buildNewsletterAttachments(db, tenantId, newsletterId, originalId);

  // Batches sent by THIS execution (not by the send as a whole) — the pool-fairness budget below.
  let batchesThisRun = 0;

  // Keyset walk: loop until a batch yields no more recipients (see the empty-batch break below).
  // `offset`/`totalRecipients` are progress display only — they must NOT bound the loop, or a resume
  // after the audience shrank ahead of the cursor would stop early and skip the remaining recipients.
  for (;;) {
    // Re-check the tenant's blocked state every batch so an abuse tripwire (fired by the
    // SendGrid webhook while this send is in flight) or a payment hold (subscription going
    // past_due mid-send) stops the send mid-stream, not just the next one. The resume point
    // is already on the newsletter row for a supervised restart.
    const tenantNow = await loadSendingTenant(db, tenantId);
    if (tenantNow.suspended_at || tenantNow.sending_paused_at || hasPaymentHold(tenantNow)) {
      logger.warn(
        { tenantId, newsletterId, offset, deliveredCount },
        'Tenant sending is blocked — pausing newsletter mid-send',
      );
      const isWorkspaceBlocked = tenantNow.suspended_at !== null || tenantNow.sending_paused_at !== null;
      await pauseNewsletterSend(db, { tenantId, newsletterId }, isWorkspaceBlocked ? 'workspace_blocked' : 'payment');
      return;
    }

    // Per-tenant send-rate cap (hourly, plus the free-tier warm-up daily cap): trim the batch
    // to what's still allowed; when nothing is, hand the remainder to a continuation job and
    // free this worker slot instead of sleeping on it.
    const allowance = await remainingSendAllowance(db, tenantNow, new Date());
    if (allowance <= 0) {
      logger.info(
        { tenantId, newsletterId, offset, deliveredCount },
        'Per-tenant send cap reached — deferring remainder of newsletter send',
      );
      await deferRemainderOfSend(db, claim, progress(), RATE_CAP_DEFER_MS);
      return;
    }

    // Query a chunk of recipients using keyset pagination (WHERE email > cursor), NOT OFFSET, so a
    // recipient added/removed between batches can't shift the window. distinctOn(email) yields
    // exactly one row per address (matching the COUNT(DISTINCT email) total) while still carrying
    // the person fields the merge tokens need.
    const batchLimit = Math.min(NEWSLETTER_BATCH_SIZE, allowance);
    let chunkQuery = baseQuery
      .select([
        'persons.id',
        'persons.email',
        'persons.first_name',
        'persons.last_name',
        'persons.mobile',
        'persons.home_phone',
      ])
      .distinctOn('persons.email')
      .orderBy('persons.email', 'asc')
      .limit(batchLimit);
    if (cursor !== null) {
      chunkQuery = chunkQuery.where('persons.email', '>', cursor);
    }
    const chunkRows = await executeWithStatementTimeout<RecipientRow>(db, LONG_STATEMENT_TIMEOUT_MS, chunkQuery);

    const seen = new Set<string>();
    const recipients: NewsletterRecipient[] = [];
    for (const r of chunkRows) {
      const email = r.email?.trim();
      if (!email || seen.has(email)) continue;
      seen.add(email);
      recipients.push({
        email,
        substitutions: mergeTokens.length
          ? resolveMergeSubstitutions(mergeTokens, {
              email,
              firstName: r.first_name,
              lastName: r.last_name,
              phone: r.mobile || r.home_phone,
            })
          : undefined,
        // RFC 8058 one-click, required by Gmail/Yahoo for bulk senders. Scoped to this
        // newsletter's campaign so the header and the footer's <% unsubscribe %> link produce the
        // same outcome. Omitted for a campaign-less newsletter rather than silently widening to
        // "every campaign", which would opt the person out of more than they asked.
        listUnsubscribeUrl: campaignId
          ? `${env.apiUrl}/api/unsubscribe/${encodeUnsubscribeToken({
              tenantId,
              personId: String(r.id),
              email,
              campaignId,
            })}`
          : undefined,
      });
    }

    if (recipients.length === 0) {
      break;
    }

    // ── Claim the batch BEFORE sending it: at-most-once delivery ─────────────────────────────
    // Explicit product decision (2026-07-24): crash between claim and send → that batch is
    // skipped, never duplicated; duplicates were judged worse than gaps (spam-complaint
    // tripwires). So the advanced resume point is made durable in the job payload FIRST, then
    // SendGrid is called. Do not "fix" this back to send-then-persist.
    //
    // Transient HTTP failures (timeout, connection reset, 429/408/5xx) are retried in place
    // inside NewsletterEmailService. After those retries the catch around the send below separates
    // two cases: a batch known not to be delivered is sent again by the job's retry, and a batch
    // with an unknown outcome is skipped, as it is after a crash.
    //
    // The resume point is the max email of the batch about to go out: `recipients` is non-empty
    // here (length === 0 breaks above) and walked in ascending email order, so its final element
    // is past every address in this batch under the `email > cursor` keyset semantics — hence the
    // non-null assertion.
    const nextCursor = recipients[recipients.length - 1]!.email;
    const nextOffset = offset + chunkRows.length;
    // deliveredCount is only knowable after the send, so the claim persists the pre-send value and
    // stays best-effort: a retry after a crash resumes past this batch but may undercount what it
    // delivered.
    // The claim also re-checks, in one transaction, that this worker still owns the job and that the
    // newsletter was not paused or archived meanwhile; if either changed, nothing more is sent.
    // (No claim — a direct/handler-level invocation — means there is no payload to claim into and
    // therefore no durability here; the worker always passes one.)
    const nextPosition = { offset: nextOffset, cursor: nextCursor };
    if (!(await claimNewsletterBatch(db, claim, progress(), nextPosition))) return;

    let batchDelivered: number;
    try {
      batchDelivered = await newsletterMailSvc.sendNewsletter({
        fromName,
        fromEmail,
        replyTo,
        recipients,
        subject: markTextTokens(newsletter.subject || 'Newsletter'),
        html: finalHtml,
        text: finalText,
        sendgridApiKey,
        subuserUsername,
        newsletterId,
        tenantId,
        attachments,
      });
    } catch (sendError) {
      // Known not delivered: say so on the job row, so that the job's retry, or a resume if the job is
      // given up, sends to this batch again. Any other error leaves the outcome unknown, and so does
      // a failure to record it: the claim above then makes the retry skip these recipients.
      let sentAgainOnRetry = false;
      if (claim && sendError instanceof NewsletterSendError && !sendError.deliveryUnknown) {
        try {
          sentAgainOnRetry = await markClaimFailed(db, claim, { ...progress(), ...nextPosition });
        } catch (err: unknown) {
          logger.error({ err, tenantId, newsletterId }, 'Could not record the failed newsletter batch on its job');
        }
      }
      // Put exactly who is affected, and what happens to them, into the error message: the worker
      // records it on the job row.
      const rangeStart = cursor === null ? 'start of audience' : `after ${cursor} (exclusive)`;
      const consequence = sentAgainOnRetry
        ? 'not mailed, and sent to again on job retry or resume'
        : 'skipped on job retry because it is not certain that they were not mailed';
      throw new InternalError(
        `Newsletter ${newsletterId}: batch send failed after in-place retries — ` +
          `${recipients.length} recipients ${consequence} ` +
          `(email range: ${rangeStart} up to ${nextCursor} inclusive)`,
        undefined,
        { cause: sendError },
      );
    }

    deliveredCount += batchDelivered;
    offset = nextOffset;
    cursor = nextCursor;

    // Before anything else that can fail: from here a resume must start after this batch.
    await recordDeliveredPosition(db, progress());

    // Meter the batch — this row is what the warm-up and hourly caps SUM over. It stays AFTER the
    // send, which is the flip side of the at-most-once ordering: a batch whose send crashes goes
    // unmetered, so the caps can err permissive by at most one batch. Accepted — metering pre-send
    // would spend a tenant's allowance on mail that may never have left.
    await logNewsletterBatch(db, tenantId, newsletterId, batchDelivered);
    // A resend cannot be resent, so nothing reads who received one.
    if (!originalId) {
      const emails = recipients.map((recipient) => recipient.email);
      await recordNewsletterRecipients(db, { tenantId, newsletterId }, emails);
    }

    // Pool fairness, not rate limiting: stop after a fixed number of batches so other tenants'
    // jobs get a turn on this slot, and let the send continue immediately in a fresh execution.
    // A short final batch means the keyset walk is exhausted — nothing left to hand over, so fall
    // through and let the next iteration break into the completion path instead.
    batchesThisRun += 1;
    if (batchesThisRun >= MAX_BATCHES_PER_EXECUTION && chunkRows.length === batchLimit) {
      logger.info(
        { tenantId, newsletterId, offset, deliveredCount, batchesThisRun },
        'Batch budget for this execution reached — yielding the worker slot and continuing the send',
      );
      await deferRemainderOfSend(db, claim, progress(), YIELD_DEFER_MS);
      return;
    }

    // Add a small delay between batches to respect rate limits
    if (offset < totalRecipients) {
      await new Promise((resolve) => setTimeout(resolve, BATCH_DELAY_MS));
    }
  }

  if (!(await markNewsletterSent(db, claim, progress()))) return;

  // Log user activity
  const userActivity = new UserActivityRepo();
  await userActivity.log({
    tenant_id: tenantId,
    user_id: userId,
    activity: 'send',
    entity: 'newsletters',
    entity_id: newsletterId,
    quantity: totalRecipients,
    // deliveredCount is best-effort (see the status update above) — treat it as "at least this
    // many", never as an exact audit figure.
    metadata: { recipientsCount: totalRecipients, deliveredCount },
  });

  const { queueUsageLimitCheck } = await import('../../modules/billing/usage-limits');
  await queueUsageLimitCheck(tenantId, db);
}

// Send-log rows meter the monthly plan allowance over the tenant's billing cycle (sendWindow in
// send-guards.ts), and a cycle can span a 31-day month — 32 days keeps every row of the longest
// possible cycle alive (plus a day of slack) so the meter never undercounts near renewal.
const SEND_LOG_RETENTION_DAYS = 32;

export async function handlePruneNewsletterEvents(db: Kysely<Models>): Promise<void> {
  await pruneNewsletterEvents(db);
  await scheduleNextRun(db, 'prune_newsletter_events', CRON_JOBS.prune_newsletter_events);
}

// Event types that warrant keeping a per-newsletter engagement record.
// Delivery-only events (delivered, deferred, processed) are not stored.
const ENGAGEMENT_EVENT_TYPES = new Set(['open', 'click', 'unsubscribe', 'group_unsubscribe', 'bounce', 'spamreport']);

async function pruneNewsletterEvents(db: Kysely<Models>): Promise<void> {
  const tenants: { id: string; subscription_plan: string | null }[] = await db
    .selectFrom('tenants')
    .select(['id', 'subscription_plan'])
    .execute();

  for (const tenant of tenants) {
    try {
      const planKey = getPlanDef(tenant.subscription_plan)?.key ?? 'free';
      const retentionDays =
        planKey === 'movement' || planKey === 'enterprise'
          ? 90
          : planKey === 'grassroots'
            ? 30
            : SHORTEST_EVENT_RETENTION_DAYS;

      const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
      const tenantId = String(tenant.id);

      // Send-log rows only feed the rolling-window send caps (24h max) — prune with the events.
      await withStatementTimeout(db, LONG_STATEMENT_TIMEOUT_MS, (trx) =>
        trx
          .deleteFrom('newsletter_send_log')
          .where('tenant_id', '=', tenantId)
          .where('created_at', '<', new Date(Date.now() - SEND_LOG_RETENTION_DAYS * DAY_MS))
          .execute(),
      );

      // Fetch events older than the retention window that are engagement events.
      const expiringEvents: {
        newsletter_id: string;
        email: string;
        event_type: string;
        bounce_type: string | null;
        timestamp: Date;
      }[] = await withStatementTimeout(db, LONG_STATEMENT_TIMEOUT_MS, (trx) =>
        trx
          .selectFrom('newsletter_events')
          .select(['newsletter_id', 'email', 'event_type', 'bounce_type', 'timestamp'])
          .where('tenant_id', '=', tenantId)
          .where('created_at', '<', cutoff)
          .execute(),
      );

      // Group by (newsletter_id, email) to produce one upsert per recipient.
      const grouped = new Map<
        string,
        {
          newsletter_id: string;
          email: string;
          open_count: number;
          click_count: number;
          has_unsubscribed: boolean;
          hard_bounced: boolean;
          soft_bounced: boolean;
          first_opened_at: Date | null;
          last_opened_at: Date | null;
          first_clicked_at: Date | null;
          last_clicked_at: Date | null;
          bounced_at: Date | null;
          unsubscribed_at: Date | null;
        }
      >();

      for (const ev of expiringEvents) {
        if (!ENGAGEMENT_EVENT_TYPES.has(ev.event_type)) continue;

        const { email } = ev;
        const key = `${ev.newsletter_id}::${email}`;
        let agg = grouped.get(key);
        if (!agg) {
          agg = {
            newsletter_id: ev.newsletter_id,
            email,
            open_count: 0,
            click_count: 0,
            has_unsubscribed: false,
            hard_bounced: false,
            soft_bounced: false,
            first_opened_at: null,
            last_opened_at: null,
            first_clicked_at: null,
            last_clicked_at: null,
            bounced_at: null,
            unsubscribed_at: null,
          };
          grouped.set(key, agg);
        }
        const ts = new Date(ev.timestamp);

        if (ev.event_type === 'open') {
          agg.open_count++;
          if (!agg.first_opened_at || ts < agg.first_opened_at) agg.first_opened_at = ts;
          if (!agg.last_opened_at || ts > agg.last_opened_at) agg.last_opened_at = ts;
        } else if (ev.event_type === 'click') {
          agg.click_count++;
          if (!agg.first_clicked_at || ts < agg.first_clicked_at) agg.first_clicked_at = ts;
          if (!agg.last_clicked_at || ts > agg.last_clicked_at) agg.last_clicked_at = ts;
        } else if (ev.event_type === 'unsubscribe' || ev.event_type === 'group_unsubscribe') {
          agg.has_unsubscribed = true;
          if (!agg.unsubscribed_at || ts < agg.unsubscribed_at) agg.unsubscribed_at = ts;
        } else if (ev.event_type === 'bounce') {
          // SendGrid calls a temporary refusal 'blocked'. Anything else, or no type, is permanent.
          if (ev.bounce_type === 'blocked') agg.soft_bounced = true;
          else agg.hard_bounced = true;
          if (!agg.bounced_at) agg.bounced_at = ts;
        } else if (ev.event_type === 'spamreport') {
          agg.has_unsubscribed = true;
          if (!agg.unsubscribed_at || ts < agg.unsubscribed_at) agg.unsubscribed_at = ts;
        }
      }

      // Upsert aggregated rows, then delete the raw events.
      if (grouped.size > 0) {
        await db.transaction().execute(async (trx) => {
          await extendStatementTimeout(trx, LONG_STATEMENT_TIMEOUT_MS);
          for (const row of grouped.values()) {
            await trx
              .insertInto('person_newsletter_engagements')
              .values({
                tenant_id: tenantId,
                newsletter_id: row.newsletter_id,
                email: row.email,
                open_count: row.open_count,
                click_count: row.click_count,
                has_unsubscribed: row.has_unsubscribed,
                hard_bounced: row.hard_bounced,
                soft_bounced: row.soft_bounced,
                first_opened_at: row.first_opened_at,
                last_opened_at: row.last_opened_at,
                first_clicked_at: row.first_clicked_at,
                last_clicked_at: row.last_clicked_at,
                bounced_at: row.bounced_at,
                unsubscribed_at: row.unsubscribed_at,
              })
              .onConflict((oc) =>
                oc.columns(['tenant_id', 'newsletter_id', 'email']).doUpdateSet((eb) => ({
                  open_count: sql`person_newsletter_engagements.open_count + ${eb.ref('excluded.open_count')}`,
                  click_count: sql`person_newsletter_engagements.click_count + ${eb.ref('excluded.click_count')}`,
                  has_unsubscribed: sql`person_newsletter_engagements.has_unsubscribed OR excluded.has_unsubscribed`,
                  hard_bounced: sql`person_newsletter_engagements.hard_bounced OR excluded.hard_bounced`,
                  soft_bounced: sql`person_newsletter_engagements.soft_bounced OR excluded.soft_bounced`,
                  first_opened_at: sql`LEAST(person_newsletter_engagements.first_opened_at, excluded.first_opened_at)`,
                  last_opened_at: sql`GREATEST(person_newsletter_engagements.last_opened_at, excluded.last_opened_at)`,
                  first_clicked_at: sql`LEAST(person_newsletter_engagements.first_clicked_at, excluded.first_clicked_at)`,
                  last_clicked_at: sql`GREATEST(person_newsletter_engagements.last_clicked_at, excluded.last_clicked_at)`,
                  bounced_at: sql`COALESCE(person_newsletter_engagements.bounced_at, excluded.bounced_at)`,
                  unsubscribed_at: sql`COALESCE(person_newsletter_engagements.unsubscribed_at, excluded.unsubscribed_at)`,
                })),
              )
              .execute();
          }

          await trx
            .deleteFrom('newsletter_events')
            .where('tenant_id', '=', tenantId)
            .where('created_at', '<', cutoff)
            .execute();
        });
      } else {
        // No engagement events to aggregate — still prune non-engagement events.
        await withStatementTimeout(db, LONG_STATEMENT_TIMEOUT_MS, (trx) =>
          trx
            .deleteFrom('newsletter_events')
            .where('tenant_id', '=', tenantId)
            .where('created_at', '<', cutoff)
            .execute(),
        );
      }
    } catch (err) {
      logger.error({ err }, `[prune_newsletter_events] Failed for tenant ${tenant.id}`);
    }
  }
}

/**
 * Fetches files attached to this newsletter (entity_type = 'newsletter') and downloads them as
 * base64 email attachments. If the tenant is at or over its storage quota, attachments are skipped
 * (the newsletter still sends, just without them) — mirrors the Storage settings quota warning.
 *
 * A resend is a newsletter row of its own, so it also gets the files of the newsletter it repeats
 * (`resendOfId`). The file rows are not copied: two rows sharing a stored file make deleting unsafe.
 */
export async function buildNewsletterAttachments(
  db: Kysely<Models>,
  tenantId: string,
  newsletterId: string,
  resendOfId?: string,
): Promise<NewsletterAttachment[] | undefined> {
  const filesRepo = new FilesRepo();
  const rows: { filename: string; storage_key: string; mime_type: string | null }[] = [];
  for (const entityId of resendOfId ? [resendOfId, newsletterId] : [newsletterId]) {
    const files = await filesRepo.getAllWithCounts({
      tenant_id: tenantId,
      options: { entityType: 'newsletter', entityId },
    });
    rows.push(...files.rows);
  }
  if (rows.length === 0) return undefined;

  const tenant = await db
    .selectFrom('tenants')
    .select(['subscription_plan', 'subscription_quantity'])
    .where('id', '=', tenantId)
    .executeTakeFirst();
  const quotaBytes = getPlanLimits(tenant?.subscription_plan, tenant?.subscription_quantity ?? 1).storageBytes;
  const usedBytes = await filesRepo.getTotalBytes(tenantId);
  if (usedBytes >= quotaBytes) {
    logger.warn(
      `Newsletter ${newsletterId} for tenant ${tenantId} is at/over its storage quota — sending without attachments.`,
    );
    return undefined;
  }

  const storageService = new StorageService();
  const attachments: NewsletterAttachment[] = [];
  for (const file of rows) {
    try {
      const buffer = await storageService.download(file.storage_key);
      attachments.push({
        content: buffer.toString('base64'),
        filename: file.filename,
        type: file.mime_type || undefined,
      });
    } catch (err) {
      logger.error({ err }, `Failed to download newsletter attachment ${file.storage_key}`);
    }
  }
  return attachments.length > 0 ? attachments : undefined;
}

/**
 * Put a scheduled newsletter that cannot be sent back into drafts and tell someone. All of it is
 * saved together: a draft is not looked at again, so a notice that failed on its own would be lost.
 */
async function returnToDraftWithNotice(
  db: Kysely<Models>,
  newsletter: { tenantId: string; newsletterId: string; name: string; updatedById: string; dueAt: Date },
  reason: string,
): Promise<void> {
  const { tenantId, newsletterId, name, updatedById, dueAt } = newsletter;
  const work = async (trx: Kysely<Models>): Promise<void> => {
    const reverted = await trx
      .updateTable('newsletters')
      .set({ status: 'draft', send_date: null, updated_at: new Date() })
      .where('tenant_id', '=', tenantId)
      .where('id', '=', newsletterId)
      .where('status', '=', 'scheduled')
      .where('send_date', '<=', dueAt)
      .executeTakeFirst();
    if (Number(reverted.numUpdatedRows) === 0) {
      // It was sent, archived, deleted, unscheduled or moved after the run read it. Writing 'draft'
      // would stop a send in progress or bring back an archived newsletter.
      logger.info({ tenantId, newsletterId, reason }, '[scheduled-newsletter] No longer scheduled; skipping');
      return;
    }
    logger.warn({ tenantId, newsletterId, reason }, '[scheduled-newsletter] Could not fire — back to draft');

    const message = `"${name}" was not sent at its scheduled time: ${reason} It's back in your drafts.`;
    // Tell the last editor. If they have since been deactivated or deleted they cannot act on it (and
    // must not be emailed workspace news), so the workspace's owner/admin is told instead; otherwise
    // nobody active would learn the newsletter did not go out.
    const editor = await findUserToNotify(trx, tenantId, updatedById);
    const user = editor
      ? { id: updatedById, email: editor.email, first_name: editor.first_name }
      : await findStaffAlertRecipient(trx, tenantId);
    if (!user) {
      logger.warn({ tenantId, newsletterId }, '[scheduled-newsletter] No active user to tell it was not sent');
      return;
    }
    await trx
      .insertInto('notifications')
      .values({
        tenant_id: tenantId,
        user_id: user.id,
        title: 'Scheduled newsletter not sent',
        message,
        type: 'warning',
        read: false,
        // The newsletter is a draft again, so the bell opens it in the editor.
        link: `/newsletters/${newsletterId}/edit`,
      })
      .execute();
    if (!user.email) return;
    await scheduledSendMailService.enqueueMail(
      {
        to: user.email,
        subject: 'Your scheduled newsletter was not sent',
        text: `Hi ${user.first_name || 'there'},\n\n${message}\n\nOpen the newsletter to fix the issue and send it when you're ready.`,
        html: html`<h2>Scheduled newsletter not sent</h2>
          <p>Hi ${user.first_name || 'there'},</p>
          <p>${message}</p>
          <p>Open the newsletter to fix the issue and send it when you're ready.</p>`,
        tenant_id: tenantId,
      },
      trx,
    );
  };
  await (db.isTransaction ? work(db) : db.transaction().execute(work));
}

/**
 * Fires newsletters saved as `scheduled` whose send time has arrived. The newsletter row is the
 * single source of truth — there is no future-dated job to edit or cancel; rescheduling is a
 * plain `update` of send_date and cancelling flips status back to draft. The cron calls the
 * normal `sendNewsletter` path, so demo-mode, send-guards, and the content preflight all run at
 * fire time (not at schedule time), and the `queuing` status it sets is itself the dedupe
 * against the next tick.
 *
 * A temporary error (the database, the network) leaves it scheduled, and the next run tries again,
 * for up to SCHEDULED_SEND_GIVE_UP_MS after its send time.
 *
 * A newsletter that cannot fire (preflight turned blocked, tenant paused/suspended/payment hold,
 * allowance exhausted) reverts to draft with send_date cleared — it must not silently re-fire —
 * and the scheduling user is told via an in-app notification plus an email.
 */
export async function handleProcessScheduledNewsletters(db: Kysely<Models>): Promise<void> {
  const now = new Date();
  // NOTE: unscoped by design — the cron scans every tenant's scheduled newsletters in one pass;
  // each row carries the tenant_id that scopes the actual send (sendNewsletter re-checks it).
  // eslint-disable-next-line local/no-unscoped-db-query
  const due = await db
    .selectFrom('newsletters')
    .select(['id', 'tenant_id', 'name', 'send_date', 'updatedby_id'])
    .where('status', '=', 'scheduled')
    .where('send_date', '<=', now)
    .limit(50)
    .execute();

  if (due.length > 0) {
    const { NewslettersController } = await import('../../modules/newsletters/controller');
    const controller = new NewslettersController();

    for (const row of due) {
      const tenantId = String(row.tenant_id);
      const newsletterId = String(row.id);
      const updatedById = String(row.updatedby_id);
      try {
        await controller.sendNewsletter(tenantId, newsletterId, updatedById, { onlyIfDueAt: now });
        logger.info({ tenantId, newsletterId }, '[scheduled-newsletter] Fired at scheduled time');
      } catch (err) {
        // A ConflictError means a concurrent "Send now" already claimed this newsletter (it is now
        // queuing/sending), or the user cancelled or moved its schedule since the query above. That is
        // not a failure to fire — do NOT revert it to draft or notify the user.
        if (err instanceof ConflictError) {
          logger.info(
            { tenantId, newsletterId },
            '[scheduled-newsletter] No longer due (sent, cancelled or rescheduled meanwhile); skipping',
          );
          continue;
        }
        const refusal = sendRefusalMessage(err);
        if (refusal === null) {
          const lateMs = row.send_date ? now.getTime() - new Date(row.send_date).getTime() : 0;
          const willRetry = lateMs < SCHEDULED_SEND_GIVE_UP_MS;
          logger.error({ err, tenantId, newsletterId, willRetry }, '[scheduled-newsletter] Failed to start the send');
          if (willRetry) continue;
        }
        const reason = refusal ?? 'Something went wrong on our side and trying again did not help.';
        try {
          await returnToDraftWithNotice(
            db,
            { tenantId, newsletterId, name: row.name, updatedById, dueAt: now },
            reason,
          );
        } catch (noticeErr) {
          // Nothing was saved, so it is still scheduled and the next run comes here again.
          logger.error({ err: noticeErr, tenantId, newsletterId }, '[scheduled-newsletter] Could not return to draft');
        }
      }
    }
  }

  await scheduleNextRun(db, 'process_scheduled_newsletters', CRON_JOBS.process_scheduled_newsletters);
}

/**
 * Builds the mandatory newsletter footer appended server-side at send time (so it cannot be removed
 * from the editor). Contains the organization name and address, the tenant footer disclaimer, and a SendGrid
 * substitution tag (`<% unsubscribe %>`) that SendGrid replaces with a working unsubscribe link when
 * subscription tracking is enabled.
 */
function buildNewsletterFooter(
  orgName?: string,
  address?: string,
  disclaimer?: string,
): { html: string; text: string } {
  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  const htmlParts: string[] = [];
  const textParts: string[] = [];

  const name = (orgName || '').trim();
  if (name) {
    htmlParts.push(`<div style="font-weight:bold">${esc(name)}</div>`);
    textParts.push(name);
  }

  const addr = (address || '').trim();
  if (addr) {
    htmlParts.push(`<div>${esc(addr).replace(/\n/g, '<br>')}</div>`);
    textParts.push(addr);
  }

  const disc = (disclaimer || '').trim();
  if (disc) {
    htmlParts.push(`<div>${esc(disc).replace(/\n/g, '<br>')}</div>`);
    textParts.push(disc);
  }

  // SendGrid substitution tag — replaced with the recipient's unsubscribe URL.
  htmlParts.push('<div><a href="<% unsubscribe %>">Unsubscribe</a></div>');
  textParts.push('Unsubscribe: <% unsubscribe %>');

  // Always the last line: platform attribution linking to the marketing site.
  htmlParts.push(
    '<div style="margin-top:8px">powered by <a href="https://pplcrm.com" style="color:#888">pplCRM</a></div>',
  );
  textParts.push('powered by pplCRM (https://pplcrm.com)');

  const html = `<hr style="margin-top:24px"><div style="font-size:12px;color:#888;margin-top:8px">${htmlParts.join('')}</div>`;
  const text = `\n\n----\n${textParts.join('\n')}`;

  return { html, text };
}

/**
 * A newsletter whose send job is given up moves to paused, so its owner can resume it. Without
 * this it stayed 'sending' with no job behind it, and could be neither resumed nor edited.
 *
 * Runs only when this worker marked the job failed: if the row now belongs to another worker, that
 * worker is sending the newsletter and pausing it would stop a healthy send.
 */
export const newsletterSendFailureHook: JobFailureHook = {
  name: 'newsletter-send',
  requiresRowMarkedFailed: true,
  matches: (payload) => payload.type === 'send-newsletter',
  async onPermanentFailure({ cause, db, jobId, payload }) {
    if (cause === 'worker-died') {
      // Stale recovery read this payload from the row as it marked it failed.
      await pauseNewsletterAfterFailedJob(db, payload);
      return;
    }
    // Re-read: the send moves the claimed position in the stored payload while it runs, so the
    // payload the worker started with is out of date.
    const failedJob = await db
      .selectFrom('background_jobs')
      .select('payload')
      .where('id', '=', jobId)
      .executeTakeFirst();
    await pauseNewsletterAfterFailedJob(db, failedJob?.payload);
  },
};
