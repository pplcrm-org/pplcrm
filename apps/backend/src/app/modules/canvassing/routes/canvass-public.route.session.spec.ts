import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../../lib/base.repo';
import { trackRequestScope } from '../../../lib/request-scope';
import { generateToken, hashToken } from '../../../lib/token-hash';
import canvassPublicRoute from './canvass-public.route';

/**
 * The volunteer addresses that take only a device session, against the real database: picking a turf,
 * claiming one, sharing a location, claiming a street and ending a shift.
 *
 * A volunteer has no account, and these addresses record where a person is standing. So each refusal
 * is checked by what was written, not only by its status.
 */

const db = BaseRepository.dbInstance;
const rand = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);
const HERE = { lat: 45.4215, lng: -75.6972, accuracy_m: 12 };

interface Volunteer {
  personId: string;
  session: string;
}

interface Workspace {
  tenantId: string;
  userId: string;
  campaignId: string;
  /** Assigned to `sam`. */
  mine: string;
  /** Opens `mine` at /t/<link>. */
  link: string;
  /** The one door on `mine`. */
  door: string;
  /** In the same campaign, assigned to nobody. */
  free: string;
  retired: string;
  /** In another campaign of the same workspace. */
  otherCampaign: string;
  sam: Volunteer;
  /** Approved, with no turf. */
  kim: Volunteer;
}

async function volunteer(tenantId: string, userId: string, householdId: string, name: string): Promise<Volunteer> {
  const personId = rand();
  const session = generateToken();
  const by = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
  await db
    .insertInto('persons')
    .values({ ...by, id: personId, household_id: householdId, first_name: name, last_name: 'Volunteer' })
    .execute();
  const row = await db
    .insertInto('companion_volunteers')
    .values({ ...by, person_id: personId, status: 'approved' })
    .returning('id')
    .executeTakeFirstOrThrow();
  await db
    .insertInto('companion_sessions')
    .values({
      tenant_id: tenantId,
      volunteer_id: String(row.id),
      token_hash: hashToken(session),
      expires_at: new Date(Date.now() + 3_600_000),
    })
    .execute();
  return { personId, session };
}

async function workspace(): Promise<Workspace> {
  const tenantId = rand();
  const userId = rand();
  const campaignId = rand();
  const secondCampaign = rand();
  const householdId = rand();
  const by = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
  await db
    .insertInto('tenants')
    .values({
      id: tenantId,
      name: `Workspace ${tenantId}`,
      subscription_plan: 'grassroots',
      campaign_addon_status: 'active',
    })
    .execute();
  await db
    .insertInto('authusers')
    .values({
      ...by,
      id: userId,
      email: `staff-${userId}@example.com`,
      password: 'x',
      first_name: 'Avery',
      last_name: 'Staff',
      role: 'admin',
      verified: true,
    })
    .execute();
  for (const [id, name] of [
    [campaignId, 'Ward 4'],
    [secondCampaign, 'Ward 9'],
  ] as const)
    await db
      .insertInto('campaigns')
      .values({ ...by, id, admin_id: userId, name })
      .execute();
  await db
    .insertInto('households')
    .values({ ...by, id: householdId, campaign_id: campaignId })
    .execute();
  const turf = async (name: string, campaign_id: string, status: 'active' | 'draft' | 'retired'): Promise<string> => {
    const id = rand();
    await db
      .insertInto('turfs')
      .values({ ...by, id, campaign_id, name, status })
      .execute();
    return id;
  };
  const mine = await turf('Elm Street', campaignId, 'active');
  const free = await turf('Oak Street', campaignId, 'draft');
  const retired = await turf('Ash Street', campaignId, 'retired');
  const otherCampaign = await turf('Fir Street', secondCampaign, 'draft');
  const link = generateToken();
  await db
    .insertInto('turf_households')
    .values({ ...by, turf_id: mine, household_id: householdId, walk_order: 1 })
    .execute();
  const sam = await volunteer(tenantId, userId, householdId, 'Sam');
  const kim = await volunteer(tenantId, userId, householdId, 'Kim');
  await db
    .insertInto('turf_assignments')
    .values({
      ...by,
      turf_id: mine,
      token_hash: hashToken(link),
      status: 'active',
      volunteer_person_id: sam.personId,
    })
    .execute();
  return { tenantId, userId, campaignId, mine, link, door: householdId, free, retired, otherCampaign, sam, kim };
}

async function remove(tenantId: string): Promise<void> {
  await db.updateTable('tenants').set({ admin_id: null, createdby_id: null }).where('id', '=', tenantId).execute();
  for (const table of [
    'background_jobs',
    'companion_sessions',
    'companion_volunteers',
    'canvass_location_pings',
    'canvass_shifts',
    'turf_segment_claims',
    'turf_knocks',
    'turf_households',
    'turf_assignments',
    'turfs',
    'user_activity',
    'settings',
    'persons',
    'households',
    'campaigns',
    'authusers',
  ] as const)
    await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
}

describe('volunteer addresses that take a device session', () => {
  let app: FastifyInstance;
  let ours: Workspace;
  let theirs: Workspace;

  beforeAll(async () => {
    app = Fastify({ logger: false });
    trackRequestScope(app);
    await app.register(canvassPublicRoute);
    await app.ready();
  });
  afterAll(() => app.close());
  beforeEach(async () => {
    ours = await workspace();
    theirs = await workspace();
  });
  afterEach(async () => {
    await remove(ours.tenantId);
    await remove(theirs.tenantId);
  });

  const ask = async (method: 'GET' | 'POST', url: string, session: string | null, payload?: object) => {
    const res = await app.inject({
      method,
      url,
      payload,
      headers: session == null ? {} : { 'x-companion-session': session },
    });
    return { status: res.statusCode, body: res.json() };
  };
  const pings = (tenantId: string) =>
    db.selectFrom('canvass_location_pings').selectAll().where('tenant_id', '=', tenantId).execute();
  const shifts = (tenantId: string) =>
    db.selectFrom('canvass_shifts').selectAll().where('tenant_id', '=', tenantId).orderBy('id').execute();
  const claims = (tenantId: string) =>
    db.selectFrom('turf_segment_claims').selectAll().where('tenant_id', '=', tenantId).execute();
  const turfsOf = async (v: Volunteer): Promise<string[]> =>
    (
      await db
        .selectFrom('turf_assignments')
        .select('turf_id')
        .where('tenant_id', '=', ours.tenantId)
        .where('volunteer_person_id', '=', v.personId)
        .where('status', '=', 'active')
        .execute()
    ).map((row) => String(row.turf_id));

  describe('who may use them', () => {
    const everyAddress = (): readonly (readonly ['GET' | 'POST', string, object | undefined])[] => [
      ['GET', '/my-turfs', undefined],
      ['GET', `/turf/${ours.mine}`, undefined],
      ['POST', '/claim', { turf_id: ours.free }],
      ['POST', `/turf/${ours.mine}/segment`, { street_key: 'elm', street: 'Elm Street' }],
      ['POST', `/turf/${ours.mine}/location`, HERE],
      ['POST', `/turf/${ours.mine}/results`, { ops: [{ op_id: 'spec-op-00000001' }] }],
      ['POST', '/shift/end', undefined],
    ];
    const nothingWritten = async (): Promise<void> => {
      expect(await pings(ours.tenantId)).toEqual([]);
      expect(await shifts(ours.tenantId)).toEqual([]);
      expect(await claims(ours.tenantId)).toEqual([]);
      expect(await turfsOf(ours.sam)).toEqual([ours.mine]);
    };

    it.each(['none', 'unknown', 'revoked', 'expired'])('refuses a device whose session is %s', async (kind) => {
      const change = kind === 'revoked' ? { revoked_at: new Date() } : { expires_at: new Date(Date.now() - 1000) };
      if (kind === 'revoked' || kind === 'expired')
        await db.updateTable('companion_sessions').set(change).where('tenant_id', '=', ours.tenantId).execute();
      const session = kind === 'none' ? null : kind === 'unknown' ? generateToken() : ours.sam.session;
      for (const [method, url, payload] of everyAddress())
        expect((await ask(method, url, session, payload)).status, `${method} ${url}`).toBe(401);
      await nothingWritten();
    });

    it.each(['verified', 'revoked'] as const)('refuses a volunteer whose status is %s', async (status) => {
      await db.updateTable('companion_volunteers').set({ status }).where('tenant_id', '=', ours.tenantId).execute();
      for (const [method, url, payload] of everyAddress())
        expect((await ask(method, url, ours.sam.session, payload)).status, `${method} ${url}`).toBe(403);
      await nothingWritten();
    });
  });

  // The add-on is bought by the month, so it can end while a volunteer is at a door.
  describe('a workspace without the Campaign add-on', () => {
    const setAddon = (status: string | null) =>
      db.updateTable('tenants').set({ campaign_addon_status: status }).where('id', '=', ours.tenantId).execute();
    const doors = (): readonly (readonly ['GET' | 'POST', string, object | undefined])[] => [
      ['GET', `/t/${ours.link}`, undefined],
      ['GET', `/turf/${ours.mine}`, undefined],
      ['GET', '/my-turfs', undefined],
      ['POST', '/claim', { turf_id: ours.free }],
    ];
    const OFF = { status: 403, body: { error: 'This workspace has turned off its volunteer app.' } };

    it.each([null, 'canceled', 'unpaid'])('hands out no doors and no turfs (status: %s)', async (status) => {
      await setAddon(status);
      for (const [method, url, payload] of doors())
        expect(await ask(method, url, ours.sam.session, payload), `${method} ${url}`).toEqual(OFF);
      expect(await turfsOf(ours.sam)).toEqual([ours.mine]);
    });

    it('does not open with the Movement plan alone', async () => {
      await setAddon(null);
      await db.updateTable('tenants').set({ subscription_plan: 'movement' }).where('id', '=', ours.tenantId).execute();
      expect(await ask('GET', `/turf/${ours.mine}`, ours.sam.session)).toEqual(OFF);
    });

    it.each(['active', 'past_due'])('works while the add-on is %s, also after it was off', async (status) => {
      await setAddon(null);
      await setAddon(status);
      for (const [method, url, payload] of doors())
        expect((await ask(method, url, ours.sam.session, payload)).status, `${method} ${url}`).toBe(200);
    });

    it.each(['link', 'session'] as const)('still saves the results a phone had recorded (by %s)', async (by) => {
      await setAddon(null);
      const op = {
        op_id: `op-${rand()}-${rand()}`,
        type: 'door_outcome',
        payload: { household_id: ours.door, outcome: 'no_answer' },
      };
      const url = by === 'link' ? `/t/${ours.link}/results` : `/turf/${ours.mine}/results`;
      expect((await ask('POST', url, ours.sam.session, { ops: [op] })).status).toBe(200);
      const saved = await db
        .selectFrom('turf_knocks')
        .select(['household_id', 'outcome'])
        .where('tenant_id', '=', ours.tenantId)
        .execute();
      expect(saved.map((k) => [String(k.household_id), k.outcome])).toEqual([[ours.door, 'no_answer']]);
    });

    it('changes nothing for another workspace', async () => {
      await setAddon(null);
      expect((await ask('GET', `/turf/${theirs.mine}`, theirs.sam.session)).status).toBe(200);
    });
  });

  // Everyone at a launch on one venue's wifi shares an address, so the limit that stops one phone may
  // not stop the others.
  describe('how many requests they accept', () => {
    const PER_DEVICE = 120;
    const PER_ADDRESS = 600;
    const MINUTE = 60_000;
    let address = 0;

    beforeEach(() => {
      address += 1;
      // Only the clock: the database driver needs real timers.
      vi.useFakeTimers({ toFake: ['Date'] });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    const askFrom = async (session: string | null): Promise<number> =>
      (
        await app.inject({
          method: 'GET',
          url: '/my-turfs',
          remoteAddress: `203.0.113.${address}`,
          headers: session == null ? {} : { 'x-companion-session': session },
        })
      ).statusCode;
    const askTimes = async (count: number, session: string | null): Promise<Set<number>> => {
      const seen = new Set<number>();
      for (let i = 0; i < count; i++) seen.add(await askFrom(session));
      return seen;
    };

    it('stops the one phone that sends too many, and accepts it again a minute later', async () => {
      expect(await askTimes(PER_DEVICE, ours.sam.session)).toEqual(new Set([200]));
      expect(await askTimes(5, ours.sam.session)).toEqual(new Set([429]));
      expect(await askFrom(ours.kim.session)).toBe(200);
      vi.setSystemTime(Date.now() + MINUTE);
      expect(await askFrom(ours.sam.session)).toBe(200);
    });

    it('stops an address that keeps trying sessions, and does not count what it refused', async () => {
      expect(await askTimes(PER_ADDRESS, null)).toEqual(new Set([401]));
      vi.setSystemTime(Date.now() + MINUTE / 2);
      expect(await askTimes(PER_ADDRESS + 1, ours.sam.session)).toEqual(new Set([429]));
      vi.setSystemTime(Date.now() + MINUTE / 2);
      expect(await askFrom(ours.sam.session)).toBe(200);
    });
  });

  describe('choosing a turf', () => {
    const available = (body: { available: { turf_id: string }[] }): string[] => body.available.map((t) => t.turf_id);

    it('lists their own turfs and the free ones of the same campaign, and no others', async () => {
      const { status, body } = await ask('GET', '/my-turfs', ours.sam.session);
      expect(status).toBe(200);
      expect(body.mine.map((t: { turf_id: string }) => t.turf_id)).toEqual([ours.mine]);
      expect(available(body)).toEqual([ours.free]);
    });

    it('offers nothing to claim to a volunteer who must be assigned', async () => {
      await db
        .updateTable('companion_volunteers')
        .set({ can_roam: false })
        .where('tenant_id', '=', ours.tenantId)
        .execute();
      const { body } = await ask('GET', '/my-turfs', ours.sam.session);
      expect([body.may_roam, body.available]).toEqual([false, []]);
      expect((await ask('POST', '/claim', ours.sam.session, { turf_id: ours.free })).status).toBe(403);
      expect(await turfsOf(ours.sam)).toEqual([ours.mine]);
    });

    it('gives them a free turf once, however often they tap', async () => {
      const claim = () => ask('POST', '/claim', ours.sam.session, { turf_id: ours.free });
      expect(await claim()).toEqual({ status: 200, body: { turf_id: ours.free } });
      expect((await claim()).status).toBe(200);
      expect((await turfsOf(ours.sam)).sort()).toEqual([ours.mine, ours.free].sort());
      expect((await ask('GET', `/turf/${ours.free}`, ours.sam.session)).status).toBe(200);
    });

    it.each([
      ['of another campaign', 403, () => ours.otherCampaign],
      ['that is retired', 400, () => ours.retired],
      ['of another workspace', 404, () => theirs.free],
    ])('refuses a turf %s', async (_case, status, turfId) => {
      expect((await ask('POST', '/claim', ours.sam.session, { turf_id: turfId() })).status).toBe(status);
      expect(await turfsOf(ours.sam)).toEqual([ours.mine]);
    });

    it.each([{}, { turf_id: 7 }, { turf_id: ' ' }])('refuses %j', async (payload) => {
      expect(await ask('POST', '/claim', ours.sam.session, payload)).toEqual({
        status: 400,
        body: { error: 'Pick a turf to start on.' },
      });
    });
  });

  describe('sharing a location', () => {
    it('records the place against the volunteer and their open shift', async () => {
      const url = `/turf/${ours.mine}/location`;
      expect(await ask('POST', url, ours.sam.session, HERE)).toEqual({ status: 200, body: { ok: true } });
      await ask('POST', url, ours.sam.session, HERE);
      const [shift, ...more] = await shifts(ours.tenantId);
      expect(more).toEqual([]);
      expect(shift).toMatchObject({ location_state: 'sharing', ended_at: null });
      const rows = await pings(ours.tenantId);
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({ lat: HERE.lat, lng: HERE.lng });
      expect(String(rows[0]?.volunteer_person_id)).toBe(ours.sam.personId);
      expect(String(rows[0]?.shift_id)).toBe(String(shift?.id));
    });

    it('stores no place when the phone does not share one', async () => {
      expect((await ask('POST', `/turf/${ours.mine}/location`, ours.sam.session, { denied: true })).status).toBe(200);
      expect(await pings(ours.tenantId)).toEqual([]);
      expect(await shifts(ours.tenantId)).toMatchObject([{ location_state: 'off', last_lat: null, last_lng: null }]);
    });

    it('is refused on a turf the volunteer does not hold, in this workspace or another', async () => {
      for (const [who, turfId] of [
        [ours.sam, ours.free],
        [ours.kim, ours.mine],
        [ours.sam, theirs.mine],
      ] as const) {
        const { status } = await ask('POST', `/turf/${turfId}/location`, who.session, HERE);
        expect([403, 404]).toContain(status);
      }
      for (const tenantId of [ours.tenantId, theirs.tenantId]) {
        expect(await pings(tenantId)).toEqual([]);
        expect(await shifts(tenantId)).toEqual([]);
      }
    });

    it.each([{ lat: 90.1, lng: 0 }, { lat: 0, lng: -180.1 }, { lat: '45', lng: 0 }, { denied: false }, {}])(
      'refuses %j',
      async (payload) => {
        expect((await ask('POST', `/turf/${ours.mine}/location`, ours.sam.session, payload)).status).toBe(400);
        expect(await pings(ours.tenantId)).toEqual([]);
      },
    );
  });

  describe('a turf that staff retired', () => {
    const RETIRED = 'This turf was retired. Tell your organizer what you recorded.';
    /** One door result, as a phone that had no signal sends it later. */
    const results = (): object => ({
      ops: [
        { op_id: `op-${rand()}-${rand()}`, type: 'door_outcome', payload: { household_id: '1', outcome: 'no_answer' } },
      ],
    });
    const retire = async (turfId: string): Promise<void> => {
      const where = { tenant: ours.tenantId, turf: turfId };
      await db
        .updateTable('turf_assignments')
        .set({ status: 'revoked' })
        .where('tenant_id', '=', where.tenant)
        .where('turf_id', '=', where.turf)
        .execute();
      await db
        .updateTable('turfs')
        .set({ status: 'retired' })
        .where('tenant_id', '=', where.tenant)
        .where('id', '=', where.turf)
        .execute();
    };

    it('answers 410 to the volunteer who was on it, for its doors and for results recorded before', async () => {
      await retire(ours.mine);

      expect(await ask('GET', `/turf/${ours.mine}`, ours.sam.session)).toEqual({
        status: 410,
        body: { error: RETIRED },
      });
      expect(await ask('POST', `/turf/${ours.mine}/results`, ours.sam.session, results())).toEqual({
        status: 410,
        body: { error: RETIRED },
      });
    });

    it('answers 404 to a volunteer who was never on it, as for a turf that does not exist', async () => {
      await retire(ours.mine);

      expect((await ask('GET', `/turf/${ours.mine}`, ours.kim.session)).status).toBe(404);
      expect((await ask('GET', `/turf/${ours.retired}`, ours.sam.session)).status).toBe(404);
      expect((await ask('GET', '/turf/999999999', ours.sam.session)).status).toBe(404);
    });

    it('answers 404 to a volunteer who was taken off a turf that is still in use', async () => {
      await db
        .updateTable('turf_assignments')
        .set({ status: 'revoked' })
        .where('tenant_id', '=', ours.tenantId)
        .where('turf_id', '=', ours.mine)
        .execute();

      expect((await ask('POST', `/turf/${ours.mine}/results`, ours.sam.session, results())).status).toBe(404);
    });
  });

  it('a street is claimed and released by the volunteer on that turf only', async () => {
    const url = `/turf/${ours.mine}/segment`;
    expect([403, 404]).toContain((await ask('POST', url, ours.kim.session, { street_key: 'elm' })).status);
    expect([403, 404]).toContain((await ask('POST', url, theirs.sam.session, { street_key: 'elm' })).status);
    expect(await claims(ours.tenantId)).toEqual([]);

    const taken = await ask('POST', url, ours.sam.session, { street_key: 'elm', street: 'Elm Street' });
    expect(taken.status).toBe(200);
    expect(await claims(ours.tenantId)).toMatchObject([
      { street_key: 'elm', street_label: 'Elm Street', canvasser_name: 'Sam Volunteer', released_at: null },
    ]);
    expect((await ask('POST', url, ours.sam.session, { street_key: null })).status).toBe(200);
    expect((await claims(ours.tenantId)).filter((claim) => claim.released_at == null)).toEqual([]);
    expect((await ask('POST', url, ours.sam.session, {})).status).toBe(400);
  });

  it("ending a shift ends the volunteer's own shift and nobody else's", async () => {
    await ask('POST', '/claim', ours.kim.session, { turf_id: ours.free });
    for (const [who, turfId] of [
      [ours.sam, ours.mine],
      [ours.kim, ours.free],
      [theirs.sam, theirs.mine],
    ] as const)
      expect((await ask('POST', `/turf/${turfId}/location`, who.session, HERE)).status).toBe(200);

    expect(await ask('POST', '/shift/end', ours.sam.session)).toEqual({ status: 200, body: { ok: true } });

    const after = [...(await shifts(ours.tenantId)), ...(await shifts(theirs.tenantId))];
    expect(after.map((shift) => [String(shift.volunteer_person_id), shift.end_reason])).toEqual([
      [ours.sam.personId, 'finished'],
      [ours.kim.personId, null],
      [theirs.sam.personId, null],
    ]);
  });
});
