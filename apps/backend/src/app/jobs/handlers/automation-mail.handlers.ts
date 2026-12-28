import type { Kysely } from 'kysely';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { PreconditionFailedError } from '../../errors/app-errors';
import { AUTOMATION_EMAIL_FAILED_MESSAGE, refusalText } from '../../lib/failure-text';
import { logger } from '../../logger';
import type { SendNewsletterOptions } from '../../lib/mail/newsletter-mail.service';
import { NewsletterEmailService, NewsletterSendError } from '../../lib/mail/newsletter-mail.service';
import { hasPaymentHold, logAutomationSend } from '../../modules/newsletters/send-guards';
import { resolveAutomationSendConsent } from '../../modules/workflows/automation-consent';
import { buildAutomationFooter } from '../../lib/mail/automation-render';
import { loadAutomationSender } from '../../modules/newsletters/automation-sender';

const mailService = new NewsletterEmailService();

/** Longest run error text kept — the automations screens show it inline. */
const MAX_RUN_ERROR_LENGTH = 500;

/**
 * Stored as the run's error from just before the email is handed to the mail provider until the
 * outcome is known. If nothing replaces it (the process stopped, the answer never arrived), it is the
 * record of what is known, and it tells a retry not to send: one missing email is better than the same
 * email twice, as for newsletters.
 */
const DELIVERY_NOT_CONFIRMED =
  'The mail provider did not confirm this email. It may have been sent, so it was not sent again.';

/**
 * Settle the `workflow_runs` row this delivery job belongs to.
 *
 * The drip worker writes the row as 'pending' when it queues the job, because at that moment
 * nothing has been sent. This is the only place that knows what actually happened, so it is the
 * only place that writes the terminal state: 'success' once the mail provider accepted the
 * message, 'skipped' when the send is deliberately dropped, 'failed' when it did not go out.
 * A retry that finally succeeds overwrites an earlier 'failed', which is why this is a plain
 * update rather than one guarded to the pending state.
 */
async function settleRun(
  db: Kysely<Models>,
  tenantId: string,
  workflowRunId: string,
  status: 'success' | 'skipped' | 'failed',
  error: string | null,
): Promise<void> {
  await db
    .updateTable('workflow_runs')
    .set({ status, error: error === null ? null : error.substring(0, MAX_RUN_ERROR_LENGTH) })
    .where('tenant_id', '=', tenantId)
    .where('id', '=', workflowRunId)
    .execute();
}

export interface SendAutomationEmailPayload {
  tenantId: string;
  workflowRunId: string;
  to: string;
  subject: string;
  html: string;
  text: string;
  unsubscribeUrl: string;
  /** The workflow's message class, carried in the payload so the delivery-time consent re-check
   * applies the same branch without joining back to workflows. Legacy jobs (field absent) were
   * enqueued before the two-class split, when every automation email followed today's
   * relationship rules — so absent is read as 'relationship' to keep in-flight mail behaving
   * as it did when it was queued. */
  messageClass?: 'relationship' | 'marketing';
  /** Set on jobs enqueued since quota moved to delivery-time metering — this handler logs the
   * send after SendGrid accepts it. Legacy jobs (flag absent) were metered at enqueue time. */
  meterOnSend?: boolean;
}

/**
 * Delivers one automation send_email step through SendGrid — the same path (tenant identity,
 * subuser, tracking) as newsletters, because automation emails are the tenant's mail to their
 * supporters; Postmark is reserved for pplCRM-to-user mail. The workflow_run_id custom arg lets
 * the event webhook stamp opens/clicks back onto the run, which is what step conditions
 * ("only send if the previous email wasn't opened") and exit goals read.
 *
 * Consent, caps, and the verified-domain gate were all enforced by the drip worker before this
 * job was enqueued; this handler only resolves identity and hands the message to SendGrid.
 *
 * Whatever happens, the run row ends up saying it honestly: the delivery below settles it to
 * 'success' or 'skipped', and anything thrown is recorded as 'failed' before being re-thrown so
 * the worker can still retry. A retry that succeeds overwrites the 'failed'; a job that runs out
 * of attempts leaves it there, which is what the automations screens should show.
 *
 * An email is retried only while it is known not to have been sent. See DELIVERY_NOT_CONFIRMED.
 */
export async function handleSendAutomationEmail(
  db: Kysely<Models>,
  payload: SendAutomationEmailPayload,
): Promise<void> {
  try {
    await deliverAutomationEmail(db, payload);
  } catch (err) {
    // The worker logs the error. The run keeps only what the automation page may show.
    const text = refusalText(err, AUTOMATION_EMAIL_FAILED_MESSAGE);
    await settleRun(db, payload.tenantId, payload.workflowRunId, 'failed', text);
    throw err;
  }
}

async function deliverAutomationEmail(db: Kysely<Models>, payload: SendAutomationEmailPayload): Promise<void> {
  const { tenantId } = payload;

  const sender = await loadAutomationSender(db, tenantId);
  // The drip worker's verified-domain gate ran before enqueueing, so a permitted send always
  // has this set; fail loudly rather than send from the platform domain if it was bypassed.
  const { fromEmail } = sender;
  if (!fromEmail) {
    throw new PreconditionFailedError(
      'No From address is set, so this email was not sent. Choose one under Workspace → Communications.',
    );
  }

  // Delivery-time re-checks. The drip worker enforced consent/caps/pause when it ENQUEUED this job,
  // but that can be hours before delivery (retry backoff, queue depth). Re-check here so a tenant
  // paused/suspended by a tripwire or payment hold in the meantime doesn't keep sending, and a
  // recipient who unsubscribed/bounced/was marked DNC after enqueue isn't emailed anyway. Drop the
  // send (return, don't throw) rather than retry — the block is intentional, not a transient failure.
  if (sender.tenant.suspended_at || sender.tenant.sending_paused_at || hasPaymentHold(sender.tenant)) {
    logger.warn(
      { tenantId, workflowRunId: payload.workflowRunId },
      'Tenant sending blocked at delivery time — dropping queued automation email',
    );
    await settleRun(
      db,
      tenantId,
      payload.workflowRunId,
      'skipped',
      'Sending was blocked for this workspace when the email came up for delivery, so it was not sent.',
    );
    return;
  }
  const run = await db
    .selectFrom('workflow_runs')
    .select(['person_id', 'status', 'error'])
    .where('tenant_id', '=', tenantId)
    .where('id', '=', payload.workflowRunId)
    .executeTakeFirst();
  // The consent re-check needs the run's person. If the run row is gone (its workflow was
  // deleted and the runs cascaded) or the person was deleted (workflow_runs.person_id has no
  // foreign key), there is no record left to check consent against — so the email is dropped,
  // never sent unchecked.
  if (!run) {
    logger.info(
      { tenantId, workflowRunId: payload.workflowRunId },
      'Automation run no longer exists at delivery time — dropping queued automation email',
    );
    return;
  }
  // An earlier attempt sent it, or may have: the job ran again because its result was not recorded.
  if (run.status === 'success' || (run.status === 'failed' && run.error === DELIVERY_NOT_CONFIRMED)) {
    logger.warn(
      { tenantId, workflowRunId: payload.workflowRunId, status: run.status },
      'Automation email was already handed to the mail provider — not sending it again',
    );
    return;
  }
  const person =
    run.person_id == null
      ? undefined
      : await db
          .selectFrom('persons')
          .select('id')
          .where('tenant_id', '=', tenantId)
          .where('id', '=', String(run.person_id))
          .executeTakeFirst();
  if (!person) {
    logger.info(
      { tenantId, workflowRunId: payload.workflowRunId },
      'Automation recipient no longer exists at delivery time — dropping queued automation email',
    );
    await settleRun(
      db,
      tenantId,
      payload.workflowRunId,
      'skipped',
      'The contact was deleted before this email came up for delivery, so it was not sent.',
    );
    return;
  }
  const consent = await resolveAutomationSendConsent(
    db,
    tenantId,
    { id: String(person.id), email: payload.to },
    payload.messageClass ?? 'relationship',
    // The goodbye carve-out has to be recognisable here too. This re-check runs hours after the
    // step queued the email, by which time the person has unsubscribed from everything — which
    // is exactly the state the carve-out exists for. The run id lets the consent module find the
    // enrollment behind this email and exclude this very run from its once-per-person test.
    { workflowRunId: payload.workflowRunId },
  );
  if (!consent.ok) {
    logger.info(
      { tenantId, workflowRunId: payload.workflowRunId, reason: consent.reason },
      'Recipient no longer consents at delivery time — dropping queued automation email',
    );
    await settleRun(db, tenantId, payload.workflowRunId, 'skipped', consent.reason);
    return;
  }

  const footer = buildAutomationFooter(payload.unsubscribeUrl, sender.address, sender.disclaimer);

  await settleRun(db, tenantId, payload.workflowRunId, 'failed', DELIVERY_NOT_CONFIRMED);

  const message: SendNewsletterOptions = {
    fromName: sender.fromName,
    fromEmail,
    replyTo: sender.replyTo,
    recipients: [{ email: payload.to, listUnsubscribeUrl: payload.unsubscribeUrl }],
    subject: payload.subject,
    html: payload.html + footer.html,
    text: payload.text + footer.text,
    sendgridApiKey: sender.sendgridApiKey,
    subuserUsername: sender.subuserUsername,
    tenantId,
    customArgs: { workflow_run_id: payload.workflowRunId },
  };
  let delivered: number;
  try {
    delivered = await mailService.sendNewsletter(message);
  } catch (err) {
    // Known not to have been sent: the caller records the failure and the job tries again.
    if (!(err instanceof NewsletterSendError) || !err.deliveryUnknown) throw err;
    logger.error(
      { err, tenantId, workflowRunId: payload.workflowRunId },
      'Automation email may or may not have been sent — not sending it again',
    );
    return;
  }

  // Nothing accepted means the address was empty or a duplicate inside this single-recipient
  // request — retrying cannot change that, so record it and stop rather than throw.
  if (delivered === 0) {
    await settleRun(
      db,
      tenantId,
      payload.workflowRunId,
      'failed',
      'The mail provider accepted no recipient for this email, so it was not sent.',
    );
    return;
  }

  // The email is out. A failed write from here on must not fail the job, because the caller would
  // record the run as failed and the retry would send the email again.
  try {
    await settleRun(db, tenantId, payload.workflowRunId, 'success', null);
    // Meter the send only after SendGrid accepted it — a job that fails (and exhausts its
    // retries) must not consume the tenant's allowance. Legacy jobs without `meterOnSend` were
    // already metered at enqueue time; logging them again would double-count.
    if (payload.meterOnSend) await logAutomationSend(db, tenantId);
  } catch (err) {
    logger.error(
      { err, tenantId, workflowRunId: payload.workflowRunId },
      'Automation email was sent but its result could not be recorded',
    );
  }
}
