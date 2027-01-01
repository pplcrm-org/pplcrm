import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { IAuthKeyPayload } from '@common';
import { BaseRepository } from '../../lib/base.repo';
import { EventsController } from './controller';

type Db = typeof BaseRepository.dbInstance;

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
// Far ahead, because sign-up closes when an event ends. Fixed, so no result depends on today.
const START = '2099-06-10T18:00:00.000Z';
const END = '2099-06-10T20:00:00.000Z';
/** A day before the start, when the reminder is due. */
const REMINDER_AT = '2099-06-09T18:00:00.000Z';

describe('Seats at an event', () => {
  const controller = new EventsController();
  const db: Db = BaseRepository.dbInstance;
  let tenant_id: string;
  let auth: IAuthKeyPayload;
  let by: { createdby_id: string; updatedby_id: string };
  let household_id: string;
  let visitor = 0;

  beforeEach(async () => {
    tenant_id = rand();
    const user = rand();
    household_id = rand();
    const campaign_id = rand();
    by = { createdby_id: user, updatedby_id: user };
    auth = { tenant_id, user_id: user, name: 'T U', session_id: 'sess' };
    await db
      .insertInto('tenants')
      .values({ id: tenant_id, name: 'Seats at an event', subscription_plan: 'grassroots' })
      .execute();
    await db
      .insertInto('authusers')
      .values({
        id: user,
        tenant_id,
        email: `seat-${user}@example.com`,
        password: 'x',
        first_name: 'T',
        last_name: 'U',
        verified: true,
        ...by,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ id: campaign_id, tenant_id, admin_id: user, name: 'C', ...by })
      .execute();
    await db
      .insertInto('households')
      .values({ id: household_id, tenant_id, campaign_id, ...by })
      .execute();
    await db
      .updateTable('tenants')
      .set({ admin_id: user, createdby_id: user, placeholder_household_id: household_id })
      .where('id', '=', tenant_id)
      .execute();
  });

  afterEach(async () => {
    await db
      .updateTable('tenants')
      .set({ admin_id: null, createdby_id: null, placeholder_household_id: null })
      .where('id', '=', tenant_id)
      .execute();
    const tables = [
      'event_registrations',
      'event_ticket_types',
      'events',
      'background_jobs',
      'user_activity',
      'map_peoples_tags',
      'tags',
      'persons',
      'households',
      'campaigns',
      'authusers',
    ] as const;
    for (const table of tables) await db.deleteFrom(table).where('tenant_id', '=', tenant_id).execute();
    await db.deleteFrom('tenants').where('id', '=', tenant_id).execute();
  });

  async function addPerson(email = `p-${rand()}@example.com`): Promise<string> {
    const person = await db
      .insertInto('persons')
      .values({ id: rand(), tenant_id, household_id, first_name: 'P', email, ...by })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(person.id);
  }

  async function jobTypes(): Promise<{ type: string; run_at: string }[]> {
    const jobs = await db
      .selectFrom('background_jobs')
      .select(['payload', 'run_at'])
      .where('tenant_id', '=', tenant_id)
      .where('status', '=', 'pending')
      .orderBy('id')
      .execute();
    return jobs.map((j) => ({
      type: String((j.payload as { type?: unknown }).type),
      run_at: new Date(j.run_at).toISOString(),
    }));
  }
  const reminders = async (): Promise<string[]> =>
    (await jobTypes()).filter((j) => j.type === 'send-event-reminder').map((j) => j.run_at);
  const outcomes = async (attempts: Promise<unknown>[]): Promise<string[]> =>
    (await Promise.allSettled(attempts)).map((r) =>
      r.status === 'fulfilled' ? 'in' : r.reason instanceof Error ? r.reason.message : 'unknown',
    );

  const FULL = 'This event is at full capacity.';

  async function addEvent(capacity: number | null): Promise<{ id: string; slug: string }> {
    const slug = `seats-${rand()}`;
    const event = await controller.addEvent(
      { name: 'Rally', slug, start_time: START, end_time: END, capacity, is_published: true },
      auth,
    );
    return { id: String(event.id), slug };
  }
  const rsvp = (slug: string, email: string, notes = '') =>
    controller.rsvpPublic(tenant_id, slug, { email, notes }, `seat-${tenant_id}-${visitor++}`);
  const add = (event_id: string, person_id: string, extra: Record<string, unknown> = {}) =>
    controller.addRegistration({ event_id, person_id, ...extra }, auth);
  const addTicket = async (event_id: string, capacity: number | null): Promise<string> => {
    const ticket = await controller.addTicketType({ event_id, name: 'T', price_cents: 500, capacity }, auth);
    return String(ticket?.id);
  };
  const rows = (event_id: string) =>
    db
      .selectFrom('event_registrations')
      .selectAll()
      .where('tenant_id', '=', tenant_id)
      .where('event_id', '=', event_id)
      .execute();
  const seats = async (event_id: string): Promise<number> =>
    (await rows(event_id)).filter((r) => r.status !== 'cancelled').length;

  it('gives the last seats to as many people as there are seats, whichever way they come in', async () => {
    const event = await addEvent(3);
    const staffAdded = await Promise.all([addPerson(), addPerson(), addPerson(), addPerson()]);
    const results = await outcomes([
      ...staffAdded.map((person) => add(event.id, person)),
      ...Array.from({ length: 4 }, () => rsvp(event.slug, `v-${rand()}@example.com`)),
    ]);
    expect(results.filter((r) => r === 'in')).toHaveLength(3);
    expect(results.filter((r) => r === FULL)).toHaveLength(5);
    expect(await seats(event.id)).toBe(3);
  });

  it('gives the last ticket of a type to one person', async () => {
    const event = await addEvent(null);
    const ticket_type_id = await addTicket(event.id, 1);
    const people = await Promise.all([addPerson(), addPerson(), addPerson()]);
    const results = await outcomes(people.map((person) => add(event.id, person, { ticket_type_id })));
    expect(results.filter((r) => r === 'in')).toHaveLength(1);
    expect(results.filter((r) => r === 'This ticket type is sold out.')).toHaveLength(2);
  });

  it('registers one person once when the form is sent twice at the same time', async () => {
    const event = await addEvent(null);
    const email = `twice-${rand()}@example.com`;
    const results = await outcomes([rsvp(event.slug, email), rsvp(event.slug, email)]);
    expect(results.sort()).toEqual(['You are already registered for this event.', 'in'].sort());
    const people = await db.selectFrom('persons').select('id').where('tenant_id', '=', tenant_id).execute();
    expect(people).toHaveLength(1);
  });

  it('tells someone who is already coming that they are, not that the event is full', async () => {
    const event = await addEvent(1);
    const email = `first-${rand()}@example.com`;
    await rsvp(event.slug, email);
    await expect(rsvp(event.slug, email)).rejects.toThrow('You are already registered');
    await expect(rsvp(event.slug, `late-${rand()}@example.com`)).rejects.toThrow(FULL);
    // The refused visitor leaves nothing behind.
    expect(await db.selectFrom('persons').select('id').where('tenant_id', '=', tenant_id).execute()).toHaveLength(1);
  });

  it('lets a person who cancelled register again from the form, and keeps what was there', async () => {
    const event = await addEvent(1);
    const email = `back-${rand()}@example.com`;
    await rsvp(event.slug, email, 'Needs a ramp');
    const [first] = await rows(event.id);
    if (!first) throw new Error('expected a registration');
    await controller.updateRegistration(String(first.id), { status: 'cancelled' }, auth);
    expect(await seats(event.id)).toBe(0);
    expect(await reminders()).toEqual([]);

    await rsvp(event.slug, email, 'Bringing a friend');
    const [again, ...rest] = await rows(event.id);
    expect(rest).toEqual([]);
    expect(again).toMatchObject({ id: first.id, status: 'registered', notes: 'Needs a ramp\n\nBringing a friend' });
    expect(again?.created_at).toEqual(first.created_at);
    expect(await seats(event.id)).toBe(1);
    // One confirmation and one reminder are waiting, not the old ones beside the new ones.
    expect((await jobTypes()).map((j) => j.type).sort()).toEqual([
      'send-event-registration-confirmation',
      'send-event-reminder',
    ]);
    expect(await reminders()).toEqual([REMINDER_AT]);

    const logged = await db
      .selectFrom('user_activity')
      .select('metadata')
      .where('tenant_id', '=', tenant_id)
      .where('entity_id', '=', String(first.id))
      .where('entity', '=', 'event_registrations')
      .execute();
    expect(logged.map((l) => l.metadata)).toContainEqual(
      expect.objectContaining({
        registered_again: true,
        previous: expect.objectContaining({ status: 'cancelled', notes: 'Needs a ramp' }),
      }),
    );
  });

  it('refuses the 61st sign-up in an hour from one internet address, also after a restart', async () => {
    // Half past the hour, so that the hour does not end during the test.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date().setMinutes(30) });
    try {
      const event = await addEvent(null);
      const from = async (address: string) =>
        (
          await outcomes([controller.rsvpPublic(tenant_id, event.slug, { email: `n-${rand()}@example.com` }, address)])
        )[0];
      const busy = `busy-${tenant_id}`;
      expect(await from(busy)).toBe('in');
      // The count is a row in the database. 60 is the most that are accepted in an hour.
      const counted = await db
        .updateTable('rate_limits')
        .set({ count: 59 })
        .where('key', 'like', `%${tenant_id}:${busy}`)
        .executeTakeFirstOrThrow();
      expect(Number(counted.numUpdatedRows)).toBe(1);
      expect(await from(busy)).toBe('in');
      expect(await from(busy)).toMatch(/Too many registrations came from this internet connection/);
      expect(await rows(event.id)).toHaveLength(2);
      expect(await from(`calm-${tenant_id}`)).toBe('in');
    } finally {
      vi.useRealTimers();
      await db.deleteFrom('rate_limits').where('key', 'like', `%${tenant_id}:%`).execute();
    }
  });

  it("takes the waiting reminder of a deleted registration with it, and nobody else's", async () => {
    const event = await addEvent(null);
    const registration = await add(event.id, await addPerson());
    await add(event.id, await addPerson());
    expect(await reminders()).toEqual([REMINDER_AT, REMINDER_AT]);
    await controller.deleteRegistration(String(registration.id), auth);
    expect(await reminders()).toEqual([REMINDER_AT]);
  });

  it('deletes one registration and leaves the others, of the same event and of another one', async () => {
    const [event, otherEvent] = [await addEvent(null), await addEvent(null)];
    const person = await addPerson();
    const deleted = await add(event.id, person);
    const colleague = await add(event.id, await addPerson());
    const elsewhere = await add(otherEvent.id, person);

    expect(await controller.deleteRegistration(String(deleted.id), auth)).toBe(true);

    expect((await rows(event.id)).map((row) => String(row.id))).toEqual([String(colleague.id)]);
    expect((await rows(otherEvent.id)).map((row) => String(row.id))).toEqual([String(elsewhere.id)]);
  });

  it('takes a seat for a returning person like anyone else, with the ticket they choose now', async () => {
    const event = await addEvent(1);
    const [oldTicket, newTicket] = [await addTicket(event.id, null), await addTicket(event.id, 1)];
    const [returning, other] = [await addPerson(), await addPerson()];
    const registration = await add(event.id, returning, { ticket_type_id: oldTicket });
    await controller.checkIn(String(registration.id), auth);
    await controller.updateRegistration(String(registration.id), { status: 'cancelled' }, auth);
    const taken = await add(event.id, other);
    await expect(add(event.id, returning)).rejects.toThrow(FULL);

    await controller.updateRegistration(String(taken.id), { status: 'cancelled' }, auth);
    const again = await add(event.id, returning, { ticket_type_id: newTicket });
    expect(again).toMatchObject({ id: registration.id, status: 'registered', checked_in_at: null });
    expect(String(again.ticket_type_id)).toBe(newTicket);
  });

  it('refuses to bring a cancelled registration back, by status or check-in, when the event is full', async () => {
    const event = await addEvent(1);
    const registration = await add(event.id, await addPerson());
    const id = String(registration.id);
    await controller.updateRegistration(id, { status: 'cancelled' }, auth);
    const other = await add(event.id, await addPerson());

    await expect(controller.updateRegistration(id, { status: 'registered' }, auth)).rejects.toThrow(FULL);
    await expect(controller.checkIn(id, auth)).rejects.toThrow(FULL);
    expect(await seats(event.id)).toBe(1);

    await controller.updateRegistration(String(other.id), { status: 'cancelled' }, auth);
    expect(await controller.updateRegistration(id, { status: 'registered' }, auth)).toMatchObject({
      status: 'registered',
    });
    expect(await reminders()).toEqual([REMINDER_AT]);
  });

  it('lets staff check in someone who had cancelled although the event and their ticket are full', async () => {
    const event = await addEvent(1);
    const ticket_type_id = await addTicket(event.id, 1);
    const registration = await add(event.id, await addPerson(), { ticket_type_id });
    const id = String(registration.id);
    await controller.updateRegistration(id, { status: 'cancelled' }, auth);
    await add(event.id, await addPerson(), { ticket_type_id });
    await expect(controller.checkIn(id, auth)).rejects.toMatchObject({ code: 'CONFLICT', message: FULL });

    const checkedIn = await controller.checkIn(id, auth, { over_capacity: true });

    expect(checkedIn).toMatchObject({ status: 'attended', checked_in_at: expect.any(Date) });
    expect(String(checkedIn?.ticket_type_id)).toBe(ticket_type_id);
    expect(await seats(event.id)).toBe(2);
    // Nobody else gets in because of it.
    await expect(add(event.id, await addPerson())).rejects.toThrow(FULL);
    const logged = await db
      .selectFrom('user_activity')
      .select('metadata')
      .where('tenant_id', '=', tenant_id)
      .where('entity_id', '=', id)
      .execute();
    expect(logged.map((l) => l.metadata)).toContainEqual(expect.objectContaining({ over_capacity: true }));
  });

  it('logs who was registered, checked in and removed, and for which event', async () => {
    const event = await addEvent(null);
    const person_id = await addPerson();
    await db
      .updateTable('persons')
      .set({ first_name: 'Wanda', last_name: 'Vole' })
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', person_id)
      .execute();
    const id = String((await add(event.id, person_id)).id);
    await controller.checkIn(id, auth);
    expect(await controller.deleteRegistration(id, auth)).toBe(true);

    const logged = await db
      .selectFrom('user_activity')
      .select(['activity', 'metadata'])
      .where('tenant_id', '=', tenant_id)
      .where('entity', '=', 'event_registrations')
      .where('entity_id', '=', id)
      .orderBy('id')
      .execute();

    expect(logged.map((entry) => entry.activity)).toEqual(['assign', 'update', 'delete']);
    const { name: event_name } = await db
      .selectFrom('events')
      .select('name')
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', event.id)
      .executeTakeFirstOrThrow();
    for (const { metadata } of logged) {
      expect(metadata).toMatchObject({ person_id, event_id: String(event.id), entity_label: 'Wanda Vole', event_name });
    }
  });

  it('refuses a change to a ticket that is sold out or belongs to another event', async () => {
    const event = await addEvent(null);
    const other = await addEvent(null);
    const soldOut = await addTicket(event.id, 1);
    const elsewhere = await addTicket(other.id, null);
    await add(event.id, await addPerson(), { ticket_type_id: soldOut });
    const registration = await add(event.id, await addPerson());
    const change = (ticket_type_id: string) =>
      controller.updateRegistration(String(registration.id), { ticket_type_id }, auth);
    await expect(change(soldOut)).rejects.toThrow('sold out');
    await expect(change(elsewhere)).rejects.toThrow('does not belong to this event');
    await expect(add(event.id, await addPerson(), { ticket_type_id: elsewhere })).rejects.toThrow('does not belong');
  });

  it('waits for an edit of the capacity that is already under way', async () => {
    const event = await addEvent(1);
    await add(event.id, await addPerson());
    const person = await addPerson();
    const { attempt } = await db.transaction().execute(async (trx) => {
      await trx
        .updateTable('events')
        .set({ capacity: 2 })
        .where('tenant_id', '=', tenant_id)
        .where('id', '=', event.id)
        .execute();
      // Started while the edit is uncommitted; wrapped so that the transaction does not await it.
      return { attempt: add(event.id, person) };
    });
    expect(await attempt).toMatchObject({ status: 'registered' });
  });

  const inHours = (hours: number) => new Date(Date.now() + hours * 60 * 60 * 1000);
  const markSent = () =>
    db
      .updateTable('background_jobs')
      .set({ status: 'completed' })
      .where('tenant_id', '=', tenant_id)
      .where('status', '=', 'pending')
      .execute();

  // accounts-public-7: only a cancelled registration got its reminder back.
  describe('when a wrong "Attended" or "No Show" is set back to "Registered"', () => {
    const back = (id: string) => controller.updateRegistration(id, { status: 'registered' }, auth);

    it('clears the check-in time and queues the reminder again', async () => {
      const event = await addEvent(null);
      const id = String((await add(event.id, await addPerson())).id);
      await controller.checkIn(id, auth);
      expect(await reminders()).toEqual([]);
      expect(await back(id)).toMatchObject({ status: 'registered', checked_in_at: null });
      expect(await reminders()).toEqual([REMINDER_AT]);

      await controller.updateRegistration(id, { status: 'no_show' }, auth);
      expect(await reminders()).toEqual([]);
      await back(id);
      expect(await reminders()).toEqual([REMINDER_AT]);
      // Saving the status it already has changes nothing.
      await markSent();
      await back(id);
      expect(await reminders()).toEqual([]);
    });

    // J1:BG-1: a reminder over the hourly limit waits, so the last day does not mean that it was sent.
    it('queues the reminder again in the last day, when the first was still waiting', async () => {
      const event = await addEvent(null);
      await controller.updateEvent(event.id, { start_time: inHours(3), end_time: inHours(5) }, auth);
      const id = String((await add(event.id, await addPerson())).id);

      await controller.checkIn(id, auth);
      expect(await reminders()).toEqual([]);
      await back(id);
      expect(await reminders()).toHaveLength(1);
    });

    it('sends no second reminder in the last day, when the first has gone out', async () => {
      const event = await addEvent(null);
      await controller.updateEvent(event.id, { start_time: inHours(3), end_time: inHours(5) }, auth);
      const id = String((await add(event.id, await addPerson())).id);
      expect(await reminders()).toHaveLength(1);
      await markSent();

      await controller.checkIn(id, auth);
      await back(id);
      expect(await reminders()).toEqual([]);
    });
  });

  describe('when the event is edited after reminders went out', () => {
    /** An event that starts in 10 hours, whose one person has already been reminded. */
    const remindedEvent = async () => {
      const event = await addEvent(null);
      const start_time = inHours(10);
      await controller.updateEvent(event.id, { start_time, end_time: inHours(12), send_reminder: true }, auth);
      await add(event.id, await addPerson());
      expect(await reminders()).toHaveLength(1);
      await markSent();
      return { ...event, start_time };
    };

    it('sends nothing again when the start time stays the same', async () => {
      const event = await remindedEvent();
      await controller.updateEvent(event.id, { start_time: event.start_time, send_reminder: true }, auth);
      expect(await reminders()).toEqual([]);
      // Nor after reminders are switched off and on again.
      await controller.updateEvent(event.id, { send_reminder: false }, auth);
      await controller.updateEvent(event.id, { send_reminder: true }, auth);
      expect(await reminders()).toEqual([]);
    });

    it('still reminds someone who joins afterwards, once', async () => {
      const event = await remindedEvent();
      await add(event.id, await addPerson());
      await controller.updateEvent(event.id, { start_time: event.start_time, send_reminder: true }, auth);
      expect(await reminders()).toHaveLength(1);
    });

    it('reminds everyone of a new start time', async () => {
      const event = await remindedEvent();
      await controller.updateEvent(event.id, { start_time: inHours(9), send_reminder: true }, auth);
      expect(await reminders()).toHaveLength(1);
    });

    it('moves the waiting reminder when the start time moves', async () => {
      const event = await addEvent(null);
      await add(event.id, await addPerson());
      const start_time = new Date('2099-06-12T18:00:00.000Z');
      await controller.updateEvent(event.id, { start_time, end_time: new Date('2099-06-12T20:00:00.000Z') }, auth);
      expect(await reminders()).toEqual(['2099-06-11T18:00:00.000Z']);
    });
  });
});
