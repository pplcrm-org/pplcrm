import * as Sentry from '@sentry/node';
import type { Kysely } from 'kysely';
import { env } from '../../../env';
import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { logger } from '../../logger';
import { html, joinHtml, trustedHtml, type TrustedHtml } from '../../lib/html-escape';
import { formatZonedDate, formatZonedDateTimeRange, loadTenantTimeZone, localDateIn } from '../../lib/local-time';
import { NotificationsRepo } from '../../modules/notifications/repositories/notifications.repo';
import { notificationEnabled } from '../../lib/profile-preferences';
import { TransactionalEmailService, type SendMailOptions } from '../../lib/mail/transactional-mail.service';
import { MAX_MAIL_WAIT_MS, sendMailOrDrop, sendMailOrPostpone } from '../../lib/mail/send-or-drop';
import { TransactionalSendBlockedError } from '../../lib/mail/transactional-send-guard';
import { processMentions } from '../../lib/mail/mentions-util';
import { SmsService } from '../../lib/sms/sms.service';
import { CRON_JOBS } from '../../lib/jobs/cron-registry';
import { findJobCreatedAt } from '../../lib/jobs/job-created-at';
import type { JobPayloadOf } from '../../lib/jobs/job-payloads';
import { reminderSkipReason } from '../../lib/jobs/reminder-jobs';
import { scheduleNextRun } from '../../lib/jobs/reschedule';
import { findStaffAlertRecipient } from '../../lib/tenant-members';

const mailService = new TransactionalEmailService();
const smsService = new SmsService();

// Chunk size for the keyset-paginated due-tasks scan below — bounds each page instead of
// joining every tenant's overdue tasks into memory in one unbounded query.
const CHECK_DUE_TASKS_PAGE_SIZE = 500;

/** Retry budget for one queued email, matching TransactionalEmailService.enqueueMail. */
const MAIL_JOB_MAX_ATTEMPTS = 5;
/** How long a message that waits out the hourly cap or a sending pause stays queued between tries. */
const BLOCKED_MAIL_RETRY_MS = 20 * 60 * 1000;
/** The most restricted audience, so a message that forgot to classify itself is gated, not relayed. */
const DEFAULT_MAIL_AUDIENCE = 'contact';

/**
 * A task's due date is a calendar date, not a moment. The date picker saves "2027-01-15", which is
 * stored as midnight UTC on that date, so the date is read back in UTC: that is the day the person
 * picked. Reading it in the workspace's zone would print the day
 * before for every workspace west of UTC.
 */
const TASK_DUE_DATE_ZONE = 'UTC';

/**
 * When an event runs, as printed in an email: the start and end on the workspace's own wall clock
 * with the zone named, for example "Tue, Mar 9, 2027, 7:00 PM to 9:00 PM EST".
 *
 * The server's clock is UTC and an email has no browser to convert a time, so a time printed
 * without a zone was read by the recipient as their own local time: 4 or 5 hours wrong in
 * Toronto, and on the wrong day for an evening event. The zone is the workspace's
 * `organization.timezone` setting, because an event has no zone of its own.
 */
async function eventTimeText(
  db: Kysely<Models>,
  tenantId: string,
  event: { start_time: Date; end_time: Date },
): Promise<string> {
  const zone = await loadTenantTimeZone(db, tenantId);
  return formatZonedDateTimeRange(new Date(event.start_time), new Date(event.end_time), zone);
}

/**
 * Send one message, dropping it if the anti-abuse gate refuses it.
 *
 * Thin binding of the shared lib/mail/send-or-drop.ts helper to this file's mail service, so the
 * call sites below don't each have to pass the service in. See that module for which mail is dropped
 * and which is sent later.
 */
function sendOrDrop(message: SendMailOptions, context: string): Promise<boolean> {
  return sendMailOrDrop(mailService, message, context);
}

/** Send one message, or postpone its job until the hourly limit ends, but not past `until`. */
function sendOrPostpone(message: SendMailOptions, context: string, until: Date): Promise<boolean> {
  return sendMailOrPostpone(mailService, message, context, until);
}

/**
 * When the confirmation of a sign-up becomes useless: at the start of the event, or at its end for
 * someone who signed up after the start.
 */
function confirmationDeadline(event: { start_time: Date; end_time: Date }, signedUpAt: Date): Date {
  const start = new Date(event.start_time);
  return signedUpAt < start ? start : new Date(event.end_time);
}

/** The end of the wait for the hourly limit: a day after `since`, or `deadline` when that is sooner. */
function lastRetryAt(since: Date, deadline?: Date): Date {
  const dayLater = since.getTime() + MAX_MAIL_WAIT_MS;
  return new Date(deadline ? Math.min(dayLater, deadline.getTime()) : dayLater);
}

/** One message for {@link fanOutMessages}. */
interface QueuedMessage extends SendMailOptions {
  /** Not sent after this time, whatever delayed it. */
  sendBefore?: Date;
}

/**
 * Hand a set of messages to the outbox as one job each, inside a single transaction.
 *
 * The form-submission handlers below produce two messages with different audiences: a
 * confirmation to the member of the public who submitted the form, and an alert to the
 * workspace's own staff. Sending them inline one after the other made them share a fate — a
 * staff-side failure (a mail provider 5xx, a timeout, the 500/hour staff cap) failed the whole
 * job, which then retried and re-sent the confirmation to the member of the public, up to three
 * times, each one consuming another slot in the workspace's 200/hour contact budget.
 *
 * One job per message gives each message its own retry budget and its own durable record of
 * having been delivered, so neither can duplicate the other. Enqueuing them in one transaction
 * keeps this handler all-or-nothing: a partial enqueue never commits, so a retry cannot queue a
 * message twice. (Residual: a crash in the instant between that commit and the worker marking
 * this job done re-runs it. That is the outbox's ordinary at-least-once caveat, and it no longer
 * depends on whether the other message succeeded.)
 */
async function fanOutMessages(db: Kysely<Models>, messages: QueuedMessage[], context: string): Promise<void> {
  if (messages.length === 0) return;

  // One INSERT statement, so the set of messages is queued all-or-nothing without opening a
  // transaction. (A transaction would be wrong here anyway: this handler is sometimes given a
  // transaction handle, and Kysely's db.transaction() on one issues a plain BEGIN on the same
  // connection, whose COMMIT would commit the outer transaction.)
  await db
    .insertInto('background_jobs')
    .values(
      messages.map((message) => ({
        tenant_id: message.tenant_id ?? null,
        queue: 'default',
        status: 'pending',
        payload: JSON.stringify({
          type: 'send-transactional-email',
          to: message.to,
          subject: message.subject,
          text: message.text,
          html: String(message.html),
          tenant_id: message.tenant_id ?? null,
          audience: message.audience ?? DEFAULT_MAIL_AUDIENCE,
          notificationSettingsLink: message.notificationSettingsLink ?? null,
          retry_capped_until: message.retryCappedUntil?.toISOString() ?? null,
          send_before: message.sendBefore?.toISOString() ?? null,
        }),
        run_at: new Date(),
        max_attempts: MAIL_JOB_MAX_ATTEMPTS,
      })),
    )
    .execute();

  logger.info({ context, queued: messages.length }, 'Queued submission notification emails');
}

export async function handleSendFormNotifications(
  payload: JobPayloadOf<'send-form-notifications'>,
  db: Kysely<Models>,
  jobId?: string,
): Promise<void> {
  // tenantId is required on this payload (server-generated), so scope unconditionally.
  const event = await db
    .selectFrom('volunteer_events')
    .select([
      'name',
      'start_time',
      'end_time',
      'location_address',
      'contact_email',
      'contact_phone',
      'send_signup_confirmation',
      'send_volunteer_alert',
    ])
    .where('id', '=', payload.eventId)
    .where('tenant_id', '=', payload.tenantId)
    .executeTakeFirst();

  if (!event) {
    logger.info(`Skipping volunteer signup notifications: event ${payload.eventId} not found.`);
    return;
  }

  const when = await eventTimeText(db, payload.tenantId, event);
  const signedUpAt = await findJobCreatedAt(db, jobId);
  const deadline = confirmationDeadline(event, signedUpAt);

  // Both messages are queued as independent jobs so neither can suppress or duplicate the
  // other — see fanOutMessages.
  const messages: QueuedMessage[] = [];

  // 1. Confirmation Email to the Constituent (if enabled)
  if (event.send_signup_confirmation !== false && deadline > new Date()) {
    const coordEmailLine = event.contact_email ? `Email: ${event.contact_email}` : '';
    const coordPhoneLine = event.contact_phone ? `Phone: ${event.contact_phone}` : '';
    const coordinatorDetails = [coordEmailLine, coordPhoneLine].filter(Boolean).join('\n');

    const coordEmailHtml = event.contact_email
      ? html`Email: <a href="mailto:${event.contact_email}">${event.contact_email}</a>`
      : '';
    const coordPhoneHtml = event.contact_phone ? html`Phone: ${event.contact_phone}` : '';
    const coordinatorDetailsHtml = [coordEmailHtml, coordPhoneHtml].filter(Boolean);

    messages.push({
      to: payload.email,
      subject: `You're signed up to volunteer: ${event.name}`,
      text: `Hi ${payload.firstName || 'there'},\n\nThank you for signing up to volunteer for "${event.name}"!\n\nDetails:\nDate & time: ${when}\nLocation: ${event.location_address || 'TBD'}\n\nEvent coordinator:\n${coordinatorDetails || 'N/A'}\n\nWe look forward to seeing you there!`,
      html: html`<h2>You're signed up to volunteer</h2>
        <p>Hi ${payload.firstName || 'there'},</p>
        <p>Thank you for signing up to volunteer for <strong>"${event.name}"</strong>!</p>
        <div class="panel">
          <p><strong>Date &amp; time:</strong> ${when}</p>
          <p><strong>Location:</strong> ${event.location_address || 'TBD'}</p>
          <p>
            <strong>Event coordinator:</strong><br />${
              coordinatorDetailsHtml.length ? joinHtml(coordinatorDetailsHtml, trustedHtml('<br>')) : 'N/A'
            }
          </p>
        </div>
        <p>We look forward to seeing you there!</p>`.toString(),
      tenant_id: payload.tenantId,
      audience: 'contact',
      retryCappedUntil: lastRetryAt(signedUpAt, deadline),
      sendBefore: deadline,
    });
  }

  // 2. Alert Email to the Event Coordinator / Tenant Admin (if enabled)
  if (event.send_volunteer_alert !== false) {
    let alertRecipient = event.contact_email || null;

    if (!alertRecipient) {
      alertRecipient = (await findStaffAlertRecipient(db, payload.tenantId))?.email ?? null;
    }

    if (alertRecipient) {
      messages.push({
        to: alertRecipient,
        subject: `New volunteer signup: ${event.name}`,
        text: `Hi,\n\nA new constituent has signed up to volunteer for "${event.name}".\n\nName: ${payload.firstName || ''} ${payload.lastName || ''}\nEmail: ${payload.email}\nPhone: ${payload.mobile || 'N/A'}\nNotes: ${payload.notes || 'None'}`,
        html: html`<h2>New volunteer signup</h2>
          <p>Hi,</p>
          <p>A new constituent has signed up to volunteer for <strong>"${event.name}"</strong>.</p>
          <div class="panel">
            <p><strong>Name:</strong> ${payload.firstName || ''} ${payload.lastName || ''}</p>
            <p><strong>Email:</strong> ${payload.email}</p>
            <p><strong>Phone:</strong> ${payload.mobile || 'N/A'}</p>
            <p><strong>Notes:</strong> ${payload.notes || 'None'}</p>
          </div>`,
        tenant_id: payload.tenantId,
        audience: 'staff',
      });
    }
  }

  await fanOutMessages(db, messages, 'volunteer signup');
}

export async function handleSendShiftReminder(
  payload: JobPayloadOf<'send-shift-reminder'>,
  db: Kysely<Models>,
): Promise<void> {
  let shiftQuery = db
    .selectFrom('volunteer_shifts')
    .select(['id', 'tenant_id', 'status', 'event_id', 'person_id'])
    .where('id', '=', payload.shiftId);
  if (payload.tenantId != null) {
    shiftQuery = shiftQuery.where('tenant_id', '=', payload.tenantId);
  }
  const shift = await shiftQuery.executeTakeFirst();

  if (!shift) {
    logger.info(`Skipping shift reminder: shift ${payload.shiftId} not found.`);
    return;
  }

  // Covers cancelled and no-show shifts as well.
  if (shift.status !== 'signed_up') {
    logger.info(`Skipping shift reminder: shift ${payload.shiftId} status is ${shift.status} instead of signed_up.`);
    return;
  }

  // Scoped by the shift's own tenant_id — stronger than trusting the payload.
  const event = await db
    .selectFrom('volunteer_events')
    .selectAll()
    .where('id', '=', shift.event_id)
    .where('tenant_id', '=', shift.tenant_id)
    .executeTakeFirst();

  if (!event) {
    logger.info(`Skipping shift reminder: event ${shift.event_id} not found.`);
    return;
  }

  if (event.send_reminder === false) {
    logger.info(`Skipping shift reminder: reminders disabled for event ${event.id}.`);
    return;
  }

  const startTime = new Date(event.start_time);
  const skipReason = await reminderSkipReason(db, {
    tenant_id: shift.tenant_id,
    type: 'send-shift-reminder',
    target_id: String(shift.id),
    start_time: startTime,
    queued_for: payload.startTime,
  });
  if (skipReason) {
    logger.info(`Skipping shift reminder for shift ${shift.id}: ${skipReason}.`);
    return;
  }

  // Scoped by the shift's own tenant_id — stronger than trusting the payload.
  const person = await db
    .selectFrom('persons')
    .selectAll()
    .where('id', '=', shift.person_id)
    .where('tenant_id', '=', shift.tenant_id)
    .executeTakeFirst();

  if (!person) {
    logger.info(`Skipping shift reminder: person ${shift.person_id} not found.`);
    return;
  }

  if (!person.email) {
    logger.info(`Skipping shift reminder: person ${shift.person_id} has no email address.`);
    return;
  }

  const when = await eventTimeText(db, shift.tenant_id, event);

  const mapsUrl = event.location_address
    ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(event.location_address)}`
    : null;

  const mapsLinkText = mapsUrl ? `\nDirections & Maps: View on Google Maps (${mapsUrl})` : '';

  const subject = `Volunteer shift reminder: ${event.name}`;
  const text = `Hi ${person.first_name || 'there'},\n\nThis is a reminder that you have an upcoming volunteer shift for "${event.name}".\n\nDetails:\nDate & time: ${when}\nLocation: ${event.location_address || 'TBD'}${mapsLinkText}\n\nThank you for volunteering, and we look forward to seeing you there!`;

  const body = html`<h2>Volunteer shift reminder</h2>
    <p>Hi ${person.first_name || 'there'},</p>
    <p>This is a reminder that you have an upcoming volunteer shift for <strong>"${event.name}"</strong>.</p>
    <div class="panel">
      <p><strong>Date &amp; time:</strong> ${when}</p>
      <p><strong>Location:</strong> ${event.location_address || 'TBD'}</p>
      ${mapsUrl ? html`<p><a href="${mapsUrl}" target="_blank">Open in Google Maps</a></p>` : ''}
    </div>
    <p>Thank you for volunteering, and we look forward to seeing you there!</p>`;

  const sent = await sendOrPostpone(
    {
      to: person.email,
      subject,
      text,
      html: body,
      tenant_id: shift.tenant_id,
      audience: 'contact',
    },
    'volunteer shift reminder',
    startTime,
  );

  if (sent) {
    logger.info(`Successfully sent shift reminder email to ${person.email} for shift ${shift.id}`);
  }
}

/**
 * The confirmation a form sends to the person who submitted it: the subject and body saved in the form
 * editor, each replaced by the standard text when it is empty. `[First name]` becomes the person's name.
 */
function formConfirmation(
  form: { name: string; confirm_subject: string | null; confirm_body: string | null },
  firstName: string,
): Pick<SendMailOptions, 'subject' | 'text' | 'html'> {
  // A function as the replacement, because `$` in a plain replacement string has a special meaning.
  const personalize = (saved: string | null): string =>
    (saved ?? '')
      .trim()
      .replace(/\r\n?/g, '\n')
      .replace(/\[first name\]/gi, () => firstName);
  const subject = personalize(form.confirm_subject) || `Thank you for your submission to ${form.name}`;
  const text = personalize(form.confirm_body);
  if (text) {
    const paragraphs = text
      .split(/\n{2,}/)
      .map((paragraph) => html`<p>${joinHtml(paragraph.split('\n'), trustedHtml('<br />'))}</p>`);
    return { subject, text, html: joinHtml(paragraphs, trustedHtml('')) };
  }
  return {
    subject,
    text: `Hi ${firstName},\n\nThank you for submitting our form "${form.name}". We have received your request and our team will follow up with you soon.`,
    html: html`<h2>Thank you for your submission</h2>
      <p>Hi ${firstName},</p>
      <p>
        Thank you for submitting our form <strong>"${form.name}"</strong>. We have received your request and our team
        will follow up with you soon.
      </p>`,
  };
}

export async function handleSendWebformNotifications(
  payload: JobPayloadOf<'send-webform-notifications'>,
  db: Kysely<Models>,
): Promise<void> {
  if (payload.awaitsPayment) {
    logger.info(`Skipping web form notifications: no payment followed a submission of form ${payload.formId}.`);
    return;
  }
  let formQuery = db
    .selectFrom('web_forms')
    .select(['name', 'send_confirmation', 'confirm_subject', 'confirm_body', 'send_alert', 'tenant_id'])
    .where('id', '=', payload.formId);
  if (payload.tenantId != null) {
    formQuery = formQuery.where('tenant_id', '=', payload.tenantId);
  }
  const form = await formQuery.executeTakeFirst();

  if (!form) {
    logger.info(`Skipping web form notifications: form ${payload.formId} not found.`);
    return;
  }

  // Both messages are queued as independent jobs so neither can suppress or duplicate the
  // other — see fanOutMessages.
  const messages: QueuedMessage[] = [];

  // 1. Confirmation Email to the Constituent (if enabled)
  if (form.send_confirmation !== false && payload.thankSubmitter !== false) {
    messages.push({
      to: payload.email,
      // Line breaks in the name become spaces, so a public answer cannot add a line to the subject.
      ...formConfirmation(form, (payload.firstName ?? '').replace(/\s+/g, ' ').trim() || 'there'),
      tenant_id: form.tenant_id,
      audience: 'contact',
      retryCappedUntil: lastRetryAt(new Date()),
    });
  }

  // 2. Alert Email to the Tenant Admin (if enabled)
  if (form.send_alert !== false) {
    const admin = await findStaffAlertRecipient(db, form.tenant_id);

    if (admin) {
      messages.push({
        to: admin.email,
        subject: `New submission on ${form.name}`,
        text: `Hi ${admin.first_name || 'there'},\n\nYou have received a new submission on form "${form.name}" from ${payload.firstName || ''} ${payload.lastName || ''} (${payload.email}).\n\nNotes:\n${payload.notes || 'None'}`,
        html: html`<h2>New form submission</h2>
          <p>Hi ${admin.first_name || 'there'},</p>
          <p>
            You have received a new submission on form <strong>"${form.name}"</strong> from
            <strong>${payload.firstName || ''} ${payload.lastName || ''}</strong> (${payload.email}).
          </p>
          <div class="panel">
            <p><strong>Notes:</strong><br />${payload.notes || 'None'}</p>
          </div>`,
        tenant_id: form.tenant_id,
        audience: 'staff',
      });
    }
  }

  await fanOutMessages(db, messages, 'web form submission');
}

export async function handleSendEventRegistrationConfirmation(
  payload: JobPayloadOf<'send-event-registration-confirmation'>,
  db: Kysely<Models>,
  jobId?: string,
): Promise<void> {
  let registrationQuery = db
    .selectFrom('event_registrations')
    .select(['id', 'tenant_id', 'status', 'event_id', 'person_id', 'ticket_type_id'])
    .where('id', '=', payload.registrationId);
  if (payload.tenantId != null) {
    registrationQuery = registrationQuery.where('tenant_id', '=', payload.tenantId);
  }
  const registration = await registrationQuery.executeTakeFirst();

  if (!registration || registration.status === 'cancelled') {
    logger.info(`Skipping event confirmation: registration ${payload.registrationId} not found or cancelled.`);
    return;
  }

  // Scoped by the registration's own tenant_id — stronger than trusting the payload.
  const event = await db
    .selectFrom('events')
    .select([
      'name',
      'start_time',
      'end_time',
      'location_address',
      'contact_email',
      'contact_phone',
      'send_registration_confirmation',
    ])
    .where('id', '=', registration.event_id)
    .where('tenant_id', '=', registration.tenant_id)
    .executeTakeFirst();

  if (!event || event.send_registration_confirmation === false) {
    logger.info(`Skipping event confirmation: event ${registration.event_id} not found or confirmations disabled.`);
    return;
  }

  const registeredAt = await findJobCreatedAt(db, jobId);
  const deadline = confirmationDeadline(event, registeredAt);
  if (deadline <= new Date()) {
    logger.info(`Skipping event confirmation: event ${registration.event_id} has started.`);
    return;
  }

  // Scoped by the registration's own tenant_id — stronger than trusting the payload.
  const person = await db
    .selectFrom('persons')
    .select(['first_name', 'email'])
    .where('id', '=', registration.person_id)
    .where('tenant_id', '=', registration.tenant_id)
    .executeTakeFirst();

  if (!person || !person.email) {
    logger.info(`Skipping event confirmation: person ${registration.person_id} has no email.`);
    return;
  }

  const when = await eventTimeText(db, registration.tenant_id, event);
  const coordLine = [
    event.contact_email ? `Email: ${event.contact_email}` : '',
    event.contact_phone ? `Phone: ${event.contact_phone}` : '',
  ]
    .filter(Boolean)
    .join('\n');
  const coordHtml = joinHtml(
    [
      event.contact_email ? html`Email: <a href="mailto:${event.contact_email}">${event.contact_email}</a>` : '',
      event.contact_phone ? html`Phone: ${event.contact_phone}` : '',
    ],
    trustedHtml('<br>'),
  );

  const sent = await sendOrPostpone(
    {
      to: person.email,
      subject: `Registration confirmed: ${event.name}`,
      text: `Hi ${person.first_name || 'there'},\n\nYou're registered for "${event.name}"!\n\nDate & time: ${when}\nLocation: ${event.location_address || 'TBD'}${coordLine ? `\n\nContact:\n${coordLine}` : ''}\n\nWe look forward to seeing you there!`,
      html: html`<h2>Registration confirmed</h2>
        <p>Hi ${person.first_name || 'there'},</p>
        <p>You're registered for <strong>"${event.name}"</strong>!</p>
        <div class="panel">
          <p><strong>Date &amp; time:</strong> ${when}</p>
          <p><strong>Location:</strong> ${event.location_address || 'TBD'}</p>
          ${String(coordHtml) ? html`<p><strong>Contact:</strong><br />${coordHtml}</p>` : ''}
        </div>
        <p>We look forward to seeing you there!</p>`,
      tenant_id: registration.tenant_id,
      audience: 'contact',
    },
    'event registration confirmation',
    lastRetryAt(registeredAt, deadline),
  );

  if (sent) {
    logger.info(`Sent registration confirmation to ${person.email} for event ${registration.event_id}`);
  }
}

export async function handleSendEventReminder(
  payload: JobPayloadOf<'send-event-reminder'>,
  db: Kysely<Models>,
): Promise<void> {
  let registrationQuery = db
    .selectFrom('event_registrations')
    .select(['id', 'tenant_id', 'status', 'event_id', 'person_id'])
    .where('id', '=', payload.registrationId);
  if (payload.tenantId != null) {
    registrationQuery = registrationQuery.where('tenant_id', '=', payload.tenantId);
  }
  const registration = await registrationQuery.executeTakeFirst();

  if (!registration || registration.status !== 'registered') {
    logger.info(
      `Skipping event reminder: registration ${payload.registrationId} not found or not in registered status.`,
    );
    return;
  }

  // Scoped by the registration's own tenant_id — stronger than trusting the payload.
  const event = await db
    .selectFrom('events')
    .selectAll()
    .where('id', '=', registration.event_id)
    .where('tenant_id', '=', registration.tenant_id)
    .executeTakeFirst();

  if (!event || event.send_reminder === false) {
    logger.info(`Skipping event reminder: event ${registration.event_id} not found or reminders disabled.`);
    return;
  }

  const startTime = new Date(event.start_time);
  const skipReason = await reminderSkipReason(db, {
    tenant_id: registration.tenant_id,
    type: 'send-event-reminder',
    target_id: String(registration.id),
    start_time: startTime,
    queued_for: payload.startTime,
  });
  if (skipReason) {
    logger.info(`Skipping event reminder for registration ${registration.id}: ${skipReason}.`);
    return;
  }

  // Scoped by the registration's own tenant_id — stronger than trusting the payload.
  const person = await db
    .selectFrom('persons')
    .select(['first_name', 'email'])
    .where('id', '=', registration.person_id)
    .where('tenant_id', '=', registration.tenant_id)
    .executeTakeFirst();

  if (!person || !person.email) {
    logger.info(`Skipping event reminder: person ${registration.person_id} has no email.`);
    return;
  }

  const when = await eventTimeText(db, registration.tenant_id, event);
  const mapsUrl = event.location_address
    ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(event.location_address)}`
    : null;

  const sent = await sendOrPostpone(
    {
      to: person.email,
      subject: `Reminder: ${event.name}`,
      text: `Hi ${person.first_name || 'there'},\n\nThis is a reminder that you're registered for "${event.name}".\n\nDate & time: ${when}\nLocation: ${event.location_address || 'TBD'}${mapsUrl ? `\nDirections: ${mapsUrl}` : ''}\n\nWe look forward to seeing you there!`,
      html: html`<h2>Event reminder</h2>
        <p>Hi ${person.first_name || 'there'},</p>
        <p>This is a reminder that you're registered for <strong>"${event.name}"</strong>.</p>
        <div class="panel">
          <p><strong>Date &amp; time:</strong> ${when}</p>
          <p><strong>Location:</strong> ${event.location_address || 'TBD'}</p>
          ${mapsUrl ? html`<p><a href="${mapsUrl}" target="_blank">Open in Google Maps</a></p>` : ''}
        </div>
        <p>We look forward to seeing you there!</p>`,
      tenant_id: registration.tenant_id,
      audience: 'contact',
    },
    'event reminder',
    startTime,
  );

  if (sent) {
    logger.info(`Sent event reminder to ${person.email} for event ${registration.event_id}`);
  }
}

export async function handleSendTransactionalEmail(
  payload: JobPayloadOf<'send-transactional-email'>,
  db: Kysely<Models>,
): Promise<void> {
  if (payload.send_before && new Date(payload.send_before) <= new Date()) {
    logger.info({ tenantId: payload.tenant_id }, 'Queued email not sent: it is too late for it');
    return;
  }
  const message: SendMailOptions = {
    to: payload.to,
    subject: payload.subject ?? '',
    text: payload.text ?? '',
    html: payload.html ?? '',
    tenant_id: payload.tenant_id ?? null,
    audience: payload.audience ?? undefined,
    notificationSettingsLink: payload.notificationSettingsLink ?? undefined,
  };
  if (payload.retry_capped_until) {
    await sendOrPostpone(message, 'queued transactional email', new Date(payload.retry_capped_until));
    return;
  }
  const runAt = new Date(Date.now() + BLOCKED_MAIL_RETRY_MS);
  if (!payload.retry_blocked_until || runAt > new Date(payload.retry_blocked_until)) {
    // This is the per-message job the form-submission handlers fan out into, and the one every
    // enqueueMail() caller lands on. Dropping a gate-blocked message here is what stops a
    // suspended, paused or capped workspace from burning five attempts and dead-lettering.
    await sendOrDrop(message, 'queued transactional email');
    return;
  }

  try {
    await mailService.sendMail(message);
  } catch (err) {
    if (!(err instanceof TransactionalSendBlockedError)) throw err;
    if (err.reason !== 'rate_capped' && err.reason !== 'sending_paused') {
      logger.warn({ tenantId: payload.tenant_id, reason: err.reason }, 'Queued email withheld — dropped');
      return;
    }
    // A new job, not a failed attempt: waiting must not use up the retries for real failures.
    await db
      .insertInto('background_jobs')
      .values({
        tenant_id: payload.tenant_id ?? null,
        queue: 'default',
        status: 'pending',
        payload: JSON.stringify(payload),
        run_at: runAt,
        max_attempts: MAIL_JOB_MAX_ATTEMPTS,
      })
      .execute();
    logger.info({ tenantId: payload.tenant_id, reason: err.reason }, 'Queued email withheld — will be tried again');
  }
}

export async function handleSendSms(payload: JobPayloadOf<'send-sms'>): Promise<void> {
  await smsService.sendSms({ to: payload.to, body: payload.body });
}

export async function handleSendSubscriptionConfirmation(
  payload: JobPayloadOf<'send-subscription-confirmation'>,
  db: Kysely<Models>,
  jobId?: string,
): Promise<void> {
  await sendOrPostpone(
    {
      to: payload.email,
      subject: 'Please confirm your subscription',
      text: `Hi ${payload.firstName || 'there'},\n\nPlease confirm your subscription by visiting the link below:\n\n${payload.confirmUrl}\n\nIf you did not request this, you can safely ignore this email.`,
      html: html`<h2>Confirm your subscription</h2>
        <p>Hi ${payload.firstName || 'there'},</p>
        <p>Please confirm your subscription by clicking the button below:</p>
        <div class="btn-container">
          <a href="${payload.confirmUrl}" class="btn">Confirm subscription</a>
        </div>
        <p class="warning">If you did not request this, you can safely ignore this email.</p>`,
      tenant_id: payload.tenantId ?? null,
      audience: 'contact',
    },
    'subscription confirmation',
    lastRetryAt(await findJobCreatedAt(db, jobId)),
  );
}

export async function handleCheckDueTasks(db: Kysely<Models>): Promise<void> {
  await checkDueTasks(db);

  await scheduleNextRun(db, 'check_due_tasks', CRON_JOBS.check_due_tasks);
}

/** No clock is further ahead of UTC: a day that has begun anywhere has begun in UTC within this time. */
const FURTHEST_AHEAD_OF_UTC_MS = 14 * 60 * 60 * 1000;

/**
 * Whether a task's due day has come at `now` in `zone`. The two are compared as calendar days: compared
 * as moments, a task was listed on the evening before its due day in the Americas.
 */
function dueDayHasCome(dueAt: Date, now: Date, zone: string): boolean {
  const today = localDateIn(now, zone);
  return dueAt.getTime() < Date.UTC(today.year, today.month - 1, today.day + 1);
}

/** Open tasks that are due in at least one time zone; `dueDayHasCome` decides for the task's workspace. */
function dueTasksBaseQuery(db: Kysely<Models>, now: Date) {
  return (
    db
      .selectFrom('tasks')
      .innerJoin('authusers', 'authusers.id', 'tasks.assigned_to')
      .leftJoin('profiles', 'profiles.auth_id', 'authusers.id')
      .select([
        'tasks.id as task_id',
        'tasks.tenant_id as tenant_id',
        'tasks.name as task_name',
        'tasks.due_at',
        'tasks.details',
        'authusers.id as user_id',
        'authusers.email as user_email',
        'authusers.first_name',
        'profiles.preferences as profile_preferences',
      ])
      .where('tasks.status', 'not in', ['done', 'archived'])
      .where('tasks.due_at', '<=', new Date(now.getTime() + FURTHEST_AHEAD_OF_UTC_MS))
      // A deactivated or deleted user has no access to the workspace any more, so they get no
      // digest of its tasks — the email would hand task names to someone who was locked out.
      .where('authusers.deleted_at', 'is', null)
      .where('authusers.deactivated_at', 'is', null)
  );
}

type DueTaskRow = Awaited<ReturnType<ReturnType<typeof dueTasksBaseQuery>['execute']>>[number];
type DueTasksCursor = { dueAt: Date; taskId: string };

export async function checkDueTasks(db: Kysely<Models>): Promise<void> {
  const now = new Date();
  // No catch around the scan: if it fails, the job must fail, so the worker retries it and, once
  // the attempts are used up, marks it failed for the ops watchdog to report. Nothing has been
  // sent before the scan finishes, so a retry cannot send anything twice.
  const userTasksMap = new Map<string, DueTaskRow[]>();
  const zones = new Map<string, string>();
  let cursor: DueTasksCursor | null = null;

  // Keyset-paginated (due_at, id) instead of one unbounded cross-tenant query: this join
  // spans every tenant's overdue tasks, and OFFSET-style pagination would re-scan skipped
  // rows on every page. (due_at, id) breaks ties safely since due_at alone isn't unique.
  for (;;) {
    let pageQuery = dueTasksBaseQuery(db, now)
      .orderBy('tasks.due_at', 'asc')
      .orderBy('tasks.id', 'asc')
      .limit(CHECK_DUE_TASKS_PAGE_SIZE);

    if (cursor) {
      const { dueAt, taskId } = cursor;
      pageQuery = pageQuery.where((eb) =>
        eb.or([eb('tasks.due_at', '>', dueAt), eb.and([eb('tasks.due_at', '=', dueAt), eb('tasks.id', '>', taskId)])]),
      );
    }

    const page: DueTaskRow[] = await pageQuery.execute();
    if (page.length === 0) break;

    for (const row of page) {
      const tenantId = String(row.tenant_id);
      const zone = zones.get(tenantId) ?? (await loadTenantTimeZone(db, tenantId));
      zones.set(tenantId, zone);
      if (row.due_at == null || !dueDayHasCome(new Date(row.due_at), now, zone)) continue;

      const userId = String(row.user_id);
      let userTasks = userTasksMap.get(userId);
      if (!userTasks) {
        userTasks = [];
        userTasksMap.set(userId, userTasks);
      }
      userTasks.push(row);
    }

    const lastRow = page[page.length - 1];
    // The comparison of `due_at` in the WHERE clause already excludes null due_at rows.
    if (lastRow && lastRow.due_at != null) {
      cursor = { dueAt: new Date(lastRow.due_at), taskId: String(lastRow.task_id) };
    }

    if (page.length < CHECK_DUE_TASKS_PAGE_SIZE) break;
  }

  if (userTasksMap.size === 0) return;

  const notificationsRepo = new NotificationsRepo();
  for (const [userId, tasks] of userTasksMap.entries()) {
    // One user at a time: a failure for one user (a bell write, a mail provider fault) is logged
    // and the digest carries on, instead of skipping every user after them until tomorrow.
    try {
      await notifyUserOfDueTasks(notificationsRepo, userId, tasks);
    } catch (err) {
      logger.error({ err, userId }, 'Failed to send one user their due-task digest; continuing with the rest');
      // The job still completes, so nothing else would see this failure. No-op when SENTRY_DSN
      // is unset, same as the worker's own capture.
      Sentry.captureException(err, { tags: { jobType: 'check_due_tasks' }, extra: { userId } });
    }
  }
}

/** The bell entry and the email digest for one user's due and overdue tasks. */
async function notifyUserOfDueTasks(
  notificationsRepo: NotificationsRepo,
  userId: string,
  tasks: DueTaskRow[],
): Promise<void> {
  const firstRow = tasks[0];
  if (!firstRow) return;
  const userEmail = firstRow.user_email;
  const firstName = firstRow.first_name;
  const optedIn = notificationEnabled(firstRow.profile_preferences, 'task_due');
  const inAppOptedIn = notificationEnabled(firstRow.profile_preferences, 'task_due_in_app');

  if (inAppOptedIn) {
    await notificationsRepo.pushNotification({
      tenant_id: String(firstRow.tenant_id),
      user_id: userId,
      title: 'Tasks Due',
      message: `You have ${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'} due or overdue.`,
      type: 'task',
      link: '/tasks',
    });
  }

  if (optedIn && userEmail) {
    let textContent = `Hi ${firstName || 'there'},\n\nHere are your open tasks that are due or overdue:\n\n`;
    // A task name is typed by whoever created the task, who is often not the person it is
    // assigned to, and the first name is typed too: `html` escapes both. The text body is
    // plain text, so it carries them as typed.
    const taskItemsHtml: TrustedHtml[] = [];

    for (const t of tasks) {
      const dueDateStr = t.due_at ? formatZonedDate(new Date(t.due_at), TASK_DUE_DATE_ZONE) : 'No due date';
      const taskUrl = `${env.appUrl}/tasks/${t.task_id}`;
      textContent += `- ${t.task_name} (due: ${dueDateStr})\n  Link: ${taskUrl}\n\n`;
      taskItemsHtml.push(
        html`<li><strong>${t.task_name}</strong> (due: ${dueDateStr}): <a href="${taskUrl}">View task</a></li>`,
      );
    }

    const htmlContent = html`<h2>Tasks due or overdue</h2>
      <p>Hi ${firstName || 'there'},</p>
      <p>Here are your open tasks that are due or overdue:</p>
      <div class="panel">
        <ul>
          ${taskItemsHtml}
        </ul>
      </div>`;

    // Classified and attributed: this is a notice to one of the workspace's own users, and
    // the tenant_id is what lets a bounce or complaint be traced back to a workspace at all.
    // A blocked one is dropped for this user rather than abandoning the remaining users.
    await sendOrDrop(
      {
        to: userEmail,
        subject: `You have ${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'} due or overdue`,
        text: textContent,
        html: htmlContent,
        tenant_id: String(firstRow.tenant_id),
        audience: 'staff',
        notificationSettingsLink: true,
      },
      'task due reminder',
    );
  }
}

/**
 * Deliver @mention notifications for one comment.
 *
 * A thin wrapper over `processMentions` so the work runs on the outbox instead of as a detached
 * promise on the comment request. The comment itself is already committed by the time this runs;
 * this only stores notices and queues emails, in one transaction, so a retry repeats nothing.
 */
export async function handleProcessMentions(
  payload: JobPayloadOf<'process_mentions'>,
  db: Kysely<Models>,
): Promise<void> {
  await processMentions(
    db,
    payload.tenant_id,
    payload.commentText,
    payload.commentLink,
    payload.authorId,
    payload.campaignId ?? null,
  );
}
