import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CompanionOpAck, IAuthKeyPayload } from '../../../../../../libs/common/src';
import { EmailOptOutsRepo } from '../../lib/email-opt-outs.repo';
import { WebFormsController } from '../web-forms/controller';
import { BaseRepository } from '../../lib/base.repo';
import { clearDomainEventSubscribers, onDomainEvent } from '../../lib/domain-events';
import { trackRequestScope } from '../../lib/request-scope';
import { runWithTenant } from '../../lib/tenant-context';
import { hashToken } from '../../lib/token-hash';
import { UserActivityRepo } from '../../lib/user-activity.repo';
import { logger } from '../../logger';
import { ActivityController } from '../activity/controller';
import { CampaignsRouter } from '../campaigns/trpc.router';
import { DeliveriesController } from '../deliveries/controller';
import { HouseholdsRouter } from '../households/trpc.router';
import { PersonsRepo } from '../persons/repositories/persons.repo';
import { PersonsRouter } from '../persons/trpc.router';
import { CanvassingController } from './controller';
import canvassPublicRoute from './routes/canvass-public.route';

/**
 * What an answer given at a door changes in the CRM, and what it must leave alone. The same fields are
 * written from the phone (public results route) and by staff (tRPC), then read back.
 *
 * Rows are committed (one transaction per op), scoped to one random tenant and deleted at the end.
 * Every test gets its own door with two residents.
 */
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
const db = BaseRepository.dbInstance;
const HOUR_MS = 60 * 60 * 1000;
const CLEANUP_TIMEOUT_MS = 180_000;
const hoursAgo = (hours: number): string => new Date(Date.now() - hours * HOUR_MS).toISOString();

interface Seed {
  tenantId: string;
  userId: string;
  campaignId: string;
  turfId: string;
  volunteerId: string;
  companionVolunteerId: string;
  session: string;
  staffSession: string;
  auth: IAuthKeyPayload;
}

interface Door {
  doorId: string;
  personId: string;
  housemateId: string;
}

async function openSession(tenantId: string, companionVolunteerId: string): Promise<string> {
  const session = `door-answers-${rand()}`;
  await db
    .insertInto('companion_sessions')
    .values({
      tenant_id: tenantId,
      volunteer_id: companionVolunteerId,
      token_hash: hashToken(session),
      expires_at: new Date(Date.now() + 24 * HOUR_MS),
    })
    .execute();
  return session;
}

async function seed(controller: CanvassingController): Promise<Seed> {
  const [tenantId, userId, campaignId, volunteerHomeId, volunteerId] = [rand(), rand(), rand(), rand(), rand()];
  const by = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
  await db
    .insertInto('tenants')
    .values({ id: tenantId, name: 'Field', subscription_plan: 'movement', campaign_addon_status: 'active' })
    .execute();
  await db
    .insertInto('authusers')
    .values({
      ...by,
      id: userId,
      email: `field-${userId}@example.com`,
      password: 'x',
      first_name: 'Field',
      last_name: 'Owner',
      verified: true,
      role: 'owner',
    })
    .execute();
  await db
    .insertInto('campaigns')
    .values({ ...by, id: campaignId, admin_id: userId, name: 'Office', kind: 'office' })
    .execute();
  await db.updateTable('tenants').set({ admin_id: userId, createdby_id: userId }).where('id', '=', tenantId).execute();
  await db
    .insertInto('households')
    .values({ ...by, id: volunteerHomeId, campaign_id: campaignId })
    .execute();
  await db
    .insertInto('persons')
    .values({ ...by, id: volunteerId, household_id: volunteerHomeId, first_name: 'Sam', last_name: 'Volunteer' })
    .execute();

  const auth: IAuthKeyPayload = { tenant_id: tenantId, user_id: userId, name: 'Field Owner', session_id: 'sess' };
  const turf = await controller.addTurf(auth, { name: 'Elm Street', campaign_id: campaignId });
  await controller.assignTurf(auth, { turf_id: turf.id, team_id: null, volunteer_person_id: volunteerId });
  const volunteer = await db
    .insertInto('companion_volunteers')
    .values({ ...by, person_id: volunteerId, status: 'approved' })
    .onConflict((oc) => oc.columns(['tenant_id', 'person_id']).doUpdateSet({ status: 'approved' }))
    .returning('id')
    .executeTakeFirstOrThrow();
  const session = await openSession(tenantId, String(volunteer.id));
  const staffSession = `door-answers-staff-${rand()}`;
  await db
    .insertInto('sessions')
    .values({
      id: rand(),
      session_id: hashToken(staffSession),
      user_id: userId,
      tenant_id: tenantId,
      ip_address: '127.0.0.1',
      status: 'active',
      expires_at: new Date(Date.now() + 24 * HOUR_MS),
    })
    .execute();
  return {
    tenantId,
    userId,
    campaignId,
    turfId: turf.id,
    volunteerId,
    companionVolunteerId: String(volunteer.id),
    session,
    staffSession,
    auth,
  };
}

/** A door with two residents. On the turf already, or located on the map and not in any turf yet. */
async function addDoor(s: Seed, where: 'on the turf' | 'on the map' = 'on the turf'): Promise<Door> {
  const [doorId, personId, housemateId] = [rand(), rand(), rand()];
  const by = { tenant_id: s.tenantId, createdby_id: s.userId, updatedby_id: s.userId };
  await db
    .insertInto('households')
    .values({
      ...by,
      id: doorId,
      campaign_id: s.campaignId,
      ...(where === 'on the map' ? { lat: 45.4, lng: -75.7, geocoding_status: 'success' as const } : {}),
    })
    .execute();
  await db
    .insertInto('persons')
    .values([
      { ...by, id: personId, household_id: doorId, first_name: 'Pat', last_name: 'Resident' },
      { ...by, id: housemateId, household_id: doorId, first_name: 'Robin', last_name: 'Resident' },
    ])
    .execute();
  if (where === 'on the turf') {
    await db
      .insertInto('turf_households')
      .values({ ...by, turf_id: s.turfId, household_id: doorId, walk_order: 1 })
      .execute();
  }
  return { doorId, personId, housemateId };
}

async function cleanup(tenantId: string): Promise<void> {
  await db.updateTable('tenants').set({ placeholder_household_id: null }).where('id', '=', tenantId).execute();
  for (const table of [
    'background_jobs',
    'tasks',
    'companion_ops',
    'companion_sessions',
    'companion_volunteers',
    'delivery_requests',
    'campaign_person_facts',
    'campaign_subscriptions',
    'canvass_location_pings',
    'canvass_shifts',
    'turf_knocks',
    'turf_segment_claims',
    'turf_assignments',
    'turf_households',
    'turfs',
    'map_lists_households',
    'map_lists_persons',
    'lists',
    'user_activity',
    'persons',
    'households',
    'campaigns',
    'sessions',
  ] as const) {
    await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
  }
  await db.updateTable('tenants').set({ admin_id: null, createdby_id: null }).where('id', '=', tenantId).execute();
  await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
}

describe('answers given at the door', () => {
  const controller = new CanvassingController();
  const deliveries = new DeliveriesController();
  let app: FastifyInstance;
  let s: Seed;
  let d: Door;
  let opCount = 0;
  let subscriptionEvents: string[] = [];
  let doorResults: string[] = [];

  beforeAll(async () => {
    app = Fastify({ logger: false });
    trackRequestScope(app);
    await app.register(canvassPublicRoute);
    await app.ready();
    onDomainEvent('person.subscription_changed', (event) => {
      subscriptionEvents.push(`${event.personId}:${event.status}`);
      return Promise.resolve();
    });
    onDomainEvent('door.result_recorded', (event) => {
      doorResults.push(`${event.personId}:${event.result}`);
      return Promise.resolve();
    });
    s = await seed(controller);
  });
  afterAll(async () => {
    clearDomainEventSubscribers();
    await app.close();
    await cleanup(s.tenantId);
  }, CLEANUP_TIMEOUT_MS);
  beforeEach(async () => {
    // One device may send 120 requests a minute, and the tests of this file together send more.
    s = { ...s, session: await openSession(s.tenantId, s.companionVolunteerId) };
    d = await addDoor(s);
    subscriptionEvents = [];
    doorResults = [];
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const ctx = () =>
    ({
      auth: {
        tenant_id: s.tenantId,
        user_id: s.userId,
        session_id: s.staffSession,
        name: 'Field Owner',
        role: 'owner',
      },
    }) as never;
  const campaigns = () => CampaignsRouter.createCaller(ctx());
  const persons = () => PersonsRouter.createCaller(ctx());
  const households = () => HouseholdsRouter.createCaller(ctx());

  /** Every key `currentDraft()` sends, with the answers of an untouched screen. */
  const untouched = {
    support: null,
    issues: [],
    wants_volunteer: false,
    wants_yard_sign: false,
    yard_sign_delivered: false,
    set_dnc: false,
    contact_phone: null,
    contact_email: null,
    subscribe: false,
    notes: null,
  };

  function surveyOp(personId: string | null, answers: Record<string, unknown>, recordedAt?: string) {
    return {
      op_id: `door-op-${s.tenantId}-${String(++opCount).padStart(6, '0')}`,
      type: 'survey',
      ...(recordedAt ? { recorded_at: recordedAt } : {}),
      payload: { household_id: d.doorId, person_id: personId, ...untouched, ...answers },
    };
  }

  async function post(
    ops: Array<Record<string, unknown>>,
    turfId = s.turfId,
    session = s.session,
  ): Promise<CompanionOpAck[]> {
    const res = await app.inject({
      method: 'POST',
      url: `/turf/${turfId}/results`,
      payload: { ops },
      headers: { 'x-companion-session': session },
    });
    expect(res.statusCode).toBe(200);
    return (res.json() as { acks: CompanionOpAck[] }).acks;
  }

  async function survey(
    personId: string | null,
    answers: Record<string, unknown>,
    recordedAt?: string,
  ): Promise<CompanionOpAck | undefined> {
    const [ack] = await post([surveyOp(personId, answers, recordedAt)]);
    expect(ack?.status).toBe('applied');
    return ack;
  }

  const phoneDoor = async (id = d.doorId) =>
    (await controller.getCompanionTurfBySession(s.session, s.turfId)).households.find((h) => h.id === id);

  /** What the phone starts a re-opened survey of the first resident from. */
  async function prefill() {
    const survey = (await phoneDoor())?.people.find((p) => p.id === d.personId)?.survey;
    if (!survey) throw new Error('expected an earlier survey to start from');
    return { ...survey };
  }

  const personRow = (id = d.personId) =>
    db
      .selectFrom('persons')
      .select(['do_not_contact', 'do_not_contact_channels', 'senior', 'mobile', 'first_name', 'volunteer_status'])
      .where('tenant_id', '=', s.tenantId)
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
  const householdRow = (id = d.doorId) =>
    db
      .selectFrom('households')
      .select(['do_not_contact', 'do_not_contact_at', 'do_not_contact_by'])
      .where('tenant_id', '=', s.tenantId)
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
  const fact = () =>
    db
      .selectFrom('campaign_person_facts')
      .select(['support_level', 'voting_status'])
      .where('tenant_id', '=', s.tenantId)
      .where('person_id', '=', d.personId)
      .executeTakeFirst();
  const subscription = () =>
    db
      .selectFrom('campaign_subscriptions')
      .select(['status', 'email', 'consent_at', 'unsubscribed_at'])
      .where('tenant_id', '=', s.tenantId)
      .where('person_id', '=', d.personId)
      .executeTakeFirst();
  const requests = (doorId = d.doorId) =>
    db
      .selectFrom('delivery_requests')
      .select(['id', 'status', 'delivered_at', 'delivered_by_person_id'])
      .where('tenant_id', '=', s.tenantId)
      .where('household_id', '=', doorId)
      .orderBy('id')
      .execute();

  // "Reminded" was stored as the answer "supporter", so a reminder made anybody a strong supporter.
  describe('what starts the "Door result" automations', () => {
    const personResult = (result: string, note: string | null = null) => ({
      op_id: `door-op-${s.tenantId}-${String(++opCount).padStart(6, '0')}`,
      type: 'person_result',
      payload: { household_id: d.doorId, person_id: d.personId, result, note },
    });

    it('is each new answer, and not the same answer saved again', async () => {
      await survey(d.personId, { support: 'supporter', wants_volunteer: true });
      expect(doorResults).toEqual([`${d.personId}:supporter`, `${d.personId}:wants_volunteer`]);

      await survey(d.personId, { support: 'supporter', wants_volunteer: true, notes: 'Back door' });
      expect(doorResults).toHaveLength(2);

      await survey(d.personId, { support: 'undecided', wants_volunteer: true });
      expect(doorResults.at(-1)).toBe(`${d.personId}:undecided`);
      expect(doorResults).toHaveLength(3);
    });

    it('is nothing for a resident who asks not to be contacted, and for a household survey', async () => {
      await survey(d.personId, { support: 'supporter', set_dnc: true });
      await survey(null, { support: 'supporter' });
      expect(doorResults).toEqual([]);
    });

    it('is "not home" and "moved", but not "refused"', async () => {
      await post([personResult('not_home'), personResult('refused'), personResult('moved')]);
      expect(doorResults).toEqual([`${d.personId}:not_home`, `${d.personId}:moved`]);
    });

    it('"moved" opens one task to check the address, which holds the note', async () => {
      await post([personResult('moved', 'Went to Halifax')]);
      await post([personResult('moved')]);
      const tasks = await db
        .selectFrom('tasks')
        .select(['name', 'details'])
        .where('tenant_id', '=', s.tenantId)
        .where('person_id', '=', d.personId)
        .execute();
      expect(tasks.map((task) => task.name)).toEqual(['Check address: Pat Resident']);
      expect(tasks[0]?.details).toContain('Went to Halifax');
    });
  });

  it('a reminder to vote is recorded, and changes nobody’s support level', async () => {
    await survey(d.personId, { support: 'non_supporter' }, hoursAgo(2));
    await survey(d.personId, { support: 'reminded' }, hoursAgo(1));
    await survey(d.housemateId, { support: 'reminded' }, hoursAgo(1));

    const facts = await db
      .selectFrom('campaign_person_facts')
      .select(['person_id', 'support_level'])
      .where('tenant_id', '=', s.tenantId)
      .where('person_id', 'in', [d.personId, d.housemateId])
      .execute();
    expect(facts).toEqual([{ person_id: d.personId, support_level: 'against' }]);
    const knocks = await db
      .selectFrom('turf_knocks')
      .select('response')
      .where('tenant_id', '=', s.tenantId)
      .where('household_id', '=', d.doorId)
      .orderBy('id')
      .execute();
    expect(knocks.map((knock) => knock.response)).toEqual(['non_supporter', 'reminded', 'reminded']);
  });

  // C1:FIELD-1, D1:F2
  describe('"do not contact" on the household survey', () => {
    it('control: a resident’s own survey marks that resident only', async () => {
      await survey(d.personId, { set_dnc: true });
      expect((await personRow()).do_not_contact).toBe(true);
      expect((await personRow(d.housemateId)).do_not_contact).toBe(false);
      expect((await householdRow()).do_not_contact).toBe(false);
    });

    it('marks the household and everyone who lives there, on every channel', async () => {
      await persons().update({
        id: d.housemateId,
        data: { do_not_contact: true, do_not_contact_channels: ['email'] },
      });
      const at = hoursAgo(3);
      await survey(null, { set_dnc: true }, at);

      expect([await personRow(), await personRow(d.housemateId)]).toEqual([
        expect.objectContaining({ do_not_contact: true, do_not_contact_channels: null }),
        expect.objectContaining({ do_not_contact: true, do_not_contact_channels: null }),
      ]);
      expect(await householdRow()).toEqual({
        do_not_contact: true,
        do_not_contact_at: new Date(at),
        do_not_contact_by: 'Sam Volunteer',
      });
    });

    it('marks a household with nobody on file, and the phone shows the door as do not contact', async () => {
      await db.deleteFrom('persons').where('tenant_id', '=', s.tenantId).where('household_id', '=', d.doorId).execute();
      await survey(null, { set_dnc: true });
      expect((await householdRow()).do_not_contact).toBe(true);
      expect((await phoneDoor())?.dnc).toBe(true);
    });

    it('keeps the first time and name when a second volunteer ticks it', async () => {
      const at = hoursAgo(5);
      await survey(null, { set_dnc: true }, at);
      await survey(null, { set_dnc: false }, hoursAgo(4));
      await survey(null, { set_dnc: true }, hoursAgo(1));
      expect((await householdRow()).do_not_contact_at).toEqual(new Date(at));
    });

    it('marks nobody in the shared household of people without an address, and says so', async () => {
      await db
        .updateTable('tenants')
        .set({ placeholder_household_id: d.doorId })
        .where('id', '=', s.tenantId)
        .execute();
      try {
        const ack = await survey(null, { set_dnc: true });
        expect(ack?.warning).toMatch(/do not contact/i);
        expect((await personRow()).do_not_contact).toBe(false);
        expect((await personRow(d.housemateId)).do_not_contact).toBe(false);
        expect((await householdRow()).do_not_contact).toBe(false);
      } finally {
        await db.updateTable('tenants').set({ placeholder_household_id: null }).where('id', '=', s.tenantId).execute();
      }
    });

    it('is removed by staff on the household page; the residents keep their own mark', async () => {
      await survey(null, { set_dnc: true }, hoursAgo(3));
      expect(await households().getById(d.doorId)).toMatchObject({
        do_not_contact: true,
        do_not_contact_by: 'Sam Volunteer',
      });
      await households().clearDoNotContact(d.doorId);
      expect(await householdRow()).toEqual({
        do_not_contact: false,
        do_not_contact_at: null,
        do_not_contact_by: null,
      });
      expect((await personRow()).do_not_contact).toBe(true);
      const logged = await db
        .selectFrom('user_activity')
        .select('metadata')
        .where('tenant_id', '=', s.tenantId)
        .where('entity', '=', 'households')
        .where('entity_id', '=', d.doorId)
        .where('activity', '=', 'update')
        .execute();
      expect(JSON.stringify(logged)).toContain('do_not_contact');
    });
  });

  describe('an answer about a person who does not live at the door it names', () => {
    const answers = (personId: string) => [
      surveyOp(personId, {
        set_dnc: true,
        contact_phone: '416-555-0142',
        subscribe: true,
        contact_email: 'x@example.com',
      }),
      {
        op_id: `door-op-${s.tenantId}-${String(++opCount).padStart(6, '0')}`,
        type: 'person_result',
        payload: { household_id: d.doorId, person_id: personId, result: 'deceased' },
      },
    ];
    const stored = async (personId: string) => ({
      person: await db
        .selectFrom('persons')
        .select(['do_not_contact', 'mobile', 'deceased_at', 'email'])
        .where('tenant_id', '=', s.tenantId)
        .where('id', '=', personId)
        .executeTakeFirstOrThrow(),
      results: (
        await db
          .selectFrom('turf_knocks')
          .select('outcome')
          .where('tenant_id', '=', s.tenantId)
          .where('person_id', '=', personId)
          .orderBy('id')
          .execute()
      ).map((knock) => knock.outcome),
    });

    it.each(['at another door of the turf', 'at a door of no turf'])('is refused for someone %s', async (where) => {
      const other = await addDoor(s, where === 'at a door of no turf' ? 'on the map' : 'on the turf');
      const before = await stored(other.personId);
      const sent = answers(other.personId);
      expect(await post(sent)).toEqual(
        sent.map((op) => ({ op_id: op.op_id, status: 'rejected', error: 'That person is not at this door.' })),
      );
      expect(before).toEqual({
        person: { do_not_contact: false, mobile: null, deceased_at: null, email: null },
        results: [],
      });
      expect(await stored(other.personId)).toEqual(before);
    });

    it('control: is saved for someone who lives there', async () => {
      expect((await post(answers(d.personId))).map((ack) => ack.status)).toEqual(['applied', 'applied']);
      expect(await stored(d.personId)).toEqual({
        person: expect.objectContaining({ do_not_contact: true, deceased_at: expect.any(Date) }),
        results: ['conversation', 'deceased'],
      });
    });
  });

  describe('a household marked do not contact', () => {
    const mark = (doorId: string) =>
      db
        .updateTable('households')
        .set({ do_not_contact: true, do_not_contact_at: new Date(), do_not_contact_by: 'Sam Volunteer' })
        .where('tenant_id', '=', s.tenantId)
        .where('id', '=', doorId)
        .execute();
    const doorsInTurfs = async (): Promise<Set<string>> => {
      const rows = await db
        .selectFrom('turf_households')
        .select('household_id')
        .where('tenant_id', '=', s.tenantId)
        .execute();
      return new Set(rows.map((r) => String(r.household_id)));
    };

    it('is left out when turfs are cut', async () => {
      const [marked, open] = [await addDoor(s, 'on the map'), await addDoor(s, 'on the map')];
      await mark(marked.doorId);
      await controller.cutTurfs(s.auth, { list_id: null, doors_per_turf: 40, mode: 'canvass' });
      const inTurfs = await doorsInTurfs();
      expect({ marked: inTurfs.has(marked.doorId), open: inTurfs.has(open.doorId) }).toEqual({
        marked: false,
        open: true,
      });
    });

    it('gets no delivery request from staff or from a list, and its open request is not sent out', async () => {
      const [marked, open] = [await addDoor(s, 'on the map'), await addDoor(s, 'on the map')];
      for (const door of [marked, open]) {
        const { id } = await deliveries.addRequest(s.auth, { household_id: door.doorId, purpose: 'yard_sign' });
        await deliveries.setRequestStatus(s.auth, { ids: [id], status: 'approved' });
      }
      const readyBefore = await deliveries.getReadyCount(s.tenantId);
      await mark(marked.doorId);

      expect(await deliveries.getReadyCount(s.tenantId)).toBe(readyBefore - 1);
      await expect(deliveries.addRequest(s.auth, { household_id: marked.doorId, purpose: 'flyer' })).rejects.toThrow(
        /do not contact/i,
      );

      const listId = rand();
      const by = { tenant_id: s.tenantId, createdby_id: s.userId, updatedby_id: s.userId };
      await db
        .insertInto('lists')
        .values({
          ...by,
          id: listId,
          campaign_id: s.campaignId,
          name: `Flyers ${listId}`,
          object: 'households',
          is_dynamic: false,
        })
        .execute();
      await db
        .insertInto('map_lists_households')
        .values([marked, open].map((door) => ({ ...by, list_id: listId, household_id: door.doorId })))
        .execute();
      expect(await deliveries.addRequestsFromList(s.auth, { list_id: listId, purpose: 'flyer' })).toMatchObject({
        created: 1,
        skipped_barred: 1,
      });

      await controller.cutTurfs(s.auth, { list_id: null, doors_per_turf: 40, mode: 'delivery' });
      const inTurfs = await doorsInTurfs();
      expect({ marked: inTurfs.has(marked.doorId), open: inTurfs.has(open.doorId) }).toEqual({
        marked: false,
        open: true,
      });
    });

    it('shows as do not contact on an outing that has it already; residents who asked for a sign do not', async () => {
      const [marked, asked] = [await addDoor(s, 'on the map'), await addDoor(s, 'on the map')];
      for (const door of [marked, asked]) {
        const { id } = await deliveries.addRequest(s.auth, { household_id: door.doorId, purpose: 'yard_sign' });
        await deliveries.setRequestStatus(s.auth, { ids: [id], status: 'approved' });
      }
      await controller.cutTurfs(s.auth, { list_id: null, doors_per_turf: 40, mode: 'delivery' });
      const { turf_id } = await db
        .selectFrom('turf_households')
        .select('turf_id')
        .where('tenant_id', '=', s.tenantId)
        .where('household_id', '=', marked.doorId)
        .executeTakeFirstOrThrow();
      await controller.assignTurf(s.auth, {
        turf_id: String(turf_id),
        team_id: null,
        volunteer_person_id: s.volunteerId,
      });
      await mark(marked.doorId);
      await db
        .updateTable('persons')
        .set({ do_not_contact: true })
        .where('tenant_id', '=', s.tenantId)
        .where('household_id', '=', asked.doorId)
        .execute();

      const { households: doors } = await controller.getCompanionTurfBySession(s.session, String(turf_id));
      const dncAt = (door: Door) => doors.find((h) => h.id === door.doorId)?.dnc;
      expect({ marked: dncAt(marked), asked: dncAt(asked) }).toEqual({ marked: true, asked: false });
    });

    it('gets no second item from an outing that goes there already', async () => {
      const [marked, open] = [await addDoor(s, 'on the map'), await addDoor(s, 'on the map')];
      const approve = async (door: Door, purpose: 'yard_sign' | 'flyer') => {
        const { id } = await deliveries.addRequest(s.auth, { household_id: door.doorId, purpose });
        await deliveries.setRequestStatus(s.auth, { ids: [id], status: 'approved' });
      };
      for (const door of [marked, open]) await approve(door, 'yard_sign');
      await controller.cutTurfs(s.auth, { list_id: null, doors_per_turf: 40, mode: 'delivery' });
      const { turf_id } = await db
        .selectFrom('turf_households')
        .select('turf_id')
        .where('tenant_id', '=', s.tenantId)
        .where('household_id', '=', marked.doorId)
        .executeTakeFirstOrThrow();
      for (const door of [marked, open]) await approve(door, 'flyer');
      await mark(marked.doorId);

      await controller.refreshFromList(s.auth, String(turf_id));
      const flyers = await db
        .selectFrom('delivery_requests')
        .select(['household_id', 'turf_id'])
        .where('tenant_id', '=', s.tenantId)
        .where('purpose', '=', 'flyer')
        .where('household_id', 'in', [marked.doorId, open.doorId])
        .execute();
      const outingOf = (door: Door) => flyers.find((r) => String(r.household_id) === door.doorId)?.turf_id;
      expect(outingOf(marked)).toBeNull();
      expect(String(outingOf(open))).toBe(String(turf_id));
    });

    it('gets no request from a people list either, whoever lives there', async () => {
      const marked = await addDoor(s, 'on the map');
      await mark(marked.doorId);
      const listId = rand();
      const by = { tenant_id: s.tenantId, createdby_id: s.userId, updatedby_id: s.userId };
      await db
        .insertInto('lists')
        .values({
          ...by,
          id: listId,
          campaign_id: s.campaignId,
          name: `People ${listId}`,
          object: 'people',
          is_dynamic: false,
        })
        .execute();
      await db
        .insertInto('map_lists_persons')
        .values({ ...by, list_id: listId, person_id: marked.personId })
        .execute();
      expect(await deliveries.addRequestsFromList(s.auth, { list_id: listId, purpose: 'flyer' })).toMatchObject({
        created: 0,
        skipped_barred: 1,
      });
    });
  });

  // C1:FIELD-2, S6:FIELD-8: the survey screen starts from the last answers and sends all of them again.
  describe('an answer sent again with a later survey', () => {
    const NOTE = { notes: 'Back door is the main one.' };

    it('does not restore a do-not-contact mark that staff removed from a resident', async () => {
      await survey(d.personId, { set_dnc: true }, hoursAgo(5));
      await persons().update({ id: d.personId, data: { do_not_contact: false } });
      await survey(d.personId, { ...(await prefill()), ...NOTE });
      expect((await personRow()).do_not_contact).toBe(false);
    });

    it('does not restore the marks that staff removed from a household and its residents', async () => {
      await survey(null, { set_dnc: true }, hoursAgo(5));
      await households().clearDoNotContact(d.doorId);
      await persons().update({ id: d.personId, data: { do_not_contact: false } });
      await survey(null, { set_dnc: true, ...NOTE });
      expect((await householdRow()).do_not_contact).toBe(false);
      expect((await personRow()).do_not_contact).toBe(false);
    });

    it('control: "do not contact" ticked anew after staff removed it is applied', async () => {
      await survey(d.personId, { set_dnc: true }, hoursAgo(5));
      await persons().update({ id: d.personId, data: { do_not_contact: false } });
      await survey(d.personId, { set_dnc: false }, hoursAgo(1));
      await survey(d.personId, { set_dnc: true });
      expect((await personRow()).do_not_contact).toBe(true);
    });

    it('applies a household "do not contact" ticked on the survey that follows a "no answer"', async () => {
      await survey(null, { set_dnc: true }, hoursAgo(5));
      await households().clearDoNotContact(d.doorId);
      await persons().update({ id: d.personId, data: { do_not_contact: false } });
      await post([
        {
          op_id: `door-op-${s.tenantId}-dna-${++opCount}`,
          type: 'door_outcome',
          recorded_at: hoursAgo(1),
          payload: { household_id: d.doorId, outcome: 'no_answer' },
        },
      ]);
      await survey(null, { set_dnc: true });
      expect((await householdRow()).do_not_contact).toBe(true);
      expect((await personRow()).do_not_contact).toBe(true);
    });

    it('does not send a removed "do not contact" again when "no answer" follows the household survey', async () => {
      await survey(null, { support: 'undecided', set_dnc: true }, hoursAgo(5));
      expect((await phoneDoor())?.hh_survey).toMatchObject({ support: 'undecided', set_dnc: true });
      await households().clearDoNotContact(d.doorId);
      await persons().update({ id: d.personId, data: { do_not_contact: false } });
      await post([
        {
          op_id: `door-op-${s.tenantId}-dnr-${++opCount}`,
          type: 'door_outcome',
          recorded_at: hoursAgo(1),
          payload: { household_id: d.doorId, outcome: 'no_answer' },
        },
      ]);
      const onPhone = (await phoneDoor())?.hh_survey;
      expect(onPhone).toMatchObject({ support: 'undecided', set_dnc: false });
      await survey(null, { ...onPhone, ...NOTE });
      expect((await householdRow()).do_not_contact).toBe(false);
      expect((await personRow()).do_not_contact).toBe(false);
    });

    it('does not replace a support level that staff set since', async () => {
      await survey(d.personId, { support: 'supporter' }, hoursAgo(5));
      await campaigns().upsertPersonFact({
        campaign_id: s.campaignId,
        person_id: d.personId,
        support_level: 'against',
      });
      await survey(d.personId, { ...(await prefill()), ...NOTE });
      expect((await fact())?.support_level).toBe('against');
    });

    it('does not fill a voting status or a volunteer status that staff emptied since', async () => {
      await survey(d.personId, { support: 'not_voting', wants_volunteer: true }, hoursAgo(5));
      expect((await fact())?.voting_status).toBe('not_voting');
      await campaigns().upsertPersonFact({ campaign_id: s.campaignId, person_id: d.personId, voting_status: null });
      await persons().update({ id: d.personId, data: { volunteer_status: null } });
      await survey(d.personId, { ...(await prefill()), ...NOTE });
      expect((await fact())?.voting_status).toBeNull();
      expect((await personRow()).volunteer_status).toBeNull();
    });

    it('control: a different answer replaces an older staff value', async () => {
      await survey(d.personId, { support: 'undecided' }, hoursAgo(5));
      await campaigns().upsertPersonFact({
        campaign_id: s.campaignId,
        person_id: d.personId,
        support_level: 'against',
      });
      await survey(d.personId, { support: 'supporter' });
      expect((await fact())?.support_level).toBe('strong');
    });

    it('control: the same answer counts again after a "not home" emptied the screen', async () => {
      await survey(d.personId, { support: 'supporter' }, hoursAgo(5));
      await campaigns().upsertPersonFact({
        campaign_id: s.campaignId,
        person_id: d.personId,
        support_level: 'against',
      });
      await post([
        {
          op_id: `door-op-${s.tenantId}-nh-${++opCount}`,
          type: 'person_result',
          payload: { household_id: d.doorId, person_id: d.personId, result: 'not_home' },
        },
      ]);
      await survey(d.personId, { support: 'supporter' });
      expect((await fact())?.support_level).toBe('strong');
    });
  });

  // C1:FIELD-3, D1:F9, O1:OFF-7
  describe('65 or older', () => {
    it('control: a toggle turned on at the door is saved, and turned off later is cleared', async () => {
      // Sent together, as by a phone that had no signal.
      await post([
        surveyOp(d.personId, { senior: true, contact_phone: '613-555-0142' }, hoursAgo(3)),
        surveyOp(d.personId, { senior: false }, hoursAgo(1)),
      ]);
      expect((await personRow()).senior).toBe(false);
    });

    it('a survey that does not mention age leaves it as it is', async () => {
      await persons().update({ id: d.personId, data: { senior: true } });
      await survey(d.personId, { support: 'supporter' });
      expect((await personRow()).senior).toBe(true);
    });

    it('a survey from an older app, recorded before staff ticked it, does not clear it', async () => {
      await persons().update({ id: d.personId, data: { senior: true } });
      await survey(d.personId, { support: 'supporter', senior: false, contact_phone: '613-555-0142' }, hoursAgo(3));
      expect((await personRow()).senior).toBe(true);
    });

    it('a survey from an older app, recorded before staff unticked it, does not set it', async () => {
      await persons().update({ id: d.personId, data: { senior: false } });
      await survey(d.personId, { support: 'supporter', senior: true }, hoursAgo(3));
      expect((await personRow()).senior).toBe(false);
    });

    it('control: an older answer is saved when nobody has recorded one', async () => {
      await persons().update({ id: d.personId, data: { first_name: 'Patricia' } });
      await survey(d.personId, { senior: true }, hoursAgo(3));
      expect((await personRow()).senior).toBe(true);
    });
  });

  describe('subscribe to updates', () => {
    // The address is unique in a workspace, so each test needs its own.
    let email: string;
    beforeEach(() => {
      email = `pat-${rand()}@example.com`;
    });
    const staffSet = (status: 'subscribed' | 'unsubscribed') =>
      campaigns().setSubscription({ campaign_id: s.campaignId, person_id: d.personId, status });

    it('control: with an email, the consent is stored', async () => {
      await survey(d.personId, { subscribe: true, contact_email: email });
      expect(await subscription()).toMatchObject({ status: 'subscribed', email, unsubscribed_at: null });
    });

    // S6:FIELD-2, C1:FIELD-6, D1:F1, O1:OFF-6
    it('consent recorded before an unsubscribe does not undo it, and starts nothing', async () => {
      await persons().update({ id: d.personId, data: { email } });
      await staffSet('unsubscribed');
      const before = await subscription();
      subscriptionEvents = [];
      await survey(d.personId, { subscribe: true, contact_email: email }, hoursAgo(5));
      expect(await subscription()).toEqual(before);
      expect(subscriptionEvents).toEqual([]);
    });

    // Owner decision 2026-12-24: the person must open the link in an email, because a volunteer can be
    // given somebody else's address.
    describe('asked for after the person unsubscribed', () => {
      const optOuts = new EmailOptOutsRepo();
      const unsubscribeFromAll = () =>
        optOuts
          .transaction()
          .execute((trx) =>
            optOuts.record({ tenant_id: s.tenantId, person_id: d.personId, email, newsletter_id: null }, trx),
          );
      const confirmationLinks = async (): Promise<string[]> => {
        const jobs: { payload: { type: string; email: string; confirmUrl: string } }[] = await db
          .selectFrom('background_jobs')
          .select('payload')
          .where('tenant_id', '=', s.tenantId)
          .orderBy('id')
          .execute();
        return jobs
          .map((job) => job.payload)
          .filter((p) => p.type === 'send-subscription-confirmation' && p.email === email)
          .map((p) => p.confirmUrl.split('token=')[1] ?? '');
      };

      it.each(['all email', 'this campaign'])('of %s: only the link in the email subscribes them', async (what) => {
        await persons().update({ id: d.personId, data: { email } });
        await staffSet(what === 'this campaign' ? 'unsubscribed' : 'subscribed');
        if (what === 'all email') await unsubscribeFromAll();
        subscriptionEvents = [];

        const ack = await survey(d.personId, { subscribe: true });
        expect((await subscription())?.status).toBe('unsubscribed');
        expect(ack?.warning).toMatch(/not subscribed to updates yet/);
        expect(subscriptionEvents).toEqual([]);

        const [link = '', ...more] = await confirmationLinks();
        expect(more).toEqual([]);
        await new WebFormsController().confirmSubscription(link);
        expect(await subscription()).toMatchObject({ status: 'subscribed', unsubscribed_at: null });
        expect(subscriptionEvents).toEqual([`${d.personId}:subscribed`]);
      });

      it('with an address that is new on the contact, but was unsubscribed before', async () => {
        await optOuts
          .transaction()
          .execute((trx) =>
            optOuts.record({ tenant_id: s.tenantId, person_id: null, email, newsletter_id: null }, trx),
          );
        await survey(d.personId, { subscribe: true, contact_email: email });
        expect(await subscription()).toBeUndefined();
        expect(await confirmationLinks()).toHaveLength(1);
      });

      it('sends one email, however often the same survey is saved or sent again', async () => {
        await persons().update({ id: d.personId, data: { email } });
        await unsubscribeFromAll();
        const op = surveyOp(d.personId, { subscribe: true });
        await post([op]);
        await post([op]);
        await survey(d.personId, { ...(await prefill()), notes: 'Side gate' });
        expect(await confirmationLinks()).toHaveLength(1);
      });

      it('sends at most three emails a day to one address, and tells the volunteer when there is no fourth', async () => {
        await persons().update({ id: d.personId, data: { email } });
        await unsubscribeFromAll();
        const warnings: (string | undefined)[] = [];
        for (let i = 0; i < 4; i++) {
          warnings.push((await survey(d.personId, { subscribe: true }))?.warning);
          await survey(d.personId, { subscribe: false });
        }
        expect(await confirmationLinks()).toHaveLength(3);
        expect(warnings[2]).toMatch(/not subscribed to updates yet/);
        expect(warnings[3]).toMatch(/already got several emails/);
        expect(await subscription()).toBeUndefined();
        await db.deleteFrom('rate_limits').where('key', 'like', `form-confirm-link:${s.tenantId}:%`).execute();
      });

      it('sends nothing when the answer is older than the unsubscribe', async () => {
        await persons().update({ id: d.personId, data: { email } });
        await unsubscribeFromAll();
        await survey(d.personId, { subscribe: true }, hoursAgo(5));
        expect(await confirmationLinks()).toEqual([]);
        expect(await subscription()).toBeUndefined();
      });
    });

    it('consent is dated when it was given, not when it arrived', async () => {
      const at = hoursAgo(5);
      await survey(d.personId, { subscribe: true, contact_email: email }, at);
      expect((await subscription())?.consent_at).toEqual(new Date(at));
    });

    // C1:FIELD-2: the toggle shows the earlier answer, so every later survey sends it again.
    it('consent only repeated from surveys before an unsubscribe does not undo it', async () => {
      await survey(d.personId, { subscribe: true, contact_email: email }, hoursAgo(5));
      await staffSet('unsubscribed');
      await survey(d.personId, { ...(await prefill()), notes: 'Side gate' });
      await survey(d.personId, { ...(await prefill()), notes: 'Side gate, ring twice' });
      expect((await subscription())?.status).toBe('unsubscribed');
    });

    // E1:EV-05a, C1:FIELD-7
    it('is announced to automations once, however often the survey is saved', async () => {
      await survey(d.personId, { subscribe: true, contact_email: email }, hoursAgo(2));
      expect(subscriptionEvents).toEqual([`${d.personId}:subscribed`]);
      const { consent_at } = (await subscription()) ?? {};
      await survey(d.personId, { ...(await prefill()), notes: 'Side gate' });
      await survey(d.personId, { subscribe: false }, hoursAgo(1));
      await survey(d.personId, { subscribe: true });
      expect(subscriptionEvents).toEqual([`${d.personId}:subscribed`]);
      expect((await subscription())?.consent_at).toEqual(consent_at);
    });

    // C1:FIELD-4
    it('with a phone number only, the volunteer is told that nobody was subscribed', async () => {
      const ack = await survey(d.personId, { subscribe: true, contact_phone: '613-555-0142' }, hoursAgo(2));
      expect(await subscription()).toBeUndefined();
      expect(ack?.warning).toMatch(/email/i);

      // Adding the address afterwards completes it, although the toggle was on already.
      await survey(d.personId, { ...(await prefill()), subscribe: true, contact_email: email });
      expect((await subscription())?.status).toBe('subscribed');
    });

    it('tells the phone whether an email is on file, and never the address', async () => {
      await persons().update({ id: d.personId, data: { email } });
      const people = (await phoneDoor())?.people ?? [];
      expect(people.map((p) => [p.id, p.has_email]).sort()).toEqual(
        [
          [d.personId, true],
          [d.housemateId, false],
        ].sort(),
      );
      expect(JSON.stringify(people)).not.toContain(email);
    });
  });

  // C1:FIELD-8
  it('any phone number the door accepts can be saved again by staff', async () => {
    await survey(d.personId, { contact_phone: '613-555-0142 ext. 2204, evenings' });
    const { mobile } = await personRow();
    await persons().update({ id: d.personId, data: { first_name: 'Patricia', mobile } });
    expect((await personRow()).first_name).toBe('Patricia');
  });

  // D1:F10
  // §15: what is said at a door belongs to the campaign the turf is walked for, not to the office.
  describe('on a turf of an election campaign, while the office campaign has turfs too', () => {
    let electionId: string;
    let turfId: string;

    beforeAll(async () => {
      electionId = rand();
      const by = { tenant_id: s.tenantId, createdby_id: s.userId, updatedby_id: s.userId };
      await db
        .insertInto('campaigns')
        .values({
          ...by,
          id: electionId,
          admin_id: s.userId,
          name: 'Election 2026',
          kind: 'election',
          canvass_script: 'Ask about the election',
          canvass_issues: ['Transit'],
        })
        .execute();
      turfId = (await controller.addTurf(s.auth, { name: 'Oak Street', campaign_id: electionId })).id;
      await controller.assignTurf(s.auth, { turf_id: turfId, team_id: null, volunteer_person_id: s.volunteerId });
    });
    beforeEach(async () => {
      await db
        .updateTable('turf_households')
        .set({ turf_id: turfId })
        .where('tenant_id', '=', s.tenantId)
        .where('household_id', '=', d.doorId)
        .execute();
    });

    it('records the support level and the consent for the election campaign only', async () => {
      const email = `voter-${d.personId}@example.com`;
      const [ack] = await post(
        [surveyOp(d.personId, { support: 'supporter', subscribe: true, contact_email: email })],
        turfId,
      );
      expect(ack?.status).toBe('applied');
      for (const table of ['campaign_person_facts', 'campaign_subscriptions'] as const) {
        const rows = await db
          .selectFrom(table)
          .select('campaign_id')
          .where('tenant_id', '=', s.tenantId)
          .where('person_id', '=', d.personId)
          .execute();
        expect(rows.map((row) => String(row.campaign_id))).toEqual([electionId]);
      }
    });

    it('shows the phone the name, issues and script of the election campaign', async () => {
      expect(await controller.getCompanionTurfBySession(s.session, turfId)).toMatchObject({
        campaign_name: 'Election 2026',
        issues: ['Transit'],
        script: 'Ask about the election',
      });
    });

    it('tells the volunteer that a sign handed over was not recorded when the office handles the request', async () => {
      const { id } = await deliveries.addRequest(s.auth, {
        household_id: d.doorId,
        campaign_id: s.campaignId,
        purpose: 'yard_sign',
      });
      await deliveries.setRequestStatus(s.auth, { ids: [id], status: 'approved' });
      const answers = { support: 'undecided', wants_yard_sign: true, yard_sign_delivered: true };
      const [ack] = await post([surveyOp(d.personId, answers)], turfId);
      expect(ack?.status).toBe('applied');
      expect(JSON.stringify(ack)).toContain('the sign handover was not recorded');
      expect(await requests()).toEqual([
        expect.objectContaining({ id, status: 'approved', delivered_at: null, delivered_by_person_id: null }),
      ]);
      expect((await fact())?.support_level).toBe('undecided');
    });
  });

  describe('wants a yard sign', () => {
    const staffRequest = async (): Promise<string> => {
      const { id } = await deliveries.addRequest(s.auth, { household_id: d.doorId, purpose: 'yard_sign' });
      await deliveries.setRequestStatus(s.auth, { ids: [id], status: 'approved' });
      return id;
    };
    const statuses = async () => (await requests()).map((r) => r.status);

    it('an answer that arrives after a later delivery does not ask for another sign', async () => {
      await deliveries.setRequestStatus(s.auth, { ids: [await staffRequest()], status: 'delivered' });
      await survey(d.personId, { wants_yard_sign: true }, hoursAgo(4));
      expect(await statuses()).toEqual(['delivered']);
    });

    it('uses the time of the last change for a delivery that has no time of its own', async () => {
      const id = await staffRequest();
      await db
        .updateTable('delivery_requests')
        .set({ status: 'delivered' })
        .where('tenant_id', '=', s.tenantId)
        .where('id', '=', id)
        .execute();
      await survey(d.personId, { wants_yard_sign: true }, hoursAgo(4));
      expect(await statuses()).toEqual(['delivered']);
    });

    it('control: an answer given after the delivery asks for another sign', async () => {
      await deliveries.setRequestStatus(s.auth, { ids: [await staffRequest()], status: 'delivered' });
      await survey(d.personId, { wants_yard_sign: true });
      expect(await statuses()).toEqual(['delivered', 'new']);
    });

    it('records when and by which volunteer a sign was handed over, and removes both on undo', async () => {
      const at = hoursAgo(2);
      await staffRequest();
      const sign = (delivered: boolean, recorded_at: string) => ({
        op_id: `door-op-${s.tenantId}-sign-${++opCount}`,
        type: 'yard_sign',
        recorded_at,
        payload: { household_id: d.doorId, delivered },
      });
      await post([sign(true, at)]);
      expect(await requests()).toEqual([
        expect.objectContaining({
          status: 'delivered',
          delivered_at: new Date(at),
          delivered_by_person_id: s.volunteerId,
        }),
      ]);
      await post([sign(false, hoursAgo(1))]);
      expect(await requests()).toEqual([
        expect.objectContaining({ status: 'approved', delivered_at: null, delivered_by_person_id: null }),
      ]);
    });

    it('records the hand-over made during a survey the same way', async () => {
      const at = hoursAgo(2);
      await survey(d.personId, { wants_yard_sign: true, yard_sign_delivered: true }, at);
      expect(await requests()).toEqual([
        expect.objectContaining({
          status: 'delivered',
          delivered_at: new Date(at),
          delivered_by_person_id: s.volunteerId,
        }),
      ]);
    });

    it('keeps the volunteer and time when staff mark a delivered request as delivered again', async () => {
      const at = hoursAgo(2);
      await survey(d.personId, { wants_yard_sign: true, yard_sign_delivered: true }, at);
      const [row] = await requests();
      if (!row) throw new Error('expected a request');
      await deliveries.setRequestStatus(s.auth, { ids: [String(row.id)], status: 'delivered' });
      expect(await requests()).toEqual([
        expect.objectContaining({ delivered_at: new Date(at), delivered_by_person_id: s.volunteerId }),
      ]);
      await deliveries.setRequestStatus(s.auth, { ids: [String(row.id)], status: 'new' });
      expect(await requests()).toEqual([
        expect.objectContaining({ status: 'new', delivered_at: null, delivered_by_person_id: null }),
      ]);
    });
  });

  // O1:OFF-8: undo reopened the latest delivery, whenever that was made.
  describe('an undo that arrives after a later delivery', () => {
    const tap = (delivered: boolean, recorded_at: string) => ({
      op_id: `door-op-${s.tenantId}-late-${++opCount}`,
      type: 'yard_sign',
      recorded_at,
      payload: { household_id: d.doorId, delivered },
    });
    const approvedSign = async (): Promise<string> => {
      const { id } = await deliveries.addRequest(s.auth, { household_id: d.doorId, purpose: 'yard_sign' });
      await deliveries.setRequestStatus(s.auth, { ids: [id], status: 'approved' });
      return id;
    };
    const statuses = async () => (await requests()).map((r) => r.status);

    it('leaves a sign alone that the office delivered since', async () => {
      const id = await approvedSign();
      await deliveries.setRequestStatus(s.auth, { ids: [id], status: 'delivered' });
      const acks = await post([tap(true, hoursAgo(5)), tap(false, hoursAgo(4.9))]);
      expect(acks.map((a) => a.status)).toEqual(['applied', 'applied']);
      expect(await statuses()).toEqual(['delivered']);
    });

    it('control: takes back a hand-over made before it', async () => {
      await approvedSign();
      await post([tap(true, hoursAgo(5)), tap(false, hoursAgo(4.9))]);
      expect(await statuses()).toEqual(['approved']);
    });

    it('control: takes back a hand-over recorded at the same moment', async () => {
      await approvedSign();
      const at = hoursAgo(5);
      await post([tap(true, at), tap(false, at)]);
      expect(await statuses()).toEqual(['approved']);
    });

    it('does the same on a delivery outing, for each request at the door', async () => {
      const outing = await controller.addTurf(s.auth, { name: 'Signs', campaign_id: s.campaignId, mode: 'delivery' });
      await controller.assignTurf(s.auth, { turf_id: outing.id, team_id: null, volunteer_person_id: s.volunteerId });
      const by = { tenant_id: s.tenantId, createdby_id: s.userId, updatedby_id: s.userId };
      await db
        .insertInto('turf_households')
        .values({ ...by, turf_id: outing.id, household_id: d.doorId, walk_order: 1 })
        .execute();
      const sign = await approvedSign();
      const flyer = await deliveries.addRequest(s.auth, { household_id: d.doorId, purpose: 'flyer' });
      const carry = (id: string) =>
        db
          .updateTable('delivery_requests')
          .set({ status: 'approved', turf_id: outing.id })
          .where('tenant_id', '=', s.tenantId)
          .where('id', '=', id)
          .execute();
      await carry(flyer.id);
      await post([tap(true, hoursAgo(5))], outing.id);
      await carry(sign);
      await deliveries.setRequestStatus(s.auth, { ids: [sign], status: 'delivered' });
      expect(await statuses()).toEqual(['delivered', 'delivered']);

      await post([tap(false, hoursAgo(4.9))], outing.id);
      expect((await requests()).map((r) => [r.id, r.status])).toEqual([
        [sign, 'delivered'],
        [flyer.id, 'approved'],
      ]);
    });
  });

  // S6:FIELD-6. Owner decision, 2026-12-23: an undo takes back only what that volunteer delivered.
  describe('an undo at a door where somebody else recorded a delivery', () => {
    const NOT_YOURS = /somebody else recorded/i;
    const REACHES_THE_LOCK_MS = 300;
    let outingId: string;
    let signId: string;
    let flyerId: string;

    const tap = (delivered: boolean, recorded_at?: string) => ({
      op_id: `door-op-${s.tenantId}-undo-${++opCount}`,
      type: 'yard_sign',
      ...(recorded_at ? { recorded_at } : {}),
      payload: { household_id: d.doorId, delivered },
    });
    const staffSet = (ids: string[], status: 'approved' | 'delivered') =>
      deliveries.setRequestStatus(s.auth, { ids, status });
    const statuses = async () => Object.fromEntries((await requests()).map((r) => [String(r.id), r.status]));
    const outingDoor = async (session = s.session) =>
      (await controller.getCompanionTurfBySession(session, outingId)).households.find((h) => h.id === d.doorId);
    const outcomes = async () =>
      (
        await db
          .selectFrom('turf_knocks')
          .select('outcome')
          .where('tenant_id', '=', s.tenantId)
          .where('turf_id', '=', outingId)
          .orderBy('id')
          .execute()
      ).map((k) => k.outcome);

    /** Another approved volunteer, on the outing or on the canvassing turf. */
    async function addVolunteer(turf_id = outingId): Promise<{ id: string; session: string }> {
      const by = { tenant_id: s.tenantId, createdby_id: s.userId, updatedby_id: s.userId };
      const id = rand();
      const home = await db.insertInto('households').values(by).returning('id').executeTakeFirstOrThrow();
      await db
        .insertInto('persons')
        .values({ ...by, id, household_id: String(home.id), first_name: 'Kim', last_name: `Volunteer ${id}` })
        .execute();
      await controller.assignTurf(s.auth, { turf_id, team_id: null, volunteer_person_id: id });
      const volunteer = await db
        .insertInto('companion_volunteers')
        .values({ ...by, person_id: id, status: 'approved' })
        .onConflict((oc) => oc.columns(['tenant_id', 'person_id']).doUpdateSet({ status: 'approved' }))
        .returning('id')
        .executeTakeFirstOrThrow();
      const session = `door-answers-${rand()}`;
      await db
        .insertInto('companion_sessions')
        .values({
          tenant_id: s.tenantId,
          volunteer_id: String(volunteer.id),
          token_hash: hashToken(session),
          expires_at: new Date(Date.now() + 24 * HOUR_MS),
        })
        .execute();
      return { id, session };
    }

    beforeEach(async () => {
      const outing = await controller.addTurf(s.auth, { name: 'Both', campaign_id: s.campaignId, mode: 'delivery' });
      outingId = outing.id;
      await controller.assignTurf(s.auth, { turf_id: outingId, team_id: null, volunteer_person_id: s.volunteerId });
      const by = { tenant_id: s.tenantId, createdby_id: s.userId, updatedby_id: s.userId };
      await db
        .insertInto('turf_households')
        .values({ ...by, turf_id: outingId, household_id: d.doorId, walk_order: 1 })
        .execute();
      signId = (await deliveries.addRequest(s.auth, { household_id: d.doorId, purpose: 'yard_sign' })).id;
      flyerId = (await deliveries.addRequest(s.auth, { household_id: d.doorId, purpose: 'flyer' })).id;
      await db
        .updateTable('delivery_requests')
        .set({ status: 'approved', turf_id: outingId })
        .where('tenant_id', '=', s.tenantId)
        .where('id', 'in', [signId, flyerId])
        .execute();
    });

    it('reopens the flyer the volunteer left and not the sign that staff marked delivered', async () => {
      await staffSet([signId], 'delivered');
      await post([tap(true)], outingId);
      const [ack] = await post([tap(false)], outingId);
      expect(await statuses()).toEqual({ [signId]: 'delivered', [flyerId]: 'approved' });
      expect(ack).toEqual({ op_id: expect.any(String), status: 'applied' });
      expect(await outcomes()).toEqual(['delivered', 'cleared']);
    });

    it('control: reopens both when the volunteer left both', async () => {
      await post([tap(true), tap(false)], outingId);
      expect(await statuses()).toEqual({ [signId]: 'approved', [flyerId]: 'approved' });
    });

    it('leaves a door alone that staff marked delivered, and tells the volunteer', async () => {
      await staffSet([signId, flyerId], 'delivered');
      const undo = tap(false);
      const [ack] = await post([undo], outingId);
      expect(await statuses()).toEqual({ [signId]: 'delivered', [flyerId]: 'delivered' });
      expect(await outcomes()).toEqual([]);
      expect(ack).toMatchObject({ status: 'applied', warning: expect.stringMatching(NOT_YOURS) });
      // The answer was lost and the phone sends the same result again.
      expect((await post([undo], outingId))[0]).toEqual({ ...ack, status: 'duplicate' });
    });

    it('leaves what a colleague delivered, who can take it back', async () => {
      const colleague = await addVolunteer();
      await post([tap(true)], outingId, colleague.session);
      // This volunteer was at the same door too: the first delivery stands and is not theirs.
      const acks = await post([tap(true), tap(false)], outingId);
      expect(await statuses()).toEqual({ [signId]: 'delivered', [flyerId]: 'delivered' });
      expect(acks[1]?.warning).toMatch(NOT_YOURS);
      await post([tap(false)], outingId, colleague.session);
      expect(await statuses()).toEqual({ [signId]: 'approved', [flyerId]: 'approved' });
    });

    it('tells each phone whether its volunteer made the delivery', async () => {
      const colleague = await addVolunteer();
      const both = async () => [
        (await outingDoor())?.delivered_by_you,
        (await outingDoor(colleague.session))?.delivered_by_you,
      ];
      expect(await both()).toEqual([false, false]);
      await staffSet([signId], 'delivered');
      expect(await both()).toEqual([false, false]);
      await post([tap(true)], outingId, colleague.session);
      expect(await both()).toEqual([false, true]);
    });

    it('leaves a request that staff reopened and delivered after the volunteer', async () => {
      await post([tap(true)], outingId);
      await staffSet([signId, flyerId], 'approved');
      await staffSet([signId, flyerId], 'delivered');
      await post([tap(false)], outingId);
      expect(await statuses()).toEqual({ [signId]: 'delivered', [flyerId]: 'delivered' });
    });

    it('takes back a second delivery by the volunteer, but not with an undo from before it', async () => {
      await post([tap(true, hoursAgo(5))], outingId);
      await staffSet([signId, flyerId], 'approved');
      await post([tap(true, hoursAgo(3))], outingId);
      const [late] = await post([tap(false, hoursAgo(4))], outingId);
      expect(late?.warning).toBeUndefined();
      expect(await statuses()).toEqual({ [signId]: 'delivered', [flyerId]: 'delivered' });
      await post([tap(false, hoursAgo(2))], outingId);
      expect(await statuses()).toEqual({ [signId]: 'approved', [flyerId]: 'approved' });
    });

    it('a second undo does not reopen what staff delivered after the first', async () => {
      await post([tap(true), tap(false)], outingId);
      await staffSet([signId, flyerId], 'delivered');
      await post([tap(false)], outingId);
      expect(await statuses()).toEqual({ [signId]: 'delivered', [flyerId]: 'delivered' });
    });

    it('leaves a delivery that staff take over while the undo is being saved', async () => {
      await post([tap(true)], outingId);
      const undo = await db.transaction().execute(async (trx) => {
        await trx
          .updateTable('delivery_requests')
          .set({ delivered_at: new Date(), delivered_by_person_id: null })
          .where('tenant_id', '=', s.tenantId)
          .where('id', 'in', [signId, flyerId])
          .execute();
        const waiting = post([tap(false)], outingId);
        await new Promise((resolve) => setTimeout(resolve, REACHES_THE_LOCK_MS));
        return { waiting };
      });
      const [ack] = await undo.waiting;
      expect(await statuses()).toEqual({ [signId]: 'delivered', [flyerId]: 'delivered' });
      expect(ack?.warning).toMatch(NOT_YOURS);
    });

    it.each([
      { door: 'a delivery outing', turf: () => outingId },
      { door: 'a canvassing turf', turf: () => s.turfId },
    ])('leaves what staff delivered while the delivery from $door was being saved', async ({ turf }) => {
      const delivery = await db.transaction().execute(async (trx) => {
        await trx
          .updateTable('delivery_requests')
          .set({ status: 'delivered', delivered_at: new Date(), delivered_by_person_id: null })
          .where('tenant_id', '=', s.tenantId)
          .where('id', 'in', [signId, flyerId])
          .execute();
        const waiting = post([tap(true)], turf());
        await new Promise((resolve) => setTimeout(resolve, REACHES_THE_LOCK_MS));
        return { waiting };
      });
      expect((await delivery.waiting)[0]?.status).toBe('applied');
      const [ack] = await post([tap(false)], turf());
      expect(await statuses()).toEqual({ [signId]: 'delivered', [flyerId]: 'delivered' });
      expect(ack?.warning).toMatch(NOT_YOURS);
    });

    it('leaves a delivery without a recorded person', async () => {
      await post([tap(true)], outingId);
      await db
        .updateTable('delivery_requests')
        .set({ delivered_at: null, delivered_by_person_id: null })
        .where('tenant_id', '=', s.tenantId)
        .where('id', 'in', [signId, flyerId])
        .execute();
      const [ack] = await post([tap(false)], outingId);
      expect(await statuses()).toEqual({ [signId]: 'delivered', [flyerId]: 'delivered' });
      expect(ack?.warning).toMatch(NOT_YOURS);
    });

    it('still knows the volunteer after their person record was merged into another', async () => {
      const volunteer = await addVolunteer();
      await post([tap(true)], outingId, volunteer.session);
      const home = await db
        .selectFrom('persons')
        .select('household_id')
        .where('tenant_id', '=', s.tenantId)
        .where('id', '=', volunteer.id)
        .executeTakeFirstOrThrow();
      const keptId = rand();
      await db
        .insertInto('persons')
        .values({
          id: keptId,
          tenant_id: s.tenantId,
          household_id: home.household_id,
          first_name: 'Kim',
          last_name: 'Kept',
          createdby_id: s.userId,
          updatedby_id: s.userId,
        })
        .execute();
      await new PersonsRepo().mergePersons({
        tenant_id: s.tenantId,
        user_id: s.userId,
        target_id: keptId,
        source_id: volunteer.id,
      });
      expect(await outingDoor(volunteer.session)).toMatchObject({ delivered_by_you: true });
      await post([tap(false)], outingId, volunteer.session);
      expect(await statuses()).toEqual({ [signId]: 'approved', [flyerId]: 'approved' });
    });

    it('keeps the delivery when the household has asked for the same item again since', async () => {
      await post([tap(true)], outingId);
      const again = await deliveries.addRequest(s.auth, { household_id: d.doorId, purpose: 'yard_sign' });
      const flyerAgain = await deliveries.addRequest(s.auth, { household_id: d.doorId, purpose: 'flyer' });
      const [ack] = await post([tap(false)], outingId);
      expect(ack).toMatchObject({ status: 'applied', warning: expect.stringMatching(/newer request/i) });
      expect(await statuses()).toEqual({
        [signId]: 'delivered',
        [flyerId]: 'delivered',
        [again.id]: 'new',
        [flyerAgain.id]: 'new',
      });
    });

    it('does the same for the sign on the door screen of a canvassing turf', async () => {
      const colleague = await addVolunteer(s.turfId);
      const sign = async () => (await phoneDoor())?.yard_sign;
      await staffSet([signId], 'delivered');
      const [ack] = await post([tap(false)]);
      expect((await statuses())[signId]).toBe('delivered');
      expect(ack?.warning).toMatch(NOT_YOURS);
      expect(await sign()).toMatchObject({ status: 'delivered', delivered_by_you: false });

      await staffSet([signId], 'approved');
      await post([tap(true)], s.turfId, colleague.session);
      expect((await post([tap(false)]))[0]?.warning).toMatch(NOT_YOURS);
      expect((await statuses())[signId]).toBe('delivered');

      await post([tap(false)], s.turfId, colleague.session);
      await post([tap(true)]);
      expect(await sign()).toMatchObject({ status: 'delivered', delivered_by_you: true });
      expect((await post([tap(false)]))[0]?.warning).toBeUndefined();
      expect((await statuses())[signId]).toBe('approved');
    });
  });

  // C1:FIELD-11: what a volunteer wrote was stored and shown to nobody.
  describe('what staff see of a survey', () => {
    const activity = new ActivityController();
    const NOTE = 'Use the side gate; wants to talk about the bus route.';
    const answers = { support: 'supporter', issues: ['Transit', 'Housing'], notes: NOTE };
    const staffDoor = async () =>
      (await controller.getTurfDetail(s.auth, s.turfId)).doors.find((door) => door.household_id === d.doorId);
    const history = async (entity: string, id: string) => (await activity.getActivities(s.tenantId, entity, id)).rows;

    it('shows the note and issues on the door list of the turf, with who said it and who wrote it', async () => {
      const at = hoursAgo(1);
      await survey(d.personId, answers, at);
      expect((await staffDoor())?.survey_notes).toEqual([
        {
          person_name: 'Pat Resident',
          canvasser_name: 'Sam Volunteer',
          recorded_at: at,
          note: NOTE,
          issues: ['Transit', 'Housing'],
        },
      ]);
    });

    it('keeps an earlier note when the survey is saved again, and lists a repeated answer once', async () => {
      await survey(d.personId, answers, hoursAgo(3));
      // The phone does not get notes back, so the saved survey starts with an empty one.
      await survey(d.personId, { ...answers, notes: null, wants_volunteer: true }, hoursAgo(2));
      await survey(d.housemateId, { notes: 'Works nights.' }, hoursAgo(1));
      await survey(null, {}, hoursAgo(0.5));
      expect((await staffDoor())?.survey_notes.map((n) => [n.person_name, n.note, n.issues])).toEqual([
        ['Robin Resident', 'Works nights.', []],
        ['Pat Resident', NOTE, ['Transit', 'Housing']],
      ]);
    });

    it('shows them in the history of the resident and of the household', async () => {
      await survey(d.personId, answers);
      for (const [entity, id] of [
        ['persons', d.personId],
        ['households', d.doorId],
      ] as const) {
        const rows = await history(entity, id);
        expect(rows.map((r) => r.door_survey)).toContainEqual({ note: NOTE, issues: ['Transit', 'Housing'] });
      }
    });

    it('does not show them to somebody limited to another campaign', async () => {
      await survey(d.personId, answers);
      const { id: other } = await db
        .insertInto('campaigns')
        .values({
          id: rand(),
          tenant_id: s.tenantId,
          admin_id: s.userId,
          name: 'Other',
          kind: 'election',
          createdby_id: s.userId,
          updatedby_id: s.userId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const seenFrom = (campaignId: string) =>
        runWithTenant(s.tenantId, async () => JSON.stringify(await history('persons', d.personId)), campaignId);
      expect(await seenFrom(s.campaignId)).toContain('side gate');
      const text = await seenFrom(String(other));
      expect(text).toContain('conversation');
      expect(text).not.toContain('side gate');
      expect(text).not.toContain('Transit');
    });

    it('control: never sends a note to a phone', async () => {
      await survey(d.personId, answers);
      expect(JSON.stringify(await controller.getCompanionTurfBySession(s.session, s.turfId))).not.toContain(
        'side gate',
      );
    });
  });

  // A11-1: "Nobody home" tapped by mistake and tapped again also removed the household survey before it.
  describe('a door result taken back after a household survey', () => {
    const NOTE = 'Bus route';
    const doorOp = (type: 'door_outcome' | 'clear_outcome', recordedAt: string) => ({
      op_id: `door-op-${s.tenantId}-${String(++opCount).padStart(6, '0')}`,
      type,
      recorded_at: recordedAt,
      payload: { household_id: d.doorId, ...(type === 'door_outcome' ? { outcome: 'no_answer' } : {}) },
    });
    const household = { support: 'supporter', notes: NOTE };
    const staffDoor = async () =>
      (await controller.getTurfDetail(s.auth, s.turfId)).doors.find((door) => door.household_id === d.doorId);
    const conversations = async () => (await controller.getFieldReport(s.auth, { range: 'campaign' })).conversations;

    it('leaves the survey on the turf page, in the totals and on the household page', async () => {
      const before = await conversations();
      await survey(null, household, hoursAgo(3));
      await post([doorOp('door_outcome', hoursAgo(2)), doorOp('clear_outcome', hoursAgo(1))]);
      expect(await staffDoor()).toMatchObject({
        status: 'conversation',
        attempts: 1,
        last_outcome: 'conversation',
        survey_notes: [{ note: NOTE }],
      });
      expect((await conversations()) - before).toBe(1);
      expect(await households().getLastCanvass(d.doorId)).toMatchObject({ outcome: 'conversation' });
    });

    it('leaves the survey on the phone, and takes back only the result', async () => {
      await survey(null, household, hoursAgo(3));
      await post([doorOp('door_outcome', hoursAgo(2))]);
      expect(await phoneDoor()).toMatchObject({ door_outcome: 'no_answer', hh_survey: { support: 'supporter' } });
      const undone = hoursAgo(1);
      await post([doorOp('clear_outcome', undone)]);
      expect(await phoneDoor()).toMatchObject({
        door_outcome: null,
        hh_survey: { support: 'supporter' },
        door_recorded_at: undone,
      });
    });

    it('control: a door with only that result is not visited again', async () => {
      await post([doorOp('door_outcome', hoursAgo(2)), doorOp('clear_outcome', hoursAgo(1))]);
      expect(await staffDoor()).toMatchObject({ status: 'not_yet', attempts: 0, last_outcome: null });
      expect(await phoneDoor()).toMatchObject({ door_outcome: null, hh_survey: null });
    });
  });

  // C1:FIELD-9: a delivery was counted as a door where nobody answered.
  describe('deliveries in the field report', () => {
    const knock = (outcome: 'delivered' | 'undeliverable' | 'no_answer' | 'conversation') =>
      db
        .insertInto('turf_knocks')
        .values({
          tenant_id: s.tenantId,
          turf_id: s.turfId,
          household_id: d.doorId,
          outcome,
          source: 'companion',
          canvasser_name: 'Sam Volunteer',
          createdby_id: s.userId,
          updatedby_id: s.userId,
        })
        .execute();
    const read = async () => {
      const report = await controller.getFieldReport(s.auth, { range: 'today' });
      const today = await controller.getInFieldToday(s.auth);
      const day = report.perDay.at(-1);
      return {
        doors: report.doors,
        noAnswer: report.responseMix.no_answer,
        deliveries: report.deliveries,
        dayNoAnswer: day?.no_answer ?? 0,
        dayDeliveries: day?.deliveries ?? 0,
        todayNoAnswer: today.responseMix.no_answer,
      };
    };
    beforeEach(async () => {
      await db.deleteFrom('turf_knocks').where('tenant_id', '=', s.tenantId).execute();
    });

    it('control: a door nobody opened counts as no answer', async () => {
      await knock('no_answer');
      expect(await read()).toEqual({
        doors: 1,
        noAnswer: 1,
        deliveries: 0,
        dayNoAnswer: 1,
        dayDeliveries: 0,
        todayNoAnswer: 1,
      });
    });

    it('counts a delivery, made or not, as a result at the door and not as no answer', async () => {
      await knock('delivered');
      await knock('undeliverable');
      expect(await read()).toEqual({
        doors: 1,
        noAnswer: 0,
        deliveries: 2,
        dayNoAnswer: 0,
        dayDeliveries: 2,
        todayNoAnswer: 0,
      });
      const { content } = await controller.exportFieldReportCsv(s.auth, { range: 'today' });
      expect(content.split('\n').find((line) => line.startsWith('By day'))).toMatch(/^By day,[\d-]+,1,0,$/);
    });

    it('leaves deliveries out of the contact rate', async () => {
      const rate = async () => (await controller.getFieldReport(s.auth, { range: 'today' })).contactRatePct;
      await knock('delivered');
      expect(await rate()).toBe(0);
      await knock('conversation');
      await knock('no_answer');
      expect(await rate()).toBe(50);
    });

    it('leaves deliveries out of the hours in which doors answer', async () => {
      const visits = async () =>
        (await controller.getFieldReport(s.auth, { range: 'today' })).byHour.reduce((sum, h) => sum + h.attempts, 0);
      const hours = async () => (await controller.getFieldReport(s.auth, { range: 'today' })).byHour.length;
      await knock('delivered');
      await knock('undeliverable');
      expect(await hours()).toBe(0);
      await knock('conversation');
      await knock('no_answer');
      expect(await visits()).toBe(2);
    });
  });

  // S6:FIELD-1, O1:OFF-4: the phone compares these times with those of its own unsent results.
  describe('when a result was recorded, as the phone reads it', () => {
    const doorOp = (type: 'door_outcome' | 'clear_outcome', recordedAt: string) => ({
      op_id: `door-op-${s.tenantId}-${String(++opCount).padStart(6, '0')}`,
      type,
      recorded_at: recordedAt,
      payload: { household_id: d.doorId, ...(type === 'door_outcome' ? { outcome: 'refused' } : {}) },
    });

    it('is the time at the door, for the door and for each resident', async () => {
      const [atDoor, talked] = [hoursAgo(3), hoursAgo(2)];
      await post([doorOp('door_outcome', atDoor)]);
      await survey(d.personId, { support: 'supporter' }, talked);
      const door = await phoneDoor();
      expect(door?.door_recorded_at).toBe(atDoor);
      expect(door?.people.map((p) => [p.id, p.recorded_at]).sort()).toEqual(
        [
          [d.personId, talked],
          [d.housemateId, null],
        ].sort(),
      );
    });

    it('is the time of the undo once a door result was taken back, and null when nothing was recorded', async () => {
      expect((await phoneDoor())?.door_recorded_at).toBeNull();
      const undone = hoursAgo(1);
      await post([doorOp('door_outcome', hoursAgo(3)), doorOp('clear_outcome', undone)]);
      expect(await phoneDoor()).toMatchObject({ door_outcome: null, door_recorded_at: undone });
    });
  });

  // G8-6: the result stays in the turf's progress without its resident, so the phone must not say "not visited".
  describe('after a resident is deleted', () => {
    const record = async (personId: string, result: string, recordedAt: string) => {
      const [ack] = await post([
        {
          op_id: `door-op-${s.tenantId}-${String(++opCount).padStart(6, '0')}`,
          type: 'person_result',
          recorded_at: recordedAt,
          payload: { household_id: d.doorId, person_id: personId, result },
        },
      ]);
      expect(ack?.status).toBe('applied');
    };

    it.each(['not_home', 'deceased', 'data_error'])(
      'the door still counts as visited when their result was "%s"',
      async (result) => {
        await record(d.personId, result, hoursAgo(1));
        expect((await phoneDoor())?.door_outcome, 'control: the result belongs to the resident').toBeNull();
        await persons().delete(d.personId);
        expect((await phoneDoor())?.door_outcome).toBe('no_answer');
      },
    );

    it('the door keeps what was recorded for somebody who still lives there', async () => {
      await survey(d.housemateId, { support: 'supporter' }, hoursAgo(2));
      await record(d.personId, 'not_home', hoursAgo(1));
      await persons().delete(d.personId);
      const door = await phoneDoor();
      expect(door?.door_outcome).toBeNull();
      expect(door?.people.map((p) => p.result)).toEqual(['canvassed']);
    });

    it('the door keeps a survey of the whole household', async () => {
      await survey(null, { support: 'supporter' }, hoursAgo(2));
      await record(d.personId, 'not_home', hoursAgo(1));
      await persons().delete(d.personId);
      expect(await phoneDoor()).toMatchObject({ door_outcome: null, hh_survey: { support: 'supporter' } });
    });
  });

  // O1:OFF-3: the phone stores this with each unsent result to know whose it is.
  it('tells the phone which volunteer it is by an id that stays when their name is corrected', async () => {
    const { id } = await db
      .selectFrom('companion_volunteers')
      .select('id')
      .where('tenant_id', '=', s.tenantId)
      .where('person_id', '=', s.volunteerId)
      .executeTakeFirstOrThrow();
    const read = async () => {
      const turf = await controller.getCompanionTurfBySession(s.session, s.turfId);
      const choices = await controller.getMyTurfs(s.session);
      return { name: turf.canvasser_name, turf: turf.volunteer_id, choices: choices.volunteer_id };
    };
    expect(await read()).toEqual({ name: 'Sam Volunteer', turf: String(id), choices: String(id) });

    const rename = (last_name: string) => persons().update({ id: s.volunteerId, data: { last_name } });
    await rename('Osei');
    try {
      expect(await read()).toEqual({ name: 'Sam Osei', turf: String(id), choices: String(id) });
    } finally {
      await rename('Volunteer');
    }
  });

  // O1:OFF-9, P4:DATA-1
  describe('a failure on the server side', () => {
    const noAnswer = () => ({
      op_id: `door-op-${s.tenantId}-na-${++opCount}`,
      type: 'door_outcome',
      payload: { household_id: d.doorId, outcome: 'no_answer' },
    });

    it('leaves the result without an answer, logs the error, and saves the others and the resend', async () => {
      const deadlock = Object.assign(new Error('deadlock detected'), { code: '40P01' });
      vi.spyOn(UserActivityRepo.prototype, 'log').mockRejectedValueOnce(deadlock);
      const logged = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
      const [first, second] = [noAnswer(), noAnswer()];

      expect((await post([first, second])).map((a) => [a.op_id, a.status])).toEqual([[second.op_id, 'applied']]);
      expect(logged).toHaveBeenCalledWith(expect.objectContaining({ err: deadlock }), expect.any(String));
      expect((await post([first])).map((a) => a.status)).toEqual(['applied']);
    });

    it('control: a result the app itself refuses is still answered as refused', async () => {
      const op = { ...noAnswer(), payload: { household_id: rand(), outcome: 'no_answer' } };
      expect(await post([op])).toEqual([
        { op_id: op.op_id, status: 'rejected', error: 'That household is not part of this turf.' },
      ]);
    });
  });
});
