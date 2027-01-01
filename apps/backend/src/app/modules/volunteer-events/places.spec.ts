import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { IAuthKeyPayload } from '@common';
import { BaseRepository } from '../../lib/base.repo';
import { onDomainEvent } from '../../lib/domain-events';
import { VolunteerEventsController } from './controller';

type Db = typeof BaseRepository.dbInstance;

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
// Far ahead, because sign-up closes when an event ends. Fixed, so no result depends on today.
const START = '2099-06-10T18:00:00.000Z';
const END = '2099-06-10T20:00:00.000Z';
/** A day before the start, when the reminder is due. */
const REMINDER_AT = '2099-06-09T18:00:00.000Z';

describe('Places at a volunteer event', () => {
  const controller = new VolunteerEventsController();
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
      .values({ id: tenant_id, name: 'Places at a volunteer event', subscription_plan: 'grassroots' })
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
      'volunteer_shifts',
      'volunteer_events',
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
    (await jobTypes()).filter((j) => j.type === 'send-shift-reminder').map((j) => j.run_at);
  const outcomes = async (attempts: Promise<unknown>[]): Promise<string[]> =>
    (await Promise.allSettled(attempts)).map((r) =>
      r.status === 'fulfilled' ? 'in' : r.reason instanceof Error ? r.reason.message : 'unknown',
    );

  const FULL = 'This shift is full. No spots are left.';

  async function addEvent(capacity: number | null): Promise<{ id: string; slug: string }> {
    const slug = `places-${rand()}`;
    const event = await controller.addEvent(
      { name: 'Canvass', slug, start_time: START, end_time: END, capacity },
      auth,
    );
    return { id: String(event.id), slug };
  }
  const signup = (slug: string, email: string, notes = '') =>
    controller.signupVolunteerPublic(tenant_id, slug, { email, notes }, `place-${tenant_id}-${visitor++}`);
  const add = (event_id: string, person_id: string, extra: { hours_worked?: number } = {}) =>
    controller.signupVolunteer({ event_id, person_id, ...extra }, auth);
  const rows = (event_id: string) =>
    db
      .selectFrom('volunteer_shifts')
      .selectAll()
      .where('tenant_id', '=', tenant_id)
      .where('event_id', '=', event_id)
      .execute();

  it('gives the last places to as many people as there are places, whichever way they come in', async () => {
    const event = await addEvent(3);
    const staffAdded = await Promise.all([addPerson(), addPerson(), addPerson(), addPerson()]);
    const results = await outcomes([
      ...staffAdded.map((person) => add(event.id, person)),
      ...Array.from({ length: 4 }, () => signup(event.slug, `v-${rand()}@example.com`)),
    ]);
    expect(results.filter((r) => r === 'in')).toHaveLength(3);
    expect(results.filter((r) => r === FULL)).toHaveLength(5);
    expect(await rows(event.id)).toHaveLength(3);
  });

  it('signs one person up once when two requests arrive together', async () => {
    const event = await addEvent(null);
    const person = await addPerson();
    const results = await outcomes([add(event.id, person), add(event.id, person)]);
    expect(results.sort()).toEqual(['This person is already signed up for this shift.', 'in']);
    expect(await rows(event.id)).toHaveLength(1);
  });

  it('cannot hold two shifts for one person, whatever writes them', async () => {
    const event = await addEvent(null);
    const person_id = await addPerson();
    const insert = () =>
      db
        .insertInto('volunteer_shifts')
        .values({ tenant_id, event_id: event.id, person_id, ...by })
        .execute();
    await insert();
    await expect(insert()).rejects.toThrow('uq_volunteer_shifts_person');
  });

  it('lets a volunteer who cancelled sign up again, and keeps what was there', async () => {
    const event = await addEvent(1);
    const email = `back-${rand()}@example.com`;
    await signup(event.slug, email, 'Has a car');
    const [first] = await rows(event.id);
    if (!first) throw new Error('expected a shift');
    await controller.updateShift(String(first.id), { status: 'cancelled' }, auth);
    expect(await reminders()).toEqual([]);

    await signup(event.slug, email, 'Evenings only');
    const [again, ...rest] = await rows(event.id);
    expect(rest).toEqual([]);
    expect(again).toMatchObject({ id: first.id, status: 'signed_up', notes: 'Has a car\n\nEvenings only' });
    expect(again?.created_at).toEqual(first.created_at);
    expect(await reminders()).toEqual([REMINDER_AT]);
    await expect(signup(event.slug, email)).rejects.toThrow('You are already signed up');

    const logged = await db
      .selectFrom('user_activity')
      .select('metadata')
      .where('tenant_id', '=', tenant_id)
      .where('entity', '=', 'volunteer_shifts')
      .execute();
    expect(logged.map((l) => l.metadata)).toContainEqual(
      expect.objectContaining({
        signed_up_again: true,
        previous: expect.objectContaining({ status: 'cancelled', notes: 'Has a car' }),
      }),
    );
  });

  it('refuses to bring a cancelled shift back when the event is full, and counts only held places', async () => {
    const event = await addEvent(1);
    const shift = await add(event.id, await addPerson());
    await controller.updateShift(String(shift.id), { status: 'cancelled' }, auth);
    const other = await add(event.id, await addPerson());
    await expect(controller.updateShift(String(shift.id), { status: 'signed_up' }, auth)).rejects.toThrow(FULL);
    // Editing a shift that already holds its place is never refused.
    await controller.updateShift(String(other.id), { status: 'attended', hours_worked: 2 }, auth);

    const { rows: list } = await controller.getAllEvents(auth);
    expect(list.map((e) => Number(e['volunteers_count']))).toEqual([1]);
  });

  it('gives one free place to one of several cancelled shifts that are brought back together', async () => {
    const event = await addEvent(4);
    const people = await Promise.all([addPerson(), addPerson(), addPerson(), addPerson()]);
    const shifts = await Promise.all(people.map((person) => add(event.id, person)));
    for (const shift of shifts) await controller.updateShift(String(shift.id), { status: 'cancelled' }, auth);
    await controller.updateEvent(event.id, { capacity: 1 }, auth);

    const results = await outcomes(
      shifts.map((shift) => controller.updateShift(String(shift.id), { status: 'signed_up' }, auth)),
    );
    expect(results.sort()).toEqual([FULL, FULL, FULL, 'in']);
    expect((await rows(event.id)).map((row) => row.status).sort()).toEqual([
      'cancelled',
      'cancelled',
      'cancelled',
      'signed_up',
    ]);
    expect(await reminders()).toEqual([REMINDER_AT]);
  });

  describe('when the event is edited after reminders went out', () => {
    const inHours = (hours: number) => new Date(Date.now() + hours * 60 * 60 * 1000);
    const markSent = () =>
      db
        .updateTable('background_jobs')
        .set({ status: 'completed' })
        .where('tenant_id', '=', tenant_id)
        .where('status', '=', 'pending')
        .execute();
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

  // S8:OPS-7: the reminder of someone who is wrongly marked as attended had already been sent.
  describe('undoing a wrong "attended"', () => {
    const markAttendedAndUndo = async (starts_in_hours: number, sent = starts_in_hours < 24): Promise<void> => {
      const event = await addEvent(null);
      const start_time = new Date(Date.now() + starts_in_hours * 60 * 60 * 1000);
      const end_time = new Date(start_time.getTime() + 60 * 60 * 1000);
      await controller.updateEvent(event.id, { start_time, end_time }, auth);
      const shift = await add(event.id, await addPerson());
      expect(await reminders()).toHaveLength(1);
      // Inside the last day the worker has normally sent it by now.
      if (sent) {
        await db
          .updateTable('background_jobs')
          .set({ status: 'completed' })
          .where('tenant_id', '=', tenant_id)
          .execute();
      }
      await controller.updateShift(String(shift.id), { status: 'attended' }, auth);
      await controller.updateShift(String(shift.id), { status: 'signed_up' }, auth);
    };

    it('does not send the reminder a second time in the last day', async () => {
      await markAttendedAndUndo(2);
      expect(await reminders()).toEqual([]);
    });

    // J1:BG-1: a reminder over the hourly limit waits, so the last day does not mean that it was sent.
    it('queues the reminder again in the last day when it was still waiting', async () => {
      await markAttendedAndUndo(2, false);
      expect(await reminders()).toHaveLength(1);
    });

    it('queues the reminder again while it is not due yet', async () => {
      await markAttendedAndUndo(48);
      expect(await reminders()).toHaveLength(1);
    });
  });

  // S8:OPS-4
  it('refuses a public sign-up after the event has ended', async () => {
    const event = await addEvent(null);
    const ended = {
      start_time: new Date(Date.now() - 2 * 60 * 60 * 1000),
      end_time: new Date(Date.now() - 60 * 1000),
    };
    await controller.updateEvent(event.id, ended, auth);
    await expect(signup(event.slug, `late-${rand()}@example.com`)).rejects.toThrow(
      'This shift has ended and sign-up is closed.',
    );
    expect(await rows(event.id)).toEqual([]);

    // One that has begun but not ended still takes volunteers.
    await controller.updateEvent(event.id, { end_time: new Date(Date.now() + 60 * 60 * 1000) }, auth);
    await signup(event.slug, `during-${rand()}@example.com`);
    expect(await rows(event.id)).toHaveLength(1);
  });

  // X1:H2: the second insert of the tag failed, and nothing can be read in a failed transaction.
  it('signs up everyone who comes at one moment for different events when the volunteer tag is new', async () => {
    const events = await Promise.all(Array.from({ length: 6 }, () => addEvent(null)));
    const results = await outcomes(events.map((e) => signup(e.slug, `new-${rand()}@example.com`)));
    expect(results).toEqual(events.map(() => 'in'));
    const tags = await db
      .selectFrom('map_peoples_tags')
      .innerJoin('tags', 'tags.id', 'map_peoples_tags.tag_id')
      .select('map_peoples_tags.tag_id')
      .where('map_peoples_tags.tenant_id', '=', tenant_id)
      .where('tags.name', '=', 'volunteer')
      .execute();
    expect(tags).toHaveLength(events.length);
    expect(new Set(tags.map((t) => String(t.tag_id))).size).toBe(1);
  });

  it('refuses the 61st sign-up in an hour from one internet address, also after a restart', async () => {
    // Half past the hour, so that the hour does not end during the test.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date().setMinutes(30) });
    try {
      const event = await addEvent(null);
      const from = async (address: string) =>
        (
          await outcomes([
            controller.signupVolunteerPublic(tenant_id, event.slug, { email: `n-${rand()}@example.com` }, address),
          ])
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

  describe('what the automations and the event history are told', () => {
    const hearAnnouncements = (): string[] => {
      const heard: string[] = [];
      const own = tenant_id;
      // They stay registered until this file ends, and hear only this workspace.
      onDomainEvent('person.created', (e) => {
        if (e.tenantId === own) heard.push(`${e.personId} created by ${e.origin}`);
        return Promise.resolve();
      });
      onDomainEvent('person.tag_added', (e) => {
        if (e.tenantId === own) heard.push(`${e.personId} tagged ${e.tagName}`);
        return Promise.resolve();
      });
      onDomainEvent('volunteer.signed_up', (e) => {
        if (e.tenantId === own) heard.push(`${e.personId} signed up for ${e.eventId}`);
        return Promise.resolve();
      });
      onDomainEvent('volunteer.shift_status_changed', (e) => {
        if (e.tenantId === own) heard.push(`${e.personId} is ${e.status}`);
        return Promise.resolve();
      });
      return heard;
    };

    it('of a public sign-up: the person when they are new, their tags and the sign-up; the team gets an email', async () => {
      const heard = hearAnnouncements();
      const event = await addEvent(null);
      const [contactEmail, newEmail] = [`contact-${rand()}@example.com`, `new-${rand()}@example.com`];
      const contact = await addPerson(contactEmail);
      await signup(event.slug, contactEmail);
      await signup(event.slug, newEmail);
      const visitorId = (await rows(event.id)).map((r) => String(r.person_id)).find((id) => id !== contact);
      const signedUp = (id: string | undefined) => [
        `${id} tagged volunteer`,
        `${id} tagged event: canvass`,
        `${id} signed up for ${event.id}`,
      ];
      expect(heard).toEqual([...signedUp(contact), `${visitorId} created by volunteer_signup`, ...signedUp(visitorId)]);
      const logged = await db
        .selectFrom('user_activity')
        .select('metadata')
        .where('tenant_id', '=', tenant_id)
        .where('entity', '=', 'volunteer_events')
        .where('entity_id', '=', event.id)
        .where('activity', '=', 'signup')
        .orderBy('id')
        .execute();
      expect(logged.map((l) => l.metadata)).toEqual([
        expect.objectContaining({ person_id: contact, email: contactEmail }),
        expect.objectContaining({ person_id: visitorId, email: newEmail }),
      ]);
      const jobs = await db
        .selectFrom('background_jobs')
        .select('payload')
        .where('tenant_id', '=', tenant_id)
        .orderBy('id')
        .execute();
      expect(
        jobs.map((j) => j.payload).filter((p) => (p as { type?: unknown }).type === 'send-form-notifications'),
      ).toEqual([
        expect.objectContaining({ eventId: event.id, email: contactEmail }),
        expect.objectContaining({ eventId: event.id, email: newEmail }),
      ]);
    });

    it('of a shift that staff add and then change: the sign-up, and each new status once', async () => {
      const heard = hearAnnouncements();
      const event = await addEvent(null);
      const person = await addPerson();
      const shift = await add(event.id, person);
      const change = (status: 'attended' | 'no_show', hours_worked?: number) =>
        controller.updateShift(String(shift.id), { status, hours_worked }, auth);
      await change('attended', 2);
      await change('attended', 3);
      await change('no_show');
      expect(heard).toEqual([`${person} signed up for ${event.id}`, `${person} is attended`, `${person} is no_show`]);
    });
  });

  it("takes the waiting reminder of a deleted shift with it, and nobody else's", async () => {
    const event = await addEvent(null);
    const shift = await add(event.id, await addPerson());
    await add(event.id, await addPerson());
    expect(await reminders()).toEqual([REMINDER_AT, REMINDER_AT]);
    await controller.deleteShift(String(shift.id), auth);
    expect(await reminders()).toEqual([REMINDER_AT]);
  });

  it('deletes one shift and leaves the others, of the same event and of another one', async () => {
    const [event, otherEvent] = [await addEvent(null), await addEvent(null)];
    const person = await addPerson();
    const deleted = await add(event.id, person);
    const colleague = await add(event.id, await addPerson());
    const elsewhere = await add(otherEvent.id, person);

    expect(await controller.deleteShift(String(deleted.id), auth)).toBe(true);

    expect((await rows(event.id)).map((row) => String(row.id))).toEqual([String(colleague.id)]);
    expect((await rows(otherEvent.id)).map((row) => String(row.id))).toEqual([String(elsewhere.id)]);
  });

  // C5:FORMS-2: "All Volunteers" and the volunteer pickers go by this status, not by the tag.
  describe('volunteer status after a public sign-up', () => {
    const statusOf = async (email: string): Promise<string | null | undefined> =>
      (
        await db
          .selectFrom('persons')
          .select('volunteer_status')
          .where('tenant_id', '=', tenant_id)
          .where('email', '=', email)
          .executeTakeFirst()
      )?.volunteer_status;

    it('is set for a new person and for a contact who had none', async () => {
      const event = await addEvent(null);
      const [stranger, contact] = [`s-${rand()}@example.com`, `c-${rand()}@example.com`];
      await addPerson(contact);
      await signup(event.slug, stranger);
      await signup(event.slug, contact);
      expect([await statusOf(stranger), await statusOf(contact)]).toEqual(['prospective', 'prospective']);
    });

    it.each(['active', 'inactive', 'former'] as const)('leaves a status of %s as it is', async (volunteer_status) => {
      const event = await addEvent(null);
      const email = `k-${rand()}@example.com`;
      const person = await addPerson(email);
      await db
        .updateTable('persons')
        .set({ volunteer_status })
        .where('tenant_id', '=', tenant_id)
        .where('id', '=', person)
        .execute();
      await signup(event.slug, email);
      expect(await statusOf(email)).toBe(volunteer_status);
    });
  });

  it('does not remind a volunteer again when their shift is saved without a change of status', async () => {
    const event = await addEvent(null);
    const shift = await add(event.id, await addPerson());
    await db.updateTable('background_jobs').set({ status: 'completed' }).where('tenant_id', '=', tenant_id).execute();
    await controller.updateShift(String(shift.id), { status: 'signed_up', notes: 'Brings a van' }, auth);
    expect(await reminders()).toEqual([]);
  });
});
