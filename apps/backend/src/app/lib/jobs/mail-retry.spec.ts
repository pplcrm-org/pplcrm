import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The mail service reads its token when it is constructed, so the token is set before any import. It
// is not real, and every request ends in this stub: nothing leaves the machine.
const provider = vi.hoisted(() => {
  process.env['POSTMARK_SERVER_TOKEN'] = 'not-a-real-token';
  const state = { answer: 200, timesOut: false, sentTo: [] as string[] };
  globalThis.fetch = async (_url, init) => {
    if (state.timesOut) throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    if (state.answer === 200) state.sentTo.push(String(JSON.parse(String(init?.body)).To));
    return new Response('{}', { status: state.answer });
  };
  return state;
});

import { DonorPortalRouter } from '../../modules/donor-portal/trpc.router';
import { BaseRepository } from '../base.repo';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../test-utils/exclusive-db-lock';
import { hashToken } from '../token-hash';
import { OUTSIDE_SERVICE_MAX_ATTEMPTS } from './job-errors';
import { rescheduleReminders } from './reminder-jobs';
import { BackgroundJobWorker } from './worker';

/**
 * Mail that cannot go out now: the workspace has used its hourly limit, or the mail provider fails
 * (REVIEW12 J1:BG-1, J1:BG-8, J1:BG-11, S8:OPS-8). Real worker, real send gate, real mail service; only
 * the provider's answer is a stub. The clock is fixed to the middle of an hour, and a test moves it.
 */
useExclusiveDbLock(DB_TEST_LOCKS.BACKGROUND_JOB_QUEUE);

const db = BaseRepository.dbInstance;
const worker = new BackgroundJobWorker() as unknown as { processNextJob(): Promise<boolean> };
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const HOURLY_CONTACT_CAP = 200;
/** Above everything production queues, so rows other specs left behind are not claimed first. */
const SPEC_CLAIM_PRIORITY = 1000;

let tenantId: string;
let userId: string;
let campaignId: string;
let householdId: string;
let now: Date;

const audit = () => ({ tenant_id: tenantId, createdby_id: userId, updatedby_id: userId });

function moveClockTo(time: Date): void {
  now = time;
  vi.setSystemTime(time);
}

beforeEach(async () => {
  provider.answer = 200;
  provider.timesOut = false;
  provider.sentTo = [];
  now = new Date();
  now.setMinutes(30, 0, 0);
  vi.useFakeTimers({ toFake: ['Date'], now });

  tenantId = rand();
  userId = rand();
  campaignId = rand();
  await db
    .insertInto('tenants')
    .values({ id: tenantId, name: 'Mail Retry', slug: `mr-${tenantId}`, subscription_plan: 'movement' })
    .execute();
  await db
    .insertInto('authusers')
    .values({
      ...audit(),
      id: userId,
      email: `o-${userId}@example.com`,
      password: 'x',
      first_name: 'O',
      last_name: 'W',
      role: 'owner',
      verified: true,
    })
    .execute();
  await db
    .insertInto('campaigns')
    .values({ ...audit(), id: campaignId, admin_id: userId, name: 'Office', kind: 'office' })
    .execute();
  const household = await db.insertInto('households').values(audit()).returning('id').executeTakeFirstOrThrow();
  householdId = String(household.id);
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await db.deleteFrom('rate_limits').where('key', 'like', `txmail:%:${tenantId}`).execute();
  for (const table of [
    'background_jobs',
    'donor_portal_links',
    'user_activity',
    'event_registrations',
    'events',
    'volunteer_shifts',
    'volunteer_events',
    'web_forms',
    'persons',
    'households',
    'campaigns',
    'sessions',
    'authusers',
  ] as const) {
    await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
  }
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
});

async function addPeople(count: number): Promise<Array<{ id: string; email: string }>> {
  const rows = await db
    .insertInto('persons')
    .values(
      Array.from({ length: count }, (_, i) => ({
        ...audit(),
        household_id: householdId,
        first_name: 'Pat',
        email: `p${i}-${tenantId}@example.com`,
      })),
    )
    .returning(['id', 'email'])
    .execute();
  return rows.map((row) => ({ id: String(row.id), email: String(row.email) }));
}

interface Registered {
  eventId: string;
  personId: string;
  email: string;
  registrationId: string;
}

/** One event with a registration for each of `count` people. */
async function addEvent(start: Date, count = 1): Promise<Registered[]> {
  const event = await db
    .insertInto('events')
    .values({
      ...audit(),
      campaign_id: campaignId,
      name: 'Rally',
      slug: `rally-${tenantId}`,
      start_time: start,
      end_time: new Date(start.getTime() + HOUR_MS),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const eventId = String(event.id);
  const people = await addPeople(count);
  const registrations = await db
    .insertInto('event_registrations')
    .values(people.map((person) => ({ ...audit(), event_id: eventId, person_id: person.id })))
    .returning(['id', 'person_id'])
    .execute();
  const emailOf = new Map(people.map((person) => [person.id, person.email]));
  return registrations.map((row) => ({
    eventId,
    personId: String(row.person_id),
    email: emailOf.get(String(row.person_id)) ?? '',
    registrationId: String(row.id),
  }));
}

async function addShift(start: Date): Promise<{ shiftId: string; email: string }> {
  const [person] = await addPeople(1);
  if (!person) throw new Error('fixture: no person');
  const event = await db
    .insertInto('volunteer_events')
    .values({
      ...audit(),
      name: 'Phone bank',
      slug: `phone-${tenantId}`,
      start_time: start,
      end_time: new Date(start.getTime() + HOUR_MS),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const shift = await db
    .insertInto('volunteer_shifts')
    .values({ ...audit(), event_id: String(event.id), person_id: person.id, status: 'signed_up' })
    .returning('id')
    .executeTakeFirstOrThrow();
  return { shiftId: String(shift.id), email: person.email };
}

async function queue(payload: Record<string, unknown>, maxAttempts = 3): Promise<string> {
  const row = await db
    .insertInto('background_jobs')
    .values({
      tenant_id: tenantId,
      queue: 'default',
      status: 'pending',
      payload: JSON.stringify(payload),
      run_at: new Date(now.getTime() - MINUTE_MS),
      created_at: now,
      priority: SPEC_CLAIM_PRIORITY,
      max_attempts: maxAttempts,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return String(row.id);
}

const readJob = (id: string) =>
  db
    .selectFrom('background_jobs')
    .select(['status', 'run_at', 'attempts', 'error'])
    .where('tenant_id', '=', tenantId)
    .where('id', '=', id)
    .executeTakeFirstOrThrow();

/** Run this workspace's jobs that are due by the test's clock. */
async function runDueJobs(): Promise<void> {
  for (;;) {
    // A job that queues another one gives it the ordinary priority.
    await db
      .updateTable('background_jobs')
      .set({ priority: SPEC_CLAIM_PRIORITY })
      .where('tenant_id', '=', tenantId)
      .where('status', '=', 'pending')
      .execute();
    const due = await db
      .selectFrom('background_jobs')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .where('status', '=', 'pending')
      .where('run_at', '<=', new Date())
      .limit(1)
      .executeTakeFirst();
    if (!due) return;
    await worker.processNextJob();
  }
}

/** Run the job, then move the clock to each time the worker chose, until the job has ended. */
async function runToTheEnd(id: string): Promise<{ status: string; waitedMs: number }> {
  const startedAt = now.getTime();
  for (let tries = 0; tries < 60; tries++) {
    await runDueJobs();
    const job = await readJob(id);
    if (job.status !== 'pending') return { status: String(job.status), waitedMs: now.getTime() - startedAt };
    moveClockTo(new Date(job.run_at));
  }
  throw new Error('the job never ended');
}

/** Use up the contact mail of the given hour, counted from the current one. */
async function useUpHour(offset = 0): Promise<void> {
  const start = new Date(Math.floor(now.getTime() / HOUR_MS) * HOUR_MS + offset * HOUR_MS);
  await db
    .insertInto('rate_limits')
    .values({ key: `txmail:contact:${tenantId}`, window_start: start, count: HOURLY_CONTACT_CAP })
    .execute();
}

const inHours = (hours: number): Date => new Date(now.getTime() + hours * HOUR_MS);

const reminderOf = (r: Registered) => ({
  type: 'send-event-reminder',
  registrationId: r.registrationId,
  eventId: r.eventId,
  personId: r.personId,
  tenantId,
});

describe('a workspace that has used its hourly contact mail', () => {
  // J1:BG-1
  it('sends every reminder of an event larger than the hourly limit, each once', async () => {
    const start = inHours(20);
    const registered = await addEvent(start, HOURLY_CONTACT_CAP + 5);
    await db.transaction().execute((trx) =>
      rescheduleReminders(trx, {
        tenant_id: tenantId,
        event_id: registered[0]?.eventId ?? '',
        type: 'send-event-reminder',
        start_time: start,
        start_changed: true,
        targets: registered.map((r) => ({ id: r.registrationId, person_id: r.personId })),
      }),
    );

    await runDueJobs();
    expect(provider.sentTo).toHaveLength(HOURLY_CONTACT_CAP);

    moveClockTo(new Date(now.getTime() + 31 * MINUTE_MS)); // the next clock hour
    await runDueJobs();
    expect([...provider.sentTo].sort()).toEqual(registered.map((r) => r.email).sort());
  });

  it('drops a reminder when the limit does not end before the start', async () => {
    const [registered] = await addEvent(new Date(now.getTime() + 20 * MINUTE_MS));
    if (!registered) throw new Error('fixture: no registration');
    await useUpHour();
    const result = await runToTheEnd(await queue(reminderOf(registered)));
    expect(result).toEqual({ status: 'completed', waitedMs: 0 });
    expect(provider.sentTo).toEqual([]);
  });

  it('postpones a shift reminder too, without using up its attempts', async () => {
    const { shiftId, email } = await addShift(inHours(10));
    await useUpHour(0);
    await useUpHour(1);
    await useUpHour(2);
    await useUpHour(3);
    const id = await queue({ type: 'send-shift-reminder', shiftId, tenantId });
    expect((await runToTheEnd(id)).status).toBe('completed');
    expect(provider.sentTo).toEqual([email]);
    expect((await readJob(id)).attempts).toBe(1);
  });

  it('sends a registration confirmation later', async () => {
    const [registered] = await addEvent(inHours(48));
    if (!registered) throw new Error('fixture: no registration');
    await useUpHour();
    const id = await queue({ ...reminderOf(registered), type: 'send-event-registration-confirmation' });
    expect((await runToTheEnd(id)).status).toBe('completed');
    expect(provider.sentTo).toEqual([registered.email]);
  });

  it('sends the confirmation of a volunteer signup later', async () => {
    await addShift(inHours(10));
    const event = await db
      .selectFrom('volunteer_events')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .executeTakeFirstOrThrow();
    await useUpHour();
    await queue({ type: 'send-form-notifications', eventId: String(event.id), tenantId, email: 'v@example.com' });
    await runDueJobs();
    expect(provider.sentTo).toEqual([`o-${userId}@example.com`]); // the staff alert has its own limit
    moveClockTo(inHours(1));
    await runDueJobs();
    expect(provider.sentTo).toEqual([`o-${userId}@example.com`, 'v@example.com']);
  });

  /** A form whose submitter is thanked and whose staff are not told. */
  async function addForm(): Promise<string> {
    const form = await db
      .insertInto('web_forms')
      .values({
        ...audit(),
        campaign_id: campaignId,
        name: 'Join us',
        slug: `join-${tenantId}`,
        fields: JSON.stringify([]),
        send_confirmation: true,
        send_alert: false,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(form.id);
  }

  it('sends the thank-you email of a web form later', async () => {
    const formId = await addForm();
    await useUpHour();
    await queue({ type: 'send-webform-notifications', formId, tenantId, email: 'f@example.com' });
    await runDueJobs();
    expect(provider.sentTo).toEqual([]);
    moveClockTo(inHours(1));
    await runDueJobs();
    expect(provider.sentTo).toEqual(['f@example.com']);
  });

  it('drops the confirmations of sign-ups and forms while sending is paused, also for later', async () => {
    await addShift(inHours(10));
    const event = await db
      .selectFrom('volunteer_events')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .executeTakeFirstOrThrow();
    const formId = await addForm();
    await db.updateTable('tenants').set({ sending_paused_at: now }).where('id', '=', tenantId).execute();
    await queue({ type: 'send-form-notifications', eventId: String(event.id), tenantId, email: 'v@example.com' });
    await queue({ type: 'send-webform-notifications', formId, tenantId, email: 'f@example.com' });
    await runDueJobs();
    await db.updateTable('tenants').set({ sending_paused_at: null }).where('id', '=', tenantId).execute();
    moveClockTo(inHours(1));
    await runDueJobs();
    expect(provider.sentTo).toEqual([`o-${userId}@example.com`]); // the staff alert is not paused
  });

  it('sends the confirmation of a new subscription later', async () => {
    await useUpHour();
    const id = await queue({
      type: 'send-subscription-confirmation',
      tenantId,
      email: 's@example.com',
      confirmUrl: 'https://example.com/confirm',
    });
    expect((await runToTheEnd(id)).status).toBe('completed');
    expect(provider.sentTo).toEqual(['s@example.com']);
  });

  it('gives up mail with no date of its own after a day', async () => {
    for (let hour = 0; hour <= 25; hour++) await useUpHour(hour);
    const [person] = await addPeople(1);
    const id = await queue({ type: 'send-donor-portal-link', tenant_id: tenantId, email: person?.email });
    const result = await runToTheEnd(id);
    expect(result.status).toBe('completed');
    expect(result.waitedMs).toBeGreaterThan(20 * HOUR_MS);
    expect(result.waitedMs).toBeLessThanOrEqual(24 * HOUR_MS);
    expect(provider.sentTo).toEqual([]);
  });

  describe('a donor asks for the giving-page link (J1:BG-8)', () => {
    const links = async (): Promise<number> =>
      (await db.selectFrom('donor_portal_links').select('id').where('tenant_id', '=', tenantId).execute()).length;
    const ask = async (): Promise<{ status: string; waitedMs: number }> => {
      const [person] = await addPeople(1);
      return runToTheEnd(await queue({ type: 'send-donor-portal-link', tenant_id: tenantId, email: person?.email }));
    };

    it('control: one link is made and sent', async () => {
      expect((await ask()).status).toBe('completed');
      expect({ links: await links(), sent: provider.sentTo.length }).toEqual({ links: 1, sent: 1 });
    });

    it('sends it later, with one link made', async () => {
      await useUpHour(0);
      await useUpHour(1);
      await useUpHour(2);
      await useUpHour(3);
      expect((await ask()).status).toBe('completed');
      expect({ links: await links(), sent: provider.sentTo.length }).toEqual({ links: 1, sent: 1 });
    });

    it('sends a link that staff asked for later too', async () => {
      const [person] = await addPeople(1);
      if (!person) throw new Error('fixture: no person');
      await useUpHour();
      const session = { id: rand(), session_id: hashToken('s1'), status: 'active', ip_address: '127.0.0.1' };
      await db
        .insertInto('sessions')
        .values({ ...session, user_id: userId, tenant_id: tenantId, expires_at: inHours(1) })
        .execute();
      const auth = { tenant_id: tenantId, user_id: userId, session_id: 's1', role: 'owner', campaign_id: null };
      const caller = DonorPortalRouter.createCaller({ auth } as unknown as Parameters<
        typeof DonorPortalRouter.createCaller
      >[0]);
      await caller.sendLink({ personId: person.id });
      await runDueJobs();
      expect(provider.sentTo).toEqual([]);
      moveClockTo(inHours(1));
      await runDueJobs();
      expect(provider.sentTo).toEqual([person.email]);
    });

    it('leaves no link behind when the mail was never sent', async () => {
      provider.answer = 503;
      expect((await ask()).status).toBe('failed');
      expect(await links()).toBe(0);
    });

    it('drops it while sending is paused', async () => {
      await db.updateTable('tenants').set({ sending_paused_at: now }).where('id', '=', tenantId).execute();
      expect((await ask()).status).toBe('completed');
      expect({ links: await links(), sent: provider.sentTo.length }).toEqual({ links: 0, sent: 0 });
    });
  });
});

describe('a mail provider that fails (J1:BG-11)', () => {
  const EIGHT_HOURS_MS = 8 * HOUR_MS;
  const kinds = [
    'send-event-reminder',
    'send-event-registration-confirmation',
    'send-shift-reminder',
    'send-donor-portal-link',
    'send-subscription-confirmation',
  ] as const;

  async function queueKind(type: (typeof kinds)[number], start: Date): Promise<string> {
    if (type === 'send-shift-reminder') {
      const { shiftId } = await addShift(start);
      return queue({ type, shiftId, tenantId });
    }
    const [registered] = await addEvent(start);
    if (!registered) throw new Error('fixture: no registration');
    if (type === 'send-donor-portal-link') return queue({ type, tenant_id: tenantId, email: registered.email });
    if (type === 'send-subscription-confirmation') {
      return queue({ type, tenantId, email: registered.email, confirmUrl: 'https://example.com/c' });
    }
    return queue({ ...reminderOf(registered), type });
  }

  it.each(kinds)('control: %s is sent once when the provider works', async (type) => {
    const id = await queueKind(type, inHours(20));
    expect(await runToTheEnd(id)).toEqual({ status: 'completed', waitedMs: 0 });
    expect(provider.sentTo).toHaveLength(1);
  });

  it.each(kinds)('%s is retried for about eight hours', async (type) => {
    provider.answer = 503;
    const result = await runToTheEnd(await queueKind(type, inHours(20)));
    expect(result.status).toBe('failed');
    expect(result.waitedMs).toBeGreaterThan(EIGHT_HOURS_MS);
  });

  it('treats a time-out like an outage', async () => {
    provider.timesOut = true;
    const result = await runToTheEnd(await queueKind('send-event-reminder', inHours(20)));
    expect(result.waitedMs).toBeGreaterThan(EIGHT_HOURS_MS);
  });

  it('sends the reminder once when the provider works again', async () => {
    provider.answer = 503;
    const id = await queueKind('send-event-reminder', inHours(20));
    await runDueJobs();
    provider.answer = 200;
    expect((await runToTheEnd(id)).status).toBe('completed');
    expect(provider.sentTo).toHaveLength(1);
  });

  it.each(['send-event-reminder', 'send-event-registration-confirmation', 'send-shift-reminder'] as const)(
    '%s is not sent when the provider works again after the start',
    async (type) => {
      provider.answer = 503;
      const id = await queueKind(type, inHours(2));
      await runDueJobs();
      provider.answer = 200;
      moveClockTo(inHours(3));
      expect((await runToTheEnd(id)).status).toBe('completed');
      expect(provider.sentTo).toEqual([]);
    },
  );

  it('does not wait hours to retry a message the provider refuses', async () => {
    provider.answer = 422;
    const result = await runToTheEnd(await queueKind('send-donor-portal-link', inHours(20)));
    expect(result.status).toBe('failed');
    expect(result.waitedMs).toBeLessThan(5 * MINUTE_MS);
  });

  it('keeps the short retries for account mail, whose links and codes expire soon', async () => {
    provider.answer = 503;
    const id = await queue(
      { type: 'send-transactional-email', to: 'a@example.com', tenant_id: tenantId, audience: 'account' },
      OUTSIDE_SERVICE_MAX_ATTEMPTS,
    );
    const result = await runToTheEnd(id);
    expect(result.status).toBe('failed');
    expect(result.waitedMs).toBeGreaterThan(10 * MINUTE_MS);
    expect(result.waitedMs).toBeLessThan(20 * MINUTE_MS);
  });
});

describe('a reminder whose event moved while the job was running', () => {
  /** A save moved the start and queued a reminder for the new time; the old job was running then. */
  async function moveStart(registered: Registered, from: Date, to: Date): Promise<string> {
    const old = await queue({ ...reminderOf(registered), startTime: from.toISOString() });
    await db.updateTable('background_jobs').set({ status: 'processing' }).where('id', '=', old).execute();
    await db
      .updateTable('events')
      .set({ start_time: to, end_time: new Date(to.getTime() + HOUR_MS) })
      .where('tenant_id', '=', tenantId)
      .where('id', '=', registered.eventId)
      .execute();
    await db.transaction().execute((trx) =>
      rescheduleReminders(trx, {
        tenant_id: tenantId,
        event_id: registered.eventId,
        type: 'send-event-reminder',
        start_time: to,
        start_changed: true,
        targets: [{ id: registered.registrationId, person_id: registered.personId }],
      }),
    );
    // The limit was used up, so the worker put the old job back.
    await db.updateTable('background_jobs').set({ status: 'pending' }).where('id', '=', old).execute();
    return old;
  }

  it('is sent once', async () => {
    const [registered] = await addEvent(inHours(10));
    if (!registered) throw new Error('fixture: no registration');
    await moveStart(registered, inHours(10), inHours(12));
    await runDueJobs();
    expect(provider.sentTo).toEqual([registered.email]);
  });

  it('is still sent by the old job when no other reminder was queued', async () => {
    const [registered] = await addEvent(inHours(10));
    if (!registered) throw new Error('fixture: no registration');
    const old = await moveStart(registered, inHours(10), inHours(12));
    await db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).where('id', '!=', old).execute();
    await runDueJobs();
    expect(provider.sentTo).toEqual([registered.email]);
  });
});
