import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { CheckinOpType } from '../../../../../../libs/common/src';
import { BaseRepository } from '../../lib/base.repo';
import { hashToken } from '../../lib/token-hash';
import { CanvassingController } from '../canvassing/controller';
import { CompanionAccessController } from '../companion-access/controller';
import {
  randomId,
  removeFormWorkspace,
  seedFormWorkspace,
  type FormWorkspace,
} from '../web-forms/test-utils/public-form-workspace';
import { EventsController } from './controller';
import { EventCheckinService } from './services/event-checkin.service';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- fixture rows set only the columns under test
const db = BaseRepository.dbInstance as any;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const TABLES = [
  'turf_assignments',
  'turfs',
  'companion_ops',
  'companion_sessions',
  'companion_volunteers',
  'campaign_join_codes',
  'event_registrations',
  'event_ticket_types',
  'events',
  'background_jobs',
  'user_activity',
  'persons',
];

/**
 * Event check-in in the volunteer companion, through the real access layer: a link made by staff, a
 * volunteer's device session, and the two REST operations (guest list, results).
 */
describe('event check-in for a door volunteer', () => {
  let w: FormWorkspace;
  let eventId: string;
  let code: string;
  let session: string;
  let volunteerId: string;
  const events = new EventsController();
  const access = new CompanionAccessController();
  const service = new EventCheckinService((c, s) => access.resolveEventCheckinAccess(c, s));
  const auth = () => ({ tenant_id: w.tenantId, user_id: w.userId, session_id: 'spec', name: 'Sam Staff' });
  const by = () => ({ tenant_id: w.tenantId, createdby_id: w.userId, updatedby_id: w.userId });

  const addPerson = async (first: string, last: string, extra: Record<string, unknown> = {}): Promise<string> => {
    const id = randomId();
    await db
      .insertInto('persons')
      .values({
        ...by(),
        id,
        campaign_id: w.officeId,
        household_id: w.placeholderId,
        first_name: first,
        last_name: last,
        ...extra,
      })
      .execute();
    return id;
  };

  const addEvent = async (name: string, extra: Record<string, unknown> = {}): Promise<string> => {
    const id = randomId();
    await db
      .insertInto('events')
      .values({
        ...by(),
        id,
        campaign_id: w.officeId,
        name,
        slug: `e-${id}`,
        start_time: new Date(Date.now() - HOUR_MS),
        end_time: new Date(Date.now() + HOUR_MS),
        ...extra,
      })
      .execute();
    return id;
  };

  const addGuest = async (
    event: string,
    first: string,
    last: string,
    extra: Record<string, unknown> = {},
  ): Promise<string> => {
    const person = await addPerson(first, last, {
      email: `${first.toLowerCase()}-${randomId()}@example.com`,
      mobile: '+16135550199',
    });
    const id = randomId();
    await db
      .insertInto('event_registrations')
      .values({ ...by(), id, event_id: event, person_id: person, notes: 'Allergic to peanuts', ...extra })
      .execute();
    return id;
  };

  /** An approved volunteer with a verified device, as `mintApprovedSession` in the canvassing spec makes one. */
  const addVolunteer = async (
    first: string,
    last: string,
    status = 'approved',
  ): Promise<{ id: string; session: string }> => {
    const person = await addPerson(first, last);
    const row = await db
      .insertInto('companion_volunteers')
      .values({ ...by(), person_id: person, status })
      .returning('id')
      .executeTakeFirstOrThrow();
    const id = String(row.id);
    const raw = `spec-session-${randomId()}`;
    await db
      .insertInto('companion_sessions')
      .values({
        tenant_id: w.tenantId,
        volunteer_id: id,
        token_hash: hashToken(raw),
        expires_at: new Date(Date.now() + DAY_MS),
      })
      .execute();
    return { id, session: raw };
  };

  const registration = (id: string) =>
    db
      .selectFrom('event_registrations')
      .selectAll()
      .where('tenant_id', '=', w.tenantId)
      .where('id', '=', id)
      .executeTakeFirstOrThrow();

  const activityOf = (id: string) =>
    db
      .selectFrom('user_activity')
      .selectAll()
      .where('tenant_id', '=', w.tenantId)
      .where('entity', '=', 'event_registrations')
      .where('entity_id', '=', id)
      .orderBy('id', 'asc')
      .execute();

  const op = (type: CheckinOpType['type'], payload: object, extra: object = {}): CheckinOpType =>
    ({ op_id: `op-${randomId()}-${randomId()}`, type, payload, ...extra }) as CheckinOpType;

  const send = async (ops: CheckinOpType[], as: string = session, link: string = code) =>
    (await service.postResults(link, as, ops)).acks;

  beforeEach(async () => {
    w = await seedFormWorkspace();
    eventId = await addEvent('Spring gala');
    code = (await access.createEventCheckinLink(auth(), eventId)).code;
    const volunteer = await addVolunteer('Dana', 'Door');
    session = volunteer.session;
    volunteerId = volunteer.id;
  });

  afterEach(async () => {
    for (const table of TABLES) await db.deleteFrom(table).where('tenant_id', '=', w.tenantId).execute();
    await removeFormWorkspace(w);
  });

  describe('the guest list', () => {
    it('carries names, ticket types and arrival, and no contact detail or note', async () => {
      await addGuest(eventId, 'Amira', 'Hassan');

      const list = await service.getGuestList(code, session);

      expect(list.guests).toHaveLength(1);
      expect(Object.keys(list.guests[0] ?? {}).sort()).toEqual([
        'by_you',
        'checked_in_at',
        'checked_in_by',
        'first_name',
        'last_name',
        'registration_id',
        'status',
        'ticket_type_id',
      ]);
      const sent = JSON.stringify(list);
      expect(sent).not.toContain('@example.com');
      expect(sent).not.toContain('6135550199');
      expect(sent).not.toContain('peanuts');
      expect(list.volunteer_name).toBe('Dana Door');
    });

    it('lists the guests of the link’s event only', async () => {
      await addGuest(eventId, 'Amira', 'Hassan');
      const other = await addEvent('Autumn dinner');
      await addGuest(other, 'Other', 'Guest');

      const list = await service.getGuestList(code, session);

      expect(list.event.name).toBe('Spring gala');
      expect(list.guests.map((g) => g.last_name)).toEqual(['Hassan']);
    });
  });

  describe('checking a guest in', () => {
    it('writes what the staff check-in writes, under the link’s creator and with the volunteer’s name', async () => {
      const byVolunteer = await addGuest(eventId, 'Amira', 'Hassan');
      const byStaff = await addGuest(eventId, 'Ben', 'Okafor');
      const at = new Date(Date.now() - 5 * 60 * 1000).toISOString();

      const acks = await send([op('check_in', { registration_id: byVolunteer }, { recorded_at: at })]);
      await events.checkIn(byStaff, auth());

      expect(acks).toEqual([expect.objectContaining({ status: 'applied', registration_id: byVolunteer })]);
      const row = await registration(byVolunteer);
      expect(row.status).toBe('attended');
      expect(new Date(row.checked_in_at).toISOString()).toBe(at);
      expect(row.checked_in_by_name).toBe('Dana Door');
      expect(String(row.checked_in_by_volunteer_id)).toBe(volunteerId);
      expect((await registration(byStaff)).checked_in_by_name).toBeNull();

      const [fromDoor] = await activityOf(byVolunteer);
      const [fromDesk] = await activityOf(byStaff);
      expect(String(fromDoor.user_id)).toBe(w.userId);
      expect(fromDoor.activity).toBe(fromDesk.activity);
      expect(fromDoor.metadata.via).toBe('via Check-in Companion (Dana Door)');
      expect(Object.keys(fromDoor.metadata).sort()).toEqual([...Object.keys(fromDesk.metadata), 'via'].sort());
      expect(fromDoor.metadata).toMatchObject({ status: 'attended', checked_in_at: at, entity_label: 'Amira Hassan' });
    });

    it('applies a request that is sent twice once', async () => {
      const guest = await addGuest(eventId, 'Amira', 'Hassan');
      const checkIn = op('check_in', { registration_id: guest }, { recorded_at: new Date().toISOString() });

      const [first] = await send([checkIn]);
      const firstTime = (await registration(guest)).checked_in_at;
      const [second] = await send([checkIn]);

      expect(first?.status).toBe('applied');
      expect(second).toMatchObject({ status: 'duplicate', registration_id: guest });
      expect((await registration(guest)).checked_in_at).toEqual(firstTime);
      expect(await activityOf(guest)).toHaveLength(1);
    });

    it('tells a second volunteer who checked the guest in first, and changes nothing', async () => {
      const guest = await addGuest(eventId, 'Amira', 'Hassan');
      const second = await addVolunteer('Riya', 'Second');
      await send([op('check_in', { registration_id: guest })]);
      const before = await registration(guest);

      const [ack] = await send([op('check_in', { registration_id: guest })], second.session);

      expect(ack).toMatchObject({ status: 'applied', already: { by: 'Dana Door' } });
      const after = await registration(guest);
      expect(after.checked_in_at).toEqual(before.checked_in_at);
      expect(after.checked_in_by_name).toBe('Dana Door');
      expect(await activityOf(guest)).toHaveLength(1);
      const list = await service.getGuestList(code, second.session);
      expect(list.guests[0]).toMatchObject({ status: 'attended', checked_in_by: 'Dana Door', by_you: false });
    });

    it('undoes the volunteer’s own check-in and leaves another volunteer’s alone', async () => {
      const guest = await addGuest(eventId, 'Amira', 'Hassan');
      const second = await addVolunteer('Riya', 'Second');
      await send([op('check_in', { registration_id: guest })]);

      const [refused] = await send([op('undo_check_in', { registration_id: guest })], second.session);
      expect(refused?.warning).toMatch(/Someone else checked this guest in/);
      expect((await registration(guest)).status).toBe('attended');

      const [undone] = await send([op('undo_check_in', { registration_id: guest })]);
      expect(undone).toMatchObject({ status: 'applied' });
      const row = await registration(guest);
      expect(row).toMatchObject({ status: 'registered', checked_in_at: null, checked_in_by_name: null });
    });

    it('refuses a guest of another event', async () => {
      const other = await addEvent('Autumn dinner');
      const elsewhere = await addGuest(other, 'Other', 'Guest');

      const [ack] = await send([op('check_in', { registration_id: elsewhere })]);

      expect(ack).toMatchObject({ status: 'rejected' });
      expect(ack?.error).toMatch(/not on this event’s list/);
      expect((await registration(elsewhere)).status).toBe('registered');
    });
  });

  describe('capacity', () => {
    it('refuses a guest who had cancelled when the event is full, unless the volunteer checks them in anyway', async () => {
      await db.updateTable('events').set({ capacity: 1 }).where('id', '=', eventId).execute();
      await addGuest(eventId, 'Amira', 'Hassan');
      const cancelled = await addGuest(eventId, 'Ben', 'Okafor', { status: 'cancelled' });

      const [refused] = await send([op('check_in', { registration_id: cancelled })]);
      expect(refused).toMatchObject({ status: 'rejected', refusal: 'event_full' });
      expect((await registration(cancelled)).status).toBe('cancelled');

      const [anyway] = await send([op('check_in', { registration_id: cancelled, over_capacity: true })]);
      expect(anyway?.status).toBe('applied');
      expect((await registration(cancelled)).status).toBe('attended');
      const [entry] = await activityOf(cancelled);
      expect(entry.metadata.over_capacity).toBe(true);
    });

    it('refuses a walk-in at a full event', async () => {
      await db.updateTable('events').set({ capacity: 1 }).where('id', '=', eventId).execute();
      await addGuest(eventId, 'Amira', 'Hassan');

      const [ack] = await send([op('walk_in', { first_name: 'Wendy', last_name: 'Walker' })]);

      expect(ack).toMatchObject({ status: 'rejected', refusal: 'event_full' });
      const people = await db
        .selectFrom('persons')
        .select('id')
        .where('tenant_id', '=', w.tenantId)
        .where('first_name', '=', 'Wendy')
        .execute();
      expect(people).toHaveLength(0);
    });
  });

  describe('a walk-in', () => {
    it('adds the person and their registration once, however often the request is sent', async () => {
      const walkIn = op('walk_in', { first_name: 'Wendy', last_name: 'Walker', email: 'wendy@example.com' });

      const [first] = await send([walkIn]);
      const [second] = await send([walkIn]);

      expect(first?.status).toBe('applied');
      expect(second).toMatchObject({ status: 'duplicate', registration_id: first?.registration_id });
      const people = await db
        .selectFrom('persons')
        .select(['id', 'campaign_id'])
        .where('tenant_id', '=', w.tenantId)
        .where('email', '=', 'wendy@example.com')
        .execute();
      expect(people).toHaveLength(1);
      const rows = await db
        .selectFrom('event_registrations')
        .selectAll()
        .where('tenant_id', '=', w.tenantId)
        .where('person_id', '=', people[0].id)
        .execute();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ status: 'attended', checked_in_by_name: 'Dana Door' });
      expect(String(rows[0].id)).toBe(first?.registration_id);
      // Standing at the door: no confirmation and no reminder is queued.
      const jobs = await db
        .selectFrom('background_jobs')
        .select('payload')
        .where('tenant_id', '=', w.tenantId)
        .execute();
      const types = jobs.map((j: { payload: { type?: string } }) => String(j.payload.type));
      expect(types.filter((t: string) => t.startsWith('send-event-'))).toEqual([]);
    });

    it('needs only a name', async () => {
      const [ack] = await send([op('walk_in', { first_name: 'Wendy' })]);

      expect(ack?.status).toBe('applied');
      const row = await registration(String(ack?.registration_id));
      expect(row.status).toBe('attended');
    });

    it('uses the person who already has the email address, and leaves their record as it is', async () => {
      const known = await addPerson('Wendell', 'Known', { email: 'known@example.com' });

      const [ack] = await send([op('walk_in', { first_name: 'Wendy', email: 'Known@Example.com' })]);

      expect(ack?.status).toBe('applied');
      expect(String((await registration(String(ack?.registration_id))).person_id)).toBe(known);
      const person = await db.selectFrom('persons').select('first_name').where('id', '=', known).executeTakeFirst();
      expect(person.first_name).toBe('Wendell');
    });

    it('checks in a guest who was on the list after all, on their own registration', async () => {
      const person = await addPerson('Amira', 'Hassan', { email: 'amira@example.com' });
      const listed = randomId();
      await db
        .insertInto('event_registrations')
        .values({ ...by(), id: listed, event_id: eventId, person_id: person })
        .execute();

      const [ack] = await send([op('walk_in', { first_name: 'Amira', email: 'amira@example.com' })]);

      expect(ack).toMatchObject({ status: 'applied', registration_id: listed });
      expect(ack?.warning).toMatch(/already on the guest list/);
      expect((await registration(listed)).status).toBe('attended');
    });
  });

  describe('who gets in', () => {
    it('asks a device without a session to verify, and makes an unapproved volunteer wait', async () => {
      const waiting = await addVolunteer('Wes', 'Waiting', 'verified');

      await expect(service.getGuestList(code, null)).rejects.toMatchObject({ status: 401 });
      await expect(service.getGuestList(code, 'not-a-session')).rejects.toMatchObject({ status: 401 });
      await expect(service.getGuestList(code, waiting.session)).rejects.toMatchObject({ status: 403 });
      await expect(send([op('check_in', { registration_id: '1' })], waiting.session)).rejects.toMatchObject({
        status: 403,
      });
    });

    it('refuses the session of a volunteer of another workspace', async () => {
      const other = await seedFormWorkspace();
      try {
        const person = randomId();
        const theirs = { tenant_id: other.tenantId, createdby_id: other.userId, updatedby_id: other.userId };
        await db
          .insertInto('persons')
          .values({ ...theirs, id: person, campaign_id: other.officeId, household_id: other.placeholderId })
          .execute();
        const stranger = await db
          .insertInto('companion_volunteers')
          .values({ ...theirs, person_id: person, status: 'approved' })
          .returning('id')
          .executeTakeFirstOrThrow();
        const raw = `spec-session-${randomId()}`;
        await db
          .insertInto('companion_sessions')
          .values({
            tenant_id: other.tenantId,
            volunteer_id: stranger.id,
            token_hash: hashToken(raw),
            expires_at: new Date(Date.now() + DAY_MS),
          })
          .execute();

        await expect(service.getGuestList(code, raw)).rejects.toMatchObject({ status: 401 });
      } finally {
        for (const table of ['companion_sessions', 'companion_volunteers', 'persons']) {
          await db.deleteFrom(table).where('tenant_id', '=', other.tenantId).execute();
        }
        await removeFormWorkspace(other);
      }
    });
  });

  describe('when the link ends', () => {
    const endEvent = (agoMs: number) =>
      db
        .updateTable('events')
        .set({ start_time: new Date(Date.now() - agoMs - HOUR_MS), end_time: new Date(Date.now() - agoMs) })
        .where('id', '=', eventId)
        .execute();

    it('still opens 11 hours after the event and is closed 13 hours after it', async () => {
      await addGuest(eventId, 'Amira', 'Hassan');
      await endEvent(11 * HOUR_MS);
      expect((await service.getGuestList(code, session)).guests).toHaveLength(1);

      await endEvent(13 * HOUR_MS);
      await expect(service.getGuestList(code, session)).rejects.toMatchObject({ status: 404 });
      expect(await access.getAccess('join', code, session)).toEqual({ state: 'dead' });
    });

    it('takes a check-in recorded before the end from a phone that had no signal, and no later one', async () => {
      const early = await addGuest(eventId, 'Amira', 'Hassan');
      const late = await addGuest(eventId, 'Ben', 'Okafor');
      await endEvent(13 * HOUR_MS);
      const duringEvent = new Date(Date.now() - 14 * HOUR_MS).toISOString();

      const acks = await send([
        op('check_in', { registration_id: early }, { recorded_at: duringEvent }),
        op('check_in', { registration_id: late }, { recorded_at: new Date().toISOString() }),
      ]);

      expect(acks.map((a) => a.status)).toEqual(['applied', 'rejected']);
      expect(acks[1]?.error).toMatch(/after the check-in link ended/);
      expect((await registration(early)).status).toBe('attended');
      expect((await registration(late)).status).toBe('registered');
    });

    it('takes nothing more a week after the link ended', async () => {
      const guest = await addGuest(eventId, 'Amira', 'Hassan');
      await endEvent(8 * DAY_MS);
      const duringEvent = new Date(Date.now() - 8 * DAY_MS - HOUR_MS).toISOString();

      await expect(
        send([op('check_in', { registration_id: guest }, { recorded_at: duringEvent })]),
      ).rejects.toMatchObject({ status: 404 });
      expect((await registration(guest)).status).toBe('registered');
    });
  });

  describe('the link itself', () => {
    it('stops working at once when staff turn it off, also for a check-in recorded earlier', async () => {
      const guest = await addGuest(eventId, 'Amira', 'Hassan');
      const earlier = new Date(Date.now() - 60 * 1000).toISOString();

      await access.revokeEventCheckinLink(auth(), eventId);

      await expect(service.getGuestList(code, session)).rejects.toMatchObject({ status: 404 });
      await expect(send([op('check_in', { registration_id: guest }, { recorded_at: earlier })])).rejects.toMatchObject({
        status: 404,
      });
      expect((await registration(guest)).status).toBe('registered');
      expect(await access.getAccess('join', code, session)).toEqual({ state: 'dead' });
      expect(await access.getEventCheckinLink(auth(), eventId)).toBeNull();
    });

    // Q13: archiving a campaign ends its volunteers' access, and creating a link there is refused.
    it('stops working while the event’s campaign is archived, and works again once it is unarchived', async () => {
      const guest = await addGuest(eventId, 'Amira', 'Hassan');
      const setStatus = (status: string) =>
        db
          .updateTable('campaigns')
          .set({ status })
          .where('tenant_id', '=', w.tenantId)
          .where('id', '=', w.officeId)
          .execute();
      const before = (await db
        .selectFrom('campaigns')
        .select('status')
        .where('id', '=', w.officeId)
        .executeTakeFirstOrThrow()) as { status: string };

      await setStatus('archived');

      await expect(service.getGuestList(code, session)).rejects.toMatchObject({
        status: 404,
        message: 'This check-in link is not active. Ask your organizer for a new one.',
      });
      await expect(send([op('check_in', { registration_id: guest })])).rejects.toMatchObject({ status: 404 });
      expect((await registration(guest)).status).toBe('registered');
      // A device nobody verified is still asked who it is, not told about the campaign.
      await expect(service.getGuestList(code, null)).rejects.toMatchObject({ status: 401 });

      await setStatus(before.status);
      expect((await service.getGuestList(code, session)).guests).toHaveLength(1);
    });

    it('stops working when the Campaign add-on ends, and works again once it is bought again', async () => {
      const guest = await addGuest(eventId, 'Amira', 'Hassan');
      const setPlan = (subscription_plan: string, campaign_addon_status: string | null) =>
        db
          .updateTable('tenants')
          .set({ subscription_plan, campaign_addon_status, demo_mode_at: null })
          .where('id', '=', w.tenantId)
          .execute();

      await setPlan('movement', null);

      await expect(service.getGuestList(code, session)).rejects.toMatchObject({
        status: 404,
        message: 'This check-in link is not active. Ask your organizer for a new one.',
      });
      await expect(send([op('check_in', { registration_id: guest })])).rejects.toMatchObject({ status: 404 });
      expect((await registration(guest)).status).toBe('registered');

      await setPlan('movement', 'active');
      expect((await service.getGuestList(code, session)).guests).toHaveLength(1);
    });

    it('is one per event, and a new one replaces a link that was turned off', async () => {
      const again = await access.createEventCheckinLink(auth(), eventId);
      expect(again.code).toBe(code);

      await access.revokeEventCheckinLink(auth(), eventId);
      const replacement = await access.createEventCheckinLink(auth(), eventId);

      expect(replacement.code).not.toBe(code);
      expect(replacement.url).toMatch(new RegExp(`/c/${replacement.code}$`));
      await expect(service.getGuestList(code, session)).rejects.toMatchObject({ status: 404 });
      expect((await service.getGuestList(replacement.code, session)).event.id).toBe(eventId);
    });

    it('is not a join link staff can list, replace or edit on the Volunteer access page', async () => {
      const row = await db
        .selectFrom('campaign_join_codes')
        .select('id')
        .where('tenant_id', '=', w.tenantId)
        .where('code', '=', code)
        .executeTakeFirstOrThrow();

      expect(await access.getJoinCodes(auth(), w.officeId)).toEqual([]);
      await expect(access.rotateJoinCode(auth(), String(row.id))).rejects.toMatchObject({ status: 404 });
      await expect(access.updateJoinCode(auth(), String(row.id), { label: 'x' })).rejects.toMatchObject({
        status: 404,
      });
    });

    it('is deleted with its event', async () => {
      const gone = await addEvent('Cancelled picnic');
      const link = await access.createEventCheckinLink(auth(), gone);

      await db.deleteFrom('events').where('tenant_id', '=', w.tenantId).where('id', '=', gone).execute();

      const left = await db.selectFrom('campaign_join_codes').select('id').where('code', '=', link.code).execute();
      expect(left).toEqual([]);
      await expect(service.getGuestList(link.code, session)).rejects.toMatchObject({ status: 404 });
    });

    it('lets an approved volunteer in without a second approval, and sends the app to the check-in page', async () => {
      expect((await access.getAccess('join', code, session)).state).toBe('ready');
      expect(await access.attachJoinCode(code, session)).toEqual({ turf_id: null, checkin: true });
      expect((await access.getAccess('join', code, null)).joiningLabel).toBe('Check-in for Spring gala');
    });

    it('gives somebody who signed up at the door no turf to browse', async () => {
      const row = await db
        .selectFrom('campaign_join_codes')
        .select('id')
        .where('code', '=', code)
        .executeTakeFirstOrThrow();
      await db
        .updateTable('companion_volunteers')
        .set({ join_code_id: row.id })
        .where('id', '=', volunteerId)
        .execute();

      expect((await access.resolveSession(session)).joined_for_event).toBe(true);
    });

    // P2-1: the link is deleted with its event, and the volunteer's record still points at it. A link
    // that cannot be read must not count as "came in without a link", which opens every campaign.
    it('gives them no turf to browse or claim after the event is deleted', async () => {
      const canvassing = new CanvassingController();
      const turf = (await canvassing.addTurf(auth(), { name: 'Elm Street', campaign_id: w.officeId })).id;
      await db.updateTable('turfs').set({ status: 'active' }).where('tenant_id', '=', w.tenantId).execute();
      const row = await db
        .selectFrom('campaign_join_codes')
        .select('id')
        .where('code', '=', code)
        .executeTakeFirstOrThrow();
      await db
        .updateTable('companion_volunteers')
        .set({ join_code_id: row.id })
        .where('id', '=', volunteerId)
        .execute();
      const offered = async (as: string): Promise<string[]> =>
        (await canvassing.getMyTurfs(as)).available.map((t) => t.turf_id);
      // Control: the turf is one that a volunteer who came in without a link is offered.
      const roamer = await addVolunteer('Riya', 'Roamer');
      expect(await offered(roamer.session)).toEqual([turf]);
      expect(await offered(session)).toEqual([]);

      await db.deleteFrom('events').where('tenant_id', '=', w.tenantId).where('id', '=', eventId).execute();

      const left = await db.selectFrom('campaign_join_codes').select('id').where('code', '=', code).execute();
      expect(left).toEqual([]);
      expect(await access.resolveSession(session)).toMatchObject({ joined_for_event: false, join_link_gone: true });
      const choices = await canvassing.getMyTurfs(session);
      expect([choices.mine, choices.available]).toEqual([[], []]);
      await expect(canvassing.claimTurf(session, turf)).rejects.toMatchObject({ status: 403 });
      await expect(canvassing.getCompanionTurfBySession(session, turf)).rejects.toMatchObject({ status: 404 });
      const assignments = await db
        .selectFrom('turf_assignments')
        .select('id')
        .where('tenant_id', '=', w.tenantId)
        .where('turf_id', '=', turf)
        .execute();
      expect(assignments).toEqual([]);
    });
  });
});
