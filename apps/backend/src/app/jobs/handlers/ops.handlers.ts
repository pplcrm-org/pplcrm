import { operationsReport } from '../../lib/mail/messages/operations';
import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { env } from '../../../env';
import { logger } from '../../logger';
import { escapeHtml } from '../../lib/html-escape';
import type { EmailContent } from '../../lib/mail/email-content';
import { NewsletterEmailService } from '../../lib/mail/newsletter-mail.service';
import type { MailAttachment } from '../../lib/mail/transactional-mail.service';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { StorageService } from '../../lib/storage.service';
import { CRON_JOBS } from '../../lib/jobs/cron-registry';
import { GEOCODE_PRIORITY } from '../../lib/jobs/job-claim';
import type { JobPayloadOf } from '../../lib/jobs/job-payloads';
import { describeMissedEvents } from '../../lib/jobs/missed-event-checks';
import { scheduleNextRun } from '../../lib/jobs/reschedule';

const mailService = new TransactionalEmailService({ defaultAudience: 'account' });

const HEARTBEAT_NAME = 'ops_watchdog';
// First run (or lost details) looks back this far for failures.
const DEFAULT_LOOKBACK_MS = 15 * 60 * 1000;
// Oldest eligible pending job older than this = the queue is jammed/backlogged.
const BACKLOG_ALERT_MS = 10 * 60 * 1000;
// A persistent condition (the queue backlog) is re-alerted at most once per this window. New
// failures found in a cycle are never suppressed — see handleOpsWatchdog.
const ALERT_SUPPRESSION_MS = 6 * 60 * 60 * 1000;
// Fingerprint of the one persistent (state, not event) condition the watchdog reports.
const STATE_FINGERPRINT_BACKLOG = 'backlog';

// details is untyped jsonb; parse defensively and fall back to {} on any historical shape.
const heartbeatDetailsSchema = z
  .object({
    last_checked_at: z.string().optional(),
    last_alert_fingerprint: z.string().optional(),
    last_alerted_at: z.string().optional(),
  })
  .catch({});

interface FailureGroup {
  key: string;
  count: number;
  sample_error: string;
}

/**
 * Ops watchdog — the "who tells the operator" half of observability (the Azure availability
 * probes are the "is it up" half; see infra/azure/main.bicep).
 *
 * Every cycle it:
 *   1. digests NEW failures since the last cycle (failed background_jobs / webhook_events, a
 *      backlogged queue, newly sending-paused tenants, missed Stripe or SendGrid events) and emails them to OPS_ALERT_EMAIL;
 *   2. updates the `ops_heartbeats` row that `GET /healthz/worker` reads — the dead-man beat.
 *      The beat happens ONLY when a full claim→execute→complete cycle works, which is exactly
 *      what makes the external probe catch a wedged worker while the API stays healthy.
 *
 * All queries here are cross-tenant by design (this is a platform-level operator digest, not a
 * tenant surface). The local/no-unscoped-db-query rule now covers lib/** too; these queries pass
 * because the queue/ops tables they touch (background_jobs, webhook_events, ops_heartbeats,
 * tenants) are on its ignoreTables list.
 */
export async function handleOpsWatchdog(db: Kysely<Models>): Promise<void> {
  const now = new Date();

  const row = await db
    .selectFrom('ops_heartbeats')
    .select('details')
    .where('name', '=', HEARTBEAT_NAME)
    .executeTakeFirst();
  const details = heartbeatDetailsSchema.parse(row?.details ?? {});
  const watermark = details.last_checked_at
    ? new Date(details.last_checked_at)
    : new Date(now.getTime() - DEFAULT_LOOKBACK_MS);

  // Newly dead-lettered background jobs since the last cycle, grouped by job type.
  const failedJobs: FailureGroup[] = await db
    .selectFrom('background_jobs')
    .select([
      sql<string>`coalesce(payload->>'type', 'unknown')`.as('key'),
      sql<number>`count(*)::int`.as('count'),
      sql<string>`max(left(coalesce(error, ''), 300))`.as('sample_error'),
    ])
    .where('status', '=', 'failed')
    .where('updated_at', '>', watermark)
    .groupBy(sql`coalesce(payload->>'type', 'unknown')`)
    .execute();

  // Newly failed Stripe webhook events (drained by webhook-worker.ts).
  const failedWebhooks: FailureGroup[] = await db
    .selectFrom('webhook_events')
    .select([
      'type as key',
      sql<number>`count(*)::int`.as('count'),
      sql<string>`max(left(coalesce(error, ''), 300))`.as('sample_error'),
    ])
    .where('status', '=', 'failed')
    .where('updated_at', '>', watermark)
    .groupBy('type')
    .execute();

  // Queue health: oldest job that is eligible to run but still pending. Address lookups are left out:
  // they wait on purpose while any other job is due, for hours after a large import.
  const backlog = await db
    .selectFrom('background_jobs')
    .select(sql<Date | null>`min(run_at)`.as('oldest_run_at'))
    .where('status', '=', 'pending')
    .where('run_at', '<=', now)
    .where('priority', '>', GEOCODE_PRIORITY)
    .executeTakeFirst();
  const backlogAgeMs = backlog?.oldest_run_at ? now.getTime() - new Date(backlog.oldest_run_at).getTime() : 0;
  const backlogged = backlogAgeMs > BACKLOG_ALERT_MS;

  // Tenants tripped into sending-pause since the last cycle (see pplcrm-sending-guards).
  const newlyPausedTenants = await db
    .selectFrom('tenants')
    .select(['id', 'name', 'sending_paused_at'])
    .where('sending_paused_at', '>', watermark)
    .execute();

  // What the daily check for missed Stripe and SendGrid events found, or could not check.
  const missedEvents = await describeMissedEvents(db, watermark);

  const sections: string[] = [];
  if (failedJobs.length > 0) {
    sections.push(formatFailureSection('Failed background jobs', failedJobs));
  }
  if (failedWebhooks.length > 0) {
    sections.push(formatFailureSection('Failed webhook events', failedWebhooks));
  }
  if (backlogged) {
    sections.push(
      `Queue backlog: the oldest runnable pending job has been waiting ${Math.round(backlogAgeMs / 60000)} minutes.`,
    );
  }
  if (newlyPausedTenants.length > 0) {
    const lines = newlyPausedTenants.map((t) => `  - ${t.name} (tenant ${t.id})`);
    sections.push(`Tenants newly paused from sending:\n${lines.join('\n')}`);
  }
  if (missedEvents) sections.push(missedEvents.section);

  let alertFingerprint = details.last_alert_fingerprint;
  let alertedAt = details.last_alerted_at;
  // If the alert cannot be sent by either route (see sendOperatorReport),
  // the failure is held here so the heartbeat write and next-run scheduling below still happen,
  // then rethrown at the end so the job is still recorded as failed.
  let mailFailure: { error: unknown } | undefined;
  if (sections.length > 0) {
    // Two kinds of finding, suppressed differently:
    //  - Window findings (failed jobs, failed webhooks, newly paused tenants, missed events) are events that
    //    happened since the watermark. The watermark moves on after this cycle, so a later cycle
    //    never sees them again — suppressing one means it is never reported at all. They always
    //    alert.
    //  - State findings (the queue backlog) describe a condition that is still true on the next
    //    cycle. Only these are fingerprinted and suppressed for ALERT_SUPPRESSION_MS, so a
    //    persistent backlog does not re-alert every 5 minutes.
    const hasNewEvents =
      failedJobs.length > 0 || failedWebhooks.length > 0 || newlyPausedTenants.length > 0 || missedEvents !== null;
    const stateFingerprint = backlogged ? STATE_FINGERPRINT_BACKLOG : '';
    const suppressed =
      !hasNewEvents &&
      stateFingerprint === details.last_alert_fingerprint &&
      details.last_alerted_at != null &&
      now.getTime() - new Date(details.last_alerted_at).getTime() < ALERT_SUPPRESSION_MS;

    if (suppressed) {
      logger.info({ fingerprint: stateFingerprint }, 'Ops watchdog: persistent condition unchanged, alert suppressed');
    } else if (env.opsAlertEmail == null) {
      logger.warn({ sections }, 'Ops watchdog found problems but OPS_ALERT_EMAIL is not set — no email sent');
    } else {
      const body = sections.join('\n\n');
      logger.warn({ sections }, 'Ops watchdog: sending problem digest');
      // Send directly (not via the mail queue): if the queue is the sick component, the alert
      // would sit behind the very backlog it is reporting.
      try {
        await sendOperatorReport({
          to: env.opsAlertEmail,
          ...operationsReport({
            subject: `pplCRM ops: ${summarize(failedJobs, failedWebhooks, backlogged, newlyPausedTenants.length, missedEvents?.summary)}`,
            body,
          }),
        });
        // Stamp the fingerprint only on a successful send — on failure the next cycle must
        // re-attempt the alert rather than suppress it as already-sent.
        alertFingerprint = stateFingerprint;
        alertedAt = now.toISOString();
      } catch (err) {
        mailFailure = { error: err };
      }
    }
  }

  // The dead-man beat — reached when the CHECKS above succeeded, even if the alert email did
  // not go out. That keeps the heartbeat's meaning truthful ("the watchdog's checks ran"),
  // which is exactly what /healthz/worker is probing — a mail-provider outage must not page
  // "worker dead". Upsert so a missing row (fresh DB) heals itself rather than failing the
  // cron forever.
  //
  // When the alert email failed, the watermark is NOT advanced: the next cycle reads the same
  // window again and re-attempts the alert, instead of moving past failures nobody was told about.
  const newDetails = JSON.stringify({
    last_checked_at: mailFailure ? watermark.toISOString() : now.toISOString(),
    last_alert_fingerprint: alertFingerprint,
    last_alerted_at: alertedAt,
  });
  await db
    .insertInto('ops_heartbeats')
    .values({ name: HEARTBEAT_NAME, beat_at: now, details: newDetails })
    .onConflict((oc) => oc.column('name').doUpdateSet({ beat_at: now, details: newDetails }))
    .execute();

  await scheduleNextRun(db, 'ops_watchdog', CRON_JOBS.ops_watchdog);

  // Rethrow the captured mail failure so the job is still recorded as failed and shows up in
  // the next ops digest. scheduleNextRun is idempotent under its advisory-lock dedup (see
  // reschedule.ts), so this rethrow path — where the worker's rescheduleCronJobOnFailure also
  // runs — cannot double-queue the chain.
  if (mailFailure) throw mailFailure.error;
}

/**
 * Send the problem report by Postmark, and by SendGrid when Postmark does not take it. The report is
 * often about Postmark itself: then every sign-in and receipt email fails, and so would the message
 * that says so. Throws only when neither service took it, so the caller reports the findings again.
 */
async function sendOperatorReport(mail: { to: string } & EmailContent): Promise<void> {
  try {
    await mailService.sendMail(mail);
  } catch (postmarkError) {
    logger.error({ err: postmarkError }, 'Ops watchdog: Postmark did not take the report, trying SendGrid');
    // Without a key the newsletter service only writes to the log and reports success.
    if (!env.sendgridApiKey) throw postmarkError;
    const cause = postmarkError instanceof Error ? (postmarkError.cause ?? postmarkError) : postmarkError;
    const notice =
      'Postmark did not take this report, so it was sent by SendGrid. Sign-in, account and receipt emails go by ' +
      `Postmark and probably fail too. Postmark error: ${cause instanceof Error ? cause.message : String(cause)}`;
    try {
      await new NewsletterEmailService().sendNewsletter({
        fromName: env.postmarkFromName,
        fromEmail: env.postmarkFromEmail,
        recipients: [{ email: mail.to }],
        subject: mail.subject,
        text: `${notice}\n\n${mail.text}`,
        html: `<p>${escapeHtml(notice)}</p>${String(mail.html)}`,
      });
    } catch (sendgridError) {
      throw new AggregateError(
        [postmarkError, sendgridError],
        'The operator report could not be sent by Postmark or by SendGrid',
        { cause: sendgridError },
      );
    }
  }
}

// Postmark's total-message cap is 10 MB; leave headroom for the body + inline logo.
const MAX_SCREENSHOT_ATTACH_BYTES = 7 * 1024 * 1024;

/**
 * Email a user-submitted bug report to the operator (see modules/bug-reports). Sent to
 * OPS_ALERT_EMAIL with the Postmark from-address as the fallback — a bug report must not be
 * silently dropped just because the ops alert address isn't configured. The screenshot is
 * attached to the email itself: the blob is private and the operator has no tenant session,
 * so an attachment is the only zero-auth way for them to see it.
 */
export async function handleSendBugReportEmail(
  payload: JobPayloadOf<'send-bug-report-email'>,
  db: Kysely<Models>,
): Promise<void> {
  const report = await db
    .selectFrom('bug_reports')
    .selectAll()
    .where('tenant_id', '=', payload.tenant_id)
    .where('id', '=', payload.bugReportId)
    .executeTakeFirst();
  if (!report) {
    logger.warn({ bugReportId: payload.bugReportId }, 'Bug report email: report row not found, skipping');
    return;
  }

  const reporter = await db
    .selectFrom('authusers')
    .select(['email', 'first_name', 'last_name', 'role', 'campaign_id'])
    .where('tenant_id', '=', payload.tenant_id)
    .where('id', '=', report.created_by)
    .executeTakeFirst();
  const tenant = await db.selectFrom('tenants').select(['name']).where('id', '=', payload.tenant_id).executeTakeFirst();

  const attachments: MailAttachment[] = [];
  let screenshotNote = 'none';
  if (report.screenshot_file_id) {
    const file = await db
      .selectFrom('files')
      .select(['filename', 'mime_type', 'size_bytes', 'storage_key'])
      .where('tenant_id', '=', payload.tenant_id)
      .where('id', '=', report.screenshot_file_id)
      .executeTakeFirst();
    if (!file) {
      screenshotNote = 'referenced upload no longer exists';
    } else if (Number(file.size_bytes ?? 0) > MAX_SCREENSHOT_ATTACH_BYTES) {
      screenshotNote = `too large to attach (${file.filename}, ${file.size_bytes} bytes, storage key ${file.storage_key})`;
    } else {
      try {
        const data = await new StorageService().download(file.storage_key);
        attachments.push({
          name: file.filename || 'screenshot.png',
          contentBase64: data.toString('base64'),
          contentType: file.mime_type ?? 'application/octet-stream',
        });
        screenshotNote = `attached (${file.filename})`;
      } catch (err) {
        logger.error({ err, bugReportId: payload.bugReportId }, 'Bug report email: screenshot download failed');
        screenshotNote = `download failed (storage key ${file.storage_key})`;
      }
    }
  }

  const reporterName = [reporter?.first_name, reporter?.last_name].filter(Boolean).join(' ') || 'unknown';
  const body = [
    `Reference: BR-${report.id}`,
    `Tenant: ${tenant?.name ?? 'unknown'} (${payload.tenant_id})`,
    `Reporter: ${reporterName} <${reporter?.email ?? 'unknown'}> — role ${reporter?.role ?? 'unknown'}, campaign ${reporter?.campaign_id ?? 'none'}`,
    `Submitted: ${new Date(report.created_at).toISOString()}`,
    `Page: ${report.page_url ?? 'not captured'}`,
    `Browser: ${report.user_agent ?? 'not captured'}`,
    `Viewport: ${report.viewport ?? 'not captured'}`,
    `Screenshot: ${screenshotNote}`,
    '',
    'Description:',
    report.description,
  ].join('\n');

  await mailService.sendMail({
    to: env.opsAlertEmail ?? env.postmarkFromEmail,
    ...operationsReport({ subject: `pplCRM bug report BR-${report.id} (tenant ${payload.tenant_id})`, body }),
    attachments,
  });
}

function formatFailureSection(title: string, groups: FailureGroup[]): string {
  const lines = groups.map(
    (g) => `  - ${g.key}: ${g.count} failed. Last error: ${g.sample_error || '(none recorded)'}`,
  );
  return `${title}:\n${lines.join('\n')}`;
}

function summarize(
  failedJobs: FailureGroup[],
  failedWebhooks: FailureGroup[],
  backlogged: boolean,
  pausedCount: number,
  missedEvents: string | undefined,
): string {
  const parts: string[] = [];
  const jobCount = failedJobs.reduce((sum, g) => sum + g.count, 0);
  const webhookCount = failedWebhooks.reduce((sum, g) => sum + g.count, 0);
  if (jobCount > 0) parts.push(`${jobCount} failed job${jobCount === 1 ? '' : 's'}`);
  if (webhookCount > 0) parts.push(`${webhookCount} failed webhook${webhookCount === 1 ? '' : 's'}`);
  if (backlogged) parts.push('queue backlog');
  if (pausedCount > 0) parts.push(`${pausedCount} tenant${pausedCount === 1 ? '' : 's'} paused`);
  if (missedEvents) parts.push(missedEvents);
  return parts.join(', ');
}
