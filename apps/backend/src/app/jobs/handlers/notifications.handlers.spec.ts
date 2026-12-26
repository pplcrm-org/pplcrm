import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

const sentry = vi.hoisted(() => ({ captureException: vi.fn() }));
vi.mock('@sentry/node', () => sentry);

// handleCheckDueTasks queues its next run; that side effect is not what this spec is about.
vi.mock('../../lib/jobs/reschedule', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/jobs/reschedule')>();
  return { ...actual, scheduleNextRun: vi.fn().mockResolvedValue(undefined) };
});

import type { Kysely } from 'kysely';
import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { scheduleNextRun } from '../../lib/jobs/reschedule';

import { env } from '../../../env';
import { TransactionalEmailService, type SendMailOptions } from '../../lib/mail/transactional-mail.service';
import { TransactionalSendBlockedError } from '../../lib/mail/transactional-send-guard';
import { useTestTransaction } from '../../lib/test-utils/db-test-isolation';
import { NotificationsRepo } from '../../modules/notifications/repositories/notifications.repo';
import {
  checkDueTasks,
  handleCheckDueTasks,
  handleSendEventRegistrationConfirmation,
  handleSendEventReminder,
  handleSendFormNotifications,
  handleSendShiftReminder,
  handleSendSubscriptionConfirmation,
  handleSendTransactionalEmail,
  handleSendWebformNotifications,
} from './notifications.handlers';

const rand = () => String(Math.floor(Math.random() * 100000000) + 1000000);

/**
 * Values a person might type into a name, and what the `html` tagged template (lib/html-escape)
 * turns each into. The first two carry markup; the last two are ordinary names. An apostrophe
 * becomes `&#39;`, the HTML character reference for an apostrophe, so the name still reads
 * "O'Brien" when the email is displayed.
 */
const TYPED_VALUES = [
  { typed: '<img src=x onerror=alert(1)>', escaped: '&lt;img src=x onerror=alert(1)&gt;' },
  { typed: 'Ann & "Bob" <b>', escaped: 'Ann &amp; &quot;Bob&quot; &lt;b&gt;' },
  { typed: "O'Brien", escaped: 'O&#39;Brien' },
  { typed: 'Jean-Luc', escaped: 'Jean-Luc' },
] as const;

/** The opening tags in TYPED_VALUES. None of them may appear in an email's HTML. */
const TYPED_TAGS = ['<img', '<b>'] as const;

/**
 * A public form submission produces two emails: a confirmation to the member of the public who
 * submitted it, and an alert to the workspace's own staff.
 *
 * They used to be sent inline, one after the other, with the audience-facing one first. The
 * pre-send anti-abuse gate throws for a suspended or paused workspace and for a workspace over
 * its hourly cap, nothing caught that exception, and the caps differ by audience — so a blocked
 * confirmation stopped the staff alert the gate would have permitted, and the job then retried
 * and dead-lettered. A staff-side failure was just as bad in the other direction: the retry
 * re-sent the confirmation to the member of the public.
 */
describe('web form submission notifications', () => {
  const ctx = useTestTransaction();
  let tenantId: string;
  let ownerId: string;
  let campaignId: string;
  let formId: string;

  const payload = () => ({
    type: 'send-webform-notifications' as const,
    formId,
    tenantId,
    email: 'member-of-the-public@example.com',
    firstName: 'Pat',
    lastName: 'Public',
    notes: 'Please call me',
  });

  const addUser = async (over: {
    id: string;
    email: string;
    role?: string;
    deleted_at?: Date | null;
    deactivated_at?: Date | null;
  }) => {
    await ctx.trx
      .insertInto('authusers')
      .values({
        id: over.id,
        tenant_id: tenantId,
        email: over.email,
        password: 'password',
        first_name: 'Staff',
        last_name: 'Member',
        role: over.role ?? 'user',
        verified: true,
        deleted_at: over.deleted_at ?? null,
        deactivated_at: over.deactivated_at ?? null,
        createdby_id: ownerId,
        updatedby_id: ownerId,
      })
      .execute();
  };

  /** The queued per-message jobs, in insertion order. */
  const queuedMail = async (): Promise<
    Array<{ to: string; audience: string; subject: string; text: string; html: string }>
  > => {
    const rows = await ctx.trx
      .selectFrom('background_jobs')
      .select(['id', 'payload'])
      .where('tenant_id', '=', tenantId)
      .orderBy('id', 'asc')
      .execute();
    return rows
      .map((row) => (typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload))
      .filter((p) => p.type === 'send-transactional-email');
  };

  /** web_forms.id is a uuid with a database default, so let Postgres mint it. */
  const addForm = async (creatorId: string): Promise<string> => {
    const row = await ctx.trx
      .insertInto('web_forms')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        name: 'Volunteer interest',
        status: 'published',
        slug: `form-${rand()}`,
        form_type: 'standard',
        send_confirmation: true,
        send_alert: true,
        createdby_id: creatorId,
        updatedby_id: creatorId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  };

  beforeEach(async () => {
    tenantId = rand();
    ownerId = rand();
    campaignId = rand();

    await ctx.trx.insertInto('tenants').values({ id: tenantId, name: 'Form Tenant' }).execute();
    await ctx.trx
      .insertInto('authusers')
      .values({
        id: ownerId,
        tenant_id: tenantId,
        email: `owner-${ownerId}@example.com`,
        password: 'password',
        first_name: 'Ownie',
        last_name: 'Owner',
        role: 'owner',
        verified: true,
        createdby_id: ownerId,
        updatedby_id: ownerId,
      })
      .execute();
    await ctx.trx
      .insertInto('campaigns')
      .values({
        id: campaignId,
        tenant_id: tenantId,
        admin_id: ownerId,
        name: 'Office',
        kind: 'office',
        createdby_id: ownerId,
        updatedby_id: ownerId,
      })
      .execute();
    formId = await addForm(ownerId);
  });

  it('queues each message as its own job, so neither can suppress or duplicate the other', async () => {
    await handleSendWebformNotifications(payload(), ctx.trx);

    const queued = await queuedMail();
    expect(queued).toHaveLength(2);
    expect(queued.map((m) => m.audience)).toEqual(['contact', 'staff']);
    expect(queued[0]?.to).toBe('member-of-the-public@example.com');
    expect(queued[1]?.to).toBe(`owner-${ownerId}@example.com`);
  });

  // accounts-public-1: the text written in the form editor was saved, but every submitter got a fixed text.
  it('sends the confirmation subject and body written in the form editor', async () => {
    await ctx.trx
      .updateTable('web_forms')
      .set({ confirm_subject: 'Welcome, [First name]', confirm_body: 'Hi [First name],\n\nSee <b>you</b> soon.\nBye' })
      .where('tenant_id', '=', tenantId)
      .where('id', '=', formId)
      .execute();

    // "$&" has a special meaning in a plain string replacement; here it is just a name.
    await handleSendWebformNotifications({ ...payload(), firstName: 'Pat $& Lee' }, ctx.trx);

    const [mail] = await queuedMail();
    expect(mail?.subject).toBe('Welcome, Pat $& Lee');
    expect(mail?.text).toBe('Hi Pat $& Lee,\n\nSee <b>you</b> soon.\nBye');
    expect(mail?.html).toBe('<p>Hi Pat $&amp; Lee,</p><p>See &lt;b&gt;you&lt;/b&gt; soon.<br />Bye</p>');
  });

  it('greets a person who gave no name with "there"', async () => {
    await ctx.trx
      .updateTable('web_forms')
      .set({ confirm_subject: 'Welcome', confirm_body: 'Hi [First name]!' })
      .where('tenant_id', '=', tenantId)
      .where('id', '=', formId)
      .execute();
    await handleSendWebformNotifications({ ...payload(), firstName: null }, ctx.trx);
    expect((await queuedMail())[0]?.text).toBe('Hi there!');
  });

  it('keeps the subject on one line when the submitted name has a line break', async () => {
    await ctx.trx
      .updateTable('web_forms')
      .set({ confirm_subject: 'Welcome, [First name]' })
      .where('tenant_id', '=', tenantId)
      .where('id', '=', formId)
      .execute();
    await handleSendWebformNotifications({ ...payload(), firstName: 'Pat\r\nLee' }, ctx.trx);
    expect((await queuedMail())[0]?.subject).toBe('Welcome, Pat Lee');
  });

  it.each([null, '  \n '])('keeps the standard confirmation text when the saved text is %j', async (blank) => {
    await ctx.trx
      .updateTable('web_forms')
      .set({ confirm_subject: blank, confirm_body: blank })
      .where('tenant_id', '=', tenantId)
      .where('id', '=', formId)
      .execute();
    await handleSendWebformNotifications(payload(), ctx.trx);
    const [mail] = await queuedMail();
    expect(mail?.subject).toBe('Thank you for your submission to Volunteer interest');
    expect(mail?.text).toContain('our team will follow up with you soon');
    expect(mail?.html).toContain('Thank you for submitting our form <strong>"Volunteer interest"</strong>');
  });

  it('tells only the staff when this person already had their thank-you emails for today', async () => {
    await handleSendWebformNotifications({ ...payload(), thankSubmitter: false }, ctx.trx);
    expect((await queuedMail()).map((m) => m.audience)).toEqual(['staff']);
  });

  it('still delivers the staff alert when the gate blocks the message to the member of the public', async () => {
    await handleSendWebformNotifications(payload(), ctx.trx);
    const queued = await queuedMail();

    const sendMail = vi
      .spyOn(TransactionalEmailService.prototype, 'sendMail')
      .mockImplementation(async (options: SendMailOptions): Promise<void> => {
        if (options.audience === 'contact') {
          throw new TransactionalSendBlockedError('Tenant has sending paused — transactional mail withheld.');
        }
      });

    for (const message of queued) {
      // A blocked message is dropped, not retried: this must not throw, or the worker burns the
      // job's attempts and dead-letters a message that will be blocked next time too.
      await expect(handleSendTransactionalEmail(message as never, ctx.trx)).resolves.toBeUndefined();
    }

    expect(sendMail.mock.calls.map((call) => call[0].audience)).toEqual(['contact', 'staff']);
  });

  it('queues nothing at all if the set of messages cannot be written in one go', async () => {
    // Partial queueing is what would let a retry re-send an already-delivered message.
    vi.spyOn(ctx.trx, 'insertInto').mockImplementation((): never => {
      throw new Error('insert failed');
    });

    await expect(handleSendWebformNotifications(payload(), ctx.trx)).rejects.toThrow('insert failed');
  });

  describe('choosing the staff recipient', () => {
    const staffRecipient = async (): Promise<string | undefined> => {
      await handleSendWebformNotifications(payload(), ctx.trx);
      const queued = await queuedMail();
      return queued.find((m) => m.audience === 'staff')?.to;
    };

    it('never picks a user whose account was deleted', async () => {
      // Deleted users keep their row for foreign-key integrity, so an unfiltered query can
      // address a person who left the organisation.
      // A deleted OWNER outranks a live plain user, so only the soft-delete filter can keep the
      // alert away from the departed address.
      const goneId = rand();
      await addUser({ id: goneId, email: `gone-${goneId}@example.com`, role: 'owner', deleted_at: new Date() });
      await ctx.trx
        .updateTable('authusers')
        .set({ deleted_at: new Date() })
        .where('id', '=', ownerId)
        .where('tenant_id', '=', tenantId)
        .execute();
      const liveId = rand();
      await addUser({ id: liveId, email: `live-${liveId}@example.com`, role: 'user' });

      expect(await staffRecipient()).toBe(`live-${liveId}@example.com`);
    });

    it('never picks a deactivated user', async () => {
      // The deactivated account is both the earliest row and the highest-ranked role, so only
      // the deactivated_at filter can steer the alert to the live user.
      await ctx.trx
        .updateTable('authusers')
        .set({ deactivated_at: new Date() })
        .where('id', '=', ownerId)
        .where('tenant_id', '=', tenantId)
        .execute();
      const liveId = rand();
      await addUser({ id: liveId, email: `live-${liveId}@example.com`, role: 'user' });

      expect(await staffRecipient()).toBe(`live-${liveId}@example.com`);
    });

    it('prefers the owner over other roles rather than whichever row the database returns first', async () => {
      // Demote the earliest row so that "first row in the table" and "the owner" are different
      // people. Without an ORDER BY the query is free to return either.
      await ctx.trx
        .updateTable('authusers')
        .set({ role: 'viewer' })
        .where('id', '=', ownerId)
        .where('tenant_id', '=', tenantId)
        .execute();
      const realOwnerId = rand();
      await addUser({ id: realOwnerId, email: `real-owner-${realOwnerId}@example.com`, role: 'owner' });

      expect(await staffRecipient()).toBe(`real-owner-${realOwnerId}@example.com`);
    });
  });
});

describe('handleSendTransactionalEmail', () => {
  /** These messages are never written to the database. */
  const noDb = {} as never;
  const message = {
    type: 'send-transactional-email' as const,
    to: 'someone@example.com',
    subject: 'Hello',
    text: 'Hello',
    html: '<p>Hello</p>',
    tenant_id: '1',
    audience: 'contact' as const,
    notificationSettingsLink: null,
  };

  it('drops a message the anti-abuse gate refuses instead of retrying it', async () => {
    vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockRejectedValue(
      new TransactionalSendBlockedError('Tenant is suspended — transactional mail withheld.'),
    );

    await expect(handleSendTransactionalEmail(message, noDb)).resolves.toBeUndefined();
  });

  it.each([
    ['rate_capped', 1],
    ['sending_paused', 1],
    ['suspended', 0],
    ['demo_mode', 0],
  ] as const)('mail that may wait, refused because of %s, is queued again %i time(s)', async (reason, times) => {
    const sendMail = vi
      .spyOn(TransactionalEmailService.prototype, 'sendMail')
      .mockRejectedValue(new TransactionalSendBlockedError('withheld', reason));
    const queued: { run_at: Date; payload: string }[] = [];
    const db = {
      insertInto: () => ({
        values: (row: { run_at: Date; payload: string }) => ({
          execute: () => Promise.resolve(queued.push(row)),
        }),
      }),
    } as never;
    const waiting = { ...message, retry_blocked_until: new Date(Date.now() + 60 * 60 * 1000).toISOString() };

    await handleSendTransactionalEmail(waiting, db);
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(queued).toHaveLength(times);
    if (queued[0]) {
      expect(queued[0].run_at.getTime()).toBeGreaterThan(Date.now());
      expect(JSON.parse(queued[0].payload)).toEqual(waiting);
    }

    // Its time is over: dropped.
    await handleSendTransactionalEmail({ ...waiting, retry_blocked_until: new Date().toISOString() }, db);
    expect(queued).toHaveLength(times);
  });

  it('still lets an ordinary delivery failure propagate, so the worker retries it', async () => {
    vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockRejectedValue(new Error('Postmark 503'));

    await expect(handleSendTransactionalEmail(message, noDb)).rejects.toThrow('Postmark 503');
  });
});

/**
 * GEO-5 (REVIEW9.md / REVIEW10.md): the four event emails printed the start and end with
 * `toLocaleString()` on a server whose clock is UTC, and named no zone. A 7 pm Toronto event read
 * "12:00:00 AM" on the next day.
 *
 * Every instant below is given in UTC and every expected string is written out in full, with the
 * zone name, so none of these assertions can pass by reading the machine's own time zone.
 */
describe('event times printed in emails', () => {
  const ctx = useTestTransaction();
  let tenantId: string;
  let ownerId: string;
  let campaignId: string;
  let personId: string;
  let address: string | null;
  let sendMail: MockInstance<TransactionalEmailService['sendMail']>;

  interface Rendered {
    subject: string;
    text: string;
    html: string;
  }

  /** The one message a handler passed to the mail service. */
  const sentMail = (): Rendered => {
    expect(sendMail.mock.calls).toHaveLength(1);
    const options = sendMail.mock.calls[0]?.[0];
    return { subject: options?.subject ?? '', text: options?.text ?? '', html: String(options?.html ?? '') };
  };

  const addVolunteerEvent = async (start: string, end: string): Promise<string> => {
    const row = await ctx.trx
      .insertInto('volunteer_events')
      .values({
        tenant_id: tenantId,
        name: 'Phone bank',
        slug: `phone-bank-${rand()}`,
        start_time: new Date(start),
        end_time: new Date(end),
        location_address: address,
        createdby_id: ownerId,
        updatedby_id: ownerId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  };

  const addEventRegistration = async (start: string, end: string): Promise<string> => {
    const event = await ctx.trx
      .insertInto('events')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        name: 'Town hall',
        slug: `town-hall-${rand()}`,
        start_time: new Date(start),
        end_time: new Date(end),
        location_address: address,
        createdby_id: ownerId,
        updatedby_id: ownerId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const registration = await ctx.trx
      .insertInto('event_registrations')
      .values({
        tenant_id: tenantId,
        event_id: event.id,
        person_id: personId,
        status: 'registered',
        createdby_id: ownerId,
        updatedby_id: ownerId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(registration.id);
  };

  /** Save the workspace's zone the way the settings page does: a JSON string in a jsonb column. */
  const setWorkspaceTimeZone = async (zone: string): Promise<void> => {
    await ctx.trx
      .insertInto('settings')
      .values({ tenant_id: tenantId, key: 'organization.timezone', value: JSON.stringify(zone) })
      .execute();
  };

  const renderEventReminder = async (start: string, end: string): Promise<Rendered> => {
    const registrationId = await addEventRegistration(start, end);
    await handleSendEventReminder({ type: 'send-event-reminder', registrationId, tenantId }, ctx.trx);
    return sentMail();
  };

  /** Each email that prints an event's time, rendered for an event running from `start` to `end`. */
  const emails: Array<{ email: string; render: (start: string, end: string) => Promise<Rendered> }> = [
    {
      email: 'volunteer signup confirmation',
      render: async (start, end) => {
        const eventId = await addVolunteerEvent(start, end);
        await handleSendFormNotifications(
          { type: 'send-form-notifications', eventId, tenantId, email: 'pat@example.com', firstName: 'Pat' },
          ctx.trx,
        );
        // This one is queued as its own job rather than sent inline.
        const rows = await ctx.trx
          .selectFrom('background_jobs')
          .select(['payload'])
          .where('tenant_id', '=', tenantId)
          .execute();
        const queued = rows
          .map((row) => (typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload))
          .filter((p) => p.type === 'send-transactional-email' && p.audience === 'contact');
        expect(queued).toHaveLength(1);
        return { subject: queued[0].subject, text: queued[0].text, html: queued[0].html };
      },
    },
    {
      email: 'volunteer shift reminder',
      render: async (start, end) => {
        const eventId = await addVolunteerEvent(start, end);
        const shift = await ctx.trx
          .insertInto('volunteer_shifts')
          .values({
            tenant_id: tenantId,
            event_id: eventId,
            person_id: personId,
            status: 'signed_up',
            createdby_id: ownerId,
            updatedby_id: ownerId,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        await handleSendShiftReminder({ type: 'send-shift-reminder', shiftId: String(shift.id), tenantId }, ctx.trx);
        return sentMail();
      },
    },
    {
      email: 'event registration confirmation',
      render: async (start, end) => {
        const registrationId = await addEventRegistration(start, end);
        await handleSendEventRegistrationConfirmation(
          { type: 'send-event-registration-confirmation', registrationId, tenantId },
          ctx.trx,
        );
        return sentMail();
      },
    },
    { email: 'event reminder', render: renderEventReminder },
  ];

  beforeEach(async () => {
    // The dates below are fixed, and an event that has started gets no email.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-01T12:00:00.000Z') });
    tenantId = rand();
    ownerId = rand();
    campaignId = rand();
    address = '100 Queen St W, Toronto';

    await ctx.trx.insertInto('tenants').values({ id: tenantId, name: 'Event Tenant' }).execute();
    await ctx.trx
      .insertInto('authusers')
      .values({
        id: ownerId,
        tenant_id: tenantId,
        email: `owner-${ownerId}@example.com`,
        password: 'password',
        first_name: 'Ownie',
        last_name: 'Owner',
        role: 'owner',
        verified: true,
        createdby_id: ownerId,
        updatedby_id: ownerId,
      })
      .execute();
    await ctx.trx
      .insertInto('campaigns')
      .values({
        id: campaignId,
        tenant_id: tenantId,
        admin_id: ownerId,
        name: 'Office',
        kind: 'office',
        createdby_id: ownerId,
        updatedby_id: ownerId,
      })
      .execute();
    const household = await ctx.trx
      .insertInto('households')
      .values({ tenant_id: tenantId, campaign_id: campaignId, createdby_id: ownerId, updatedby_id: ownerId })
      .returning('id')
      .executeTakeFirstOrThrow();
    const person = await ctx.trx
      .insertInto('persons')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        household_id: household.id,
        first_name: 'Pat',
        last_name: 'Public',
        email: 'pat@example.com',
        createdby_id: ownerId,
        updatedby_id: ownerId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    personId = String(person.id);

    sendMail = vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // No zone is saved for these workspaces, so the product's default zone, America/Toronto, applies.
  describe.each([
    {
      season: 'in winter, at midnight UTC, which is the evening before in Toronto',
      start: '2027-03-10T00:00:00.000Z',
      end: '2027-03-10T02:00:00.000Z',
      expected: 'Tue, Mar 9, 2027, 7:00 PM to 9:00 PM EST',
    },
    {
      season: 'in summer, late on the UTC day, ending after midnight UTC',
      start: '2027-07-15T23:00:00.000Z',
      end: '2027-07-16T01:30:00.000Z',
      expected: 'Thu, Jul 15, 2027, 7:00 PM to 9:30 PM EDT',
    },
    {
      season: 'in winter, ending after midnight Toronto time',
      start: '2027-01-16T03:00:00.000Z',
      end: '2027-01-16T06:00:00.000Z',
      expected: 'Fri, Jan 15, 2027, 10:00 PM EST to Sat, Jan 16, 2027, 1:00 AM EST',
    },
  ])('for an event $season', ({ start, end, expected }) => {
    it.each(emails)('the $email prints Toronto time and names the zone', async ({ render }) => {
      const mail = await render(start, end);

      expect(mail.text).toContain(`Date & time: ${expected}\n`);
      expect(mail.html).toContain(`<strong>Date &amp; time:</strong> ${expected}</p>`);
    });
  });

  it.each(emails)('the $email leaves out a place and a contact that are not known', async ({ render }) => {
    address = null;
    const { text, html } = await render('2027-03-10T00:00:00.000Z', '2027-03-10T02:00:00.000Z');
    for (const body of [text, html]) {
      expect(body).not.toMatch(/Location|TBD|N\/A|Contact:|coordinator/i);
    }
  });

  it.each(emails)('the $email says where to go', async ({ render }) => {
    const { text, html } = await render('2027-03-10T00:00:00.000Z', '2027-03-10T02:00:00.000Z');
    expect(text).toContain('Location: 100 Queen St W, Toronto');
    expect(html).toContain('100 Queen St W, Toronto');
  });

  it('the email that confirms a subscription says which organization asks', async () => {
    await handleSendSubscriptionConfirmation(
      {
        type: 'send-subscription-confirmation',
        tenantId,
        email: 'pat@example.com',
        firstName: 'Pat',
        confirmUrl: 'https://app.example/confirm-subscription?token=x',
      },
      ctx.trx,
    );
    const mail = sentMail();
    expect(mail.subject).toBe('Confirm your subscription to Event Tenant');
    expect(mail.text).toContain('You asked to get emails from Event Tenant.');
    expect(mail.html).toContain('Event Tenant');
  });

  it.each(emails)("the $email uses the workspace's own zone when one is saved", async ({ render }) => {
    await setWorkspaceTimeZone('America/Halifax');

    const mail = await render('2027-03-10T00:00:00.000Z', '2027-03-10T02:00:00.000Z');

    expect(mail.text).toContain('Date & time: Tue, Mar 9, 2027, 8:00 PM to 10:00 PM AST\n');
    expect(mail.html).toContain('<strong>Date &amp; time:</strong> Tue, Mar 9, 2027, 8:00 PM to 10:00 PM AST</p>');
  });

  // accounts-public-6: a person who registers within a day of the start gets the reminder at once, so it
  // may be read on the day itself. It must not say which day that is other than by its date.
  it('the event reminder does not say "tomorrow", because it can be sent on the day of the event', async () => {
    const mail = await renderEventReminder('2027-03-10T00:00:00.000Z', '2027-03-10T02:00:00.000Z');

    expect(mail.subject).toBe('Reminder: Town hall');
    expect(`${mail.text}${mail.html}`).not.toMatch(/tomorrow/i);
    expect(mail.text).toContain('Tue, Mar 9, 2027, 7:00 PM to 9:00 PM EST');
  });

  it("does not read another workspace's zone", async () => {
    const otherTenantId = rand();
    await ctx.trx.insertInto('tenants').values({ id: otherTenantId, name: 'Other Tenant' }).execute();
    await ctx.trx
      .insertInto('settings')
      .values({ tenant_id: otherTenantId, key: 'organization.timezone', value: JSON.stringify('America/Halifax') })
      .execute();

    const mail = await renderEventReminder('2027-03-10T00:00:00.000Z', '2027-03-10T02:00:00.000Z');

    expect(mail.text).toContain('Date & time: Tue, Mar 9, 2027, 7:00 PM to 9:00 PM EST\n');
  });

  it('falls back to Toronto time when the saved zone is not a real zone', async () => {
    await setWorkspaceTimeZone('Mars/Olympus_Mons');

    const mail = await renderEventReminder('2027-03-10T00:00:00.000Z', '2027-03-10T02:00:00.000Z');

    expect(mail.text).toContain('Date & time: Tue, Mar 9, 2027, 7:00 PM to 9:00 PM EST\n');
  });

  /**
   * N-21 (REVIEW10.md): the daily "tasks due" email printed each due date with
   * `toLocaleDateString()`, so both the day and the day/month order came from the server's own
   * zone and locale ("3/10/2026").
   *
   * A due date is a calendar date. The date picker saves "2026-03-10" and it is stored as midnight
   * UTC on that date, so the email must print 10 March whatever zone the workspace or the server
   * is in. Printing it in Toronto time would say 9 March.
   */
  describe('the tasks-due email', () => {
    const dueTaskMail = async (dueAt: Date, taskName = 'Call the venue'): Promise<Rendered> => {
      await ctx.trx
        .insertInto('tasks')
        .values({
          tenant_id: tenantId,
          name: taskName,
          status: 'todo',
          assigned_to: ownerId,
          due_at: dueAt,
          createdby_id: ownerId,
          updatedby_id: ownerId,
        })
        .execute();
      // The bell half writes through its own connection, which cannot see this test's uncommitted
      // user; it is not what this test is about.
      vi.spyOn(NotificationsRepo.prototype, 'pushNotification').mockResolvedValue(undefined as never);

      await checkDueTasks(ctx.trx);

      // The scan covers every workspace in the shared test database, so pick out this one's mail.
      const mine = sendMail.mock.calls
        .map((call) => call[0])
        .filter((options) => options.to === `owner-${ownerId}@example.com`);
      expect(mine).toHaveLength(1);
      return { subject: mine[0]?.subject ?? '', text: mine[0]?.text ?? '', html: String(mine[0]?.html ?? '') };
    };

    it('prints the day that was picked for a date-only due date, which is stored as midnight UTC', async () => {
      const mail = await dueTaskMail(new Date('2026-03-10'));

      expect(mail.text).toContain('- Call the venue (due: Tue, Mar 10, 2026)\n');
      expect(mail.html).toContain('<strong>Call the venue</strong> (due: Tue, Mar 10, 2026):');
    });

    it('prints the same day for an imported due date, which is stored as noon UTC', async () => {
      const mail = await dueTaskMail(new Date('2026-07-15T12:00:00.000Z'));

      expect(mail.text).toContain('- Call the venue (due: Wed, Jul 15, 2026)\n');
    });

    it("does not move the day when the workspace's zone is west of UTC", async () => {
      await setWorkspaceTimeZone('America/Vancouver');

      const mail = await dueTaskMail(new Date('2026-03-10'));

      expect(mail.text).toContain('- Call the venue (due: Tue, Mar 10, 2026)\n');
    });

    /**
     * PUB-3 (REVIEW10.md): the HTML of this email was built by joining strings, so a task name or
     * a first name was placed into it exactly as typed. A task is usually named by one user and
     * assigned to another, so one user could put a link or an image of their choosing into an
     * email that pplCRM signs and sends to a colleague.
     *
     * The HTML body now escapes both values. The text body is plain text and keeps them as typed;
     * the subject carries only a count.
     */
    describe.each(TYPED_VALUES)('with the typed value $typed', ({ typed, escaped }) => {
      it('escapes the task name and the first name in the HTML body, and nowhere else', async () => {
        await ctx.trx
          .updateTable('authusers')
          .set({ first_name: typed })
          .where('tenant_id', '=', tenantId)
          .where('id', '=', ownerId)
          .execute();

        const mail = await dueTaskMail(new Date('2025-03-10'), `Call ${typed}`);

        expect(mail.html).toContain(`<p>Hi ${escaped},</p>`);
        expect(mail.html).toContain(`<strong>Call ${escaped}</strong> (due: Mon, Mar 10, 2025):`);
        for (const tag of TYPED_TAGS) expect(mail.html).not.toContain(tag);

        expect(mail.text).toContain(`Hi ${typed},\n`);
        expect(mail.text).toContain(`- Call ${typed} (due: Mon, Mar 10, 2025)\n`);
        expect(mail.subject).toBe('You have 1 task due or overdue');
      });
    });

    it('says "due or overdue" in the heading, since overdue tasks are listed too', async () => {
      const mail = await dueTaskMail(new Date('2025-03-10'));

      expect(mail.html).toContain('<h2>Tasks due or overdue</h2>');
      expect(mail.html).not.toContain('due today');
      expect(mail.text).toContain('Here are your open tasks that are due or overdue:');
    });

    // The digest ran every user under one try/catch, so one failure (a bell write, a mail
    // provider fault) skipped every user after that one until the next day's run.
    it('carries on to the next user after one user fails', async () => {
      const secondId = rand();
      await ctx.trx
        .insertInto('authusers')
        .values({
          id: secondId,
          tenant_id: tenantId,
          email: `second-${secondId}@example.com`,
          password: 'password',
          first_name: 'Second',
          last_name: 'User',
          role: 'user',
          verified: true,
          createdby_id: ownerId,
          updatedby_id: ownerId,
        })
        .execute();
      for (const assignee of [ownerId, secondId]) {
        await ctx.trx
          .insertInto('tasks')
          .values({
            tenant_id: tenantId,
            name: 'Call the venue',
            status: 'todo',
            assigned_to: assignee,
            due_at: new Date('2025-03-10'),
            createdby_id: ownerId,
            updatedby_id: ownerId,
          })
          .execute();
      }
      // Whichever of the two users the scan reaches first fails at the bell; the other must still
      // get their email.
      let failed: string | undefined;
      vi.spyOn(NotificationsRepo.prototype, 'pushNotification').mockImplementation(async (input) => {
        if (input.tenant_id === tenantId && failed === undefined) {
          failed = input.user_id;
          throw new Error('bell write failed');
        }
        return undefined as never;
      });

      await checkDueTasks(ctx.trx);

      const survivor = failed === ownerId ? `second-${secondId}@example.com` : `owner-${ownerId}@example.com`;
      expect(failed).toBeDefined();
      expect(sendMail.mock.calls.map((call) => call[0].to)).toContain(survivor);
      // The job still completes, so the skipped user is reported to Sentry instead.
      expect(sentry.captureException).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'bell write failed' }),
        expect.objectContaining({ extra: { userId: failed } }),
      );
    });

    it('sends no digest to a deactivated user, whose access was revoked', async () => {
      await ctx.trx
        .updateTable('authusers')
        .set({ deactivated_at: new Date() })
        .where('tenant_id', '=', tenantId)
        .where('id', '=', ownerId)
        .execute();
      await ctx.trx
        .insertInto('tasks')
        .values({
          tenant_id: tenantId,
          name: 'Call the venue',
          status: 'todo',
          assigned_to: ownerId,
          due_at: new Date('2025-03-10'),
          createdby_id: ownerId,
          updatedby_id: ownerId,
        })
        .execute();
      const push = vi.spyOn(NotificationsRepo.prototype, 'pushNotification').mockResolvedValue(undefined as never);

      await checkDueTasks(ctx.trx);

      expect(sendMail.mock.calls.filter((call) => call[0].to === `owner-${ownerId}@example.com`)).toHaveLength(0);
      expect(push.mock.calls.filter((call) => call[0].user_id === ownerId)).toHaveLength(0);
    });

    it('still links each task to its own page', async () => {
      const mail = await dueTaskMail(new Date('2025-03-10'), 'Ann & "Bob" <b>');
      const task = await ctx.trx
        .selectFrom('tasks')
        .select('id')
        .where('tenant_id', '=', tenantId)
        .executeTakeFirstOrThrow();

      const taskUrl = `${env.appUrl}/tasks/${task.id}`;
      expect(mail.html).toContain(`<a href="${taskUrl}">View task</a>`);
      expect(mail.text).toContain(`Link: ${taskUrl}\n`);
    });
  });
});

/**
 * The due-task scan used to sit inside a catch that only logged, so a failing query let the job
 * complete: no retry, no failed row for the ops watchdog, nothing in Sentry. The scan's failure
 * must now fail the job.
 */
describe('check_due_tasks when the due-task scan fails', () => {
  /** A database whose every query throws, as when the connection is down. */
  const failingDb = {
    selectFrom: (): never => {
      throw new Error('database unavailable');
    },
  } as unknown as Kysely<Models>;

  beforeEach(() => vi.mocked(scheduleNextRun).mockClear());

  it('rejects, so the worker retries the job and dead-letters it once the attempts are used up', async () => {
    await expect(checkDueTasks(failingDb)).rejects.toThrow('database unavailable');
  });

  it('does not queue the next run itself; the retry or the dead-letter path does', async () => {
    await expect(handleCheckDueTasks(failingDb)).rejects.toThrow('database unavailable');
    expect(scheduleNextRun).not.toHaveBeenCalled();
  });
});
