import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { CoverageRequestType, IAuthKeyPayload } from '@common';
import { COVERAGE_MAX_DOORS } from '@common';

import { BaseRepository } from '../../lib/base.repo';
import { purgeCanvassPingsForTenant } from '../../jobs/handlers/canvass-live.handlers';
import { hashToken } from '../../lib/token-hash';
import { DeliveriesController } from '../deliveries/controller';
import { HouseholdsController } from '../households/controller';
import { CanvassingController, type CoverageFull } from './controller';
import { resolveTurfBoundary } from './lib/turf-boundary';
import { TurfKnocksRepo } from './repositories/turf-knocks.repo';

type Db = typeof BaseRepository.dbInstance;

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

interface Seed {
  tenantId: string;
  userId: string;
  campaignId: string;
  listId: string;
  /** The boundary map the seeded doors' area rows point at. */
  boundarySetId: string;
  householdIds: string[];
  /** The volunteer the Companion link is assigned to (not a list member). */
  volunteerPersonId: string;
  /** A second volunteer, for the group-canvassing tests. */
  volunteer2PersonId: string;
  /** Residents of householdIds[0], for person-level survey tests. */
  residentIds: string[];
}

/**
 * Seed a tenant plus a static household list of geocoded doors spread across two boundary areas.
 *
 * The areas come from a `boundary_sets` row and one `household_districts` row per household, which
 * is where the turf cutter reads them from. `households.ward` is not written at all — it is the
 * column this change stopped using.
 */
async function seed(db: Db, opts: { geocoded: number; ungeocoded: number }): Promise<Seed> {
  const tenantId = rand();
  const userId = rand();
  const campaignId = rand();
  const listId = rand();

  await db
    .insertInto('tenants')
    .values({ id: tenantId, name: 'Canvass Test', subscription_plan: 'grassroots', campaign_addon_status: 'active' })
    .execute();
  await db
    .insertInto('authusers')
    .values({
      id: userId,
      tenant_id: tenantId,
      email: `t-${userId}@example.com`,
      password: 'x',
      first_name: 'T',
      last_name: 'U',
      verified: true,
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();
  await db
    .insertInto('campaigns')
    .values({
      id: campaignId,
      tenant_id: tenantId,
      admin_id: userId,
      name: 'C',
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();
  await db.updateTable('tenants').set({ admin_id: userId, createdby_id: userId }).where('id', '=', tenantId).execute();
  await db
    .insertInto('lists')
    .values({
      id: listId,
      tenant_id: tenantId,
      campaign_id: campaignId,
      name: 'Persuasion universe',
      object: 'households',
      is_dynamic: false,
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();

  // The map the turfs are cut against. `jurisdiction: 'other'` and a null region match the seeded
  // campaign, which declares no office — the default every campaign that predates jurisdictions
  // has. Role 'subdivision' is what the resolver prefers.
  //
  // `boundary_sets.id` is GENERATED ALWAYS, so unlike the older tables in this seed it cannot be
  // given an id; the generated one is read back instead.
  const boundarySet = await db
    .insertInto('boundary_sets')
    .values({
      tenant_id: tenantId,
      slug: `test-areas-${rand()}`,
      label: 'Test areas',
      jurisdiction: 'other',
      role: 'subdivision',
      source: 'drawn',
      feature_count: 2,
      createdby_id: userId,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const boundarySetId = String(boundarySet.id);

  const householdIds: string[] = [];
  for (let i = 0; i < opts.geocoded; i++) {
    const hid = rand();
    householdIds.push(hid);
    await db
      .insertInto('households')
      .values({
        id: hid,
        tenant_id: tenantId,
        campaign_id: campaignId,
        createdby_id: userId,
        updatedby_id: userId,
        street_num: String(100 + i),
        street1: 'Main St',
        city: 'Springfield',
        state: 'IL',
        zip: '62701',
        lat: 41.85 + (i % 8) * 0.001,
        lng: -87.69 + Math.floor(i / 8) * 0.001,
        geocoding_status: 'success',
      })
      .execute();
    await db
      .insertInto('household_districts')
      .values({
        tenant_id: tenantId,
        household_id: hid,
        set_id: boundarySetId,
        name: i % 2 === 0 ? 'W1' : 'W2',
      })
      .execute();
    await db
      .insertInto('map_lists_households')
      .values({ tenant_id: tenantId, list_id: listId, household_id: hid, createdby_id: userId, updatedby_id: userId })
      .execute();
  }
  for (let i = 0; i < opts.ungeocoded; i++) {
    const hid = rand();
    householdIds.push(hid);
    await db
      .insertInto('households')
      .values({ id: hid, tenant_id: tenantId, campaign_id: campaignId, createdby_id: userId, updatedby_id: userId })
      .execute();
    await db
      .insertInto('map_lists_households')
      .values({ tenant_id: tenantId, list_id: listId, household_id: hid, createdby_id: userId, updatedby_id: userId })
      .execute();
  }

  // The volunteer holding the Companion link (own household, not in the list).
  const volunteerHouseholdId = rand();
  const volunteerPersonId = rand();
  await db
    .insertInto('households')
    .values({
      id: volunteerHouseholdId,
      tenant_id: tenantId,
      campaign_id: campaignId,
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();
  await db
    .insertInto('persons')
    .values({
      id: volunteerPersonId,
      tenant_id: tenantId,
      household_id: volunteerHouseholdId,
      first_name: 'Sam',
      last_name: 'Volunteer',
      email: 'sam@example.com',
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();

  // A second volunteer, so a turf can be walked by more than one person.
  const volunteer2PersonId = rand();
  await db
    .insertInto('persons')
    .values({
      id: volunteer2PersonId,
      tenant_id: tenantId,
      household_id: volunteerHouseholdId,
      first_name: 'Riya',
      last_name: 'Volunteer',
      email: 'riya@example.com',
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();

  // Two residents at the first door, for person-level survey tests.
  const residentIds: string[] = [];
  for (const [first, last] of [
    ['Alice', 'Door'],
    ['Bob', 'Door'],
  ] as const) {
    const pid = rand();
    residentIds.push(pid);
    await db
      .insertInto('persons')
      .values({
        id: pid,
        tenant_id: tenantId,
        household_id: householdIds[0]!,
        first_name: first,
        last_name: last,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
  }

  return {
    tenantId,
    userId,
    campaignId,
    listId,
    boundarySetId,
    householdIds,
    volunteerPersonId,
    volunteer2PersonId,
    residentIds,
  };
}

/**
 * A geocoded household added to the universe list after a cut — the "new list member" every
 * refresh test needs. `area` files it in a named area of the seeded map; null leaves it with no
 * `household_districts` row, which is what "outside every area" means to the matcher.
 */
async function addListedHousehold(
  db: Db,
  s: Seed,
  opts: { area: string | null; at?: { lat: number; lng: number } },
): Promise<string> {
  const hid = rand();
  await db
    .insertInto('households')
    .values({
      id: hid,
      tenant_id: s.tenantId,
      campaign_id: s.campaignId,
      createdby_id: s.userId,
      updatedby_id: s.userId,
      street_num: '900',
      street1: 'New St',
      city: 'Springfield',
      state: 'IL',
      zip: '62701',
      // Beside the seeded doors unless the test says otherwise.
      lat: opts.at?.lat ?? 41.853,
      lng: opts.at?.lng ?? -87.6905,
      geocoding_status: 'success',
    })
    .execute();
  if (opts.area != null) {
    await db
      .insertInto('household_districts')
      .values({ tenant_id: s.tenantId, household_id: hid, set_id: s.boundarySetId, name: opts.area })
      .execute();
  }
  await db
    .insertInto('map_lists_households')
    .values({
      tenant_id: s.tenantId,
      list_id: s.listId,
      household_id: hid,
      createdby_id: s.userId,
      updatedby_id: s.userId,
    })
    .execute();
  return hid;
}

/** The household ids currently on one turf. */
async function doorsOf(db: Db, tenantId: string, turfId: string): Promise<string[]> {
  const rows = await db
    .selectFrom('turf_households')
    .select('household_id')
    .where('tenant_id', '=', tenantId)
    .where('turf_id', '=', turfId)
    .execute();
  return rows.map((r) => String(r.household_id));
}

/**
 * Fabricate an approved companion volunteer + device session directly — these
 * tests exercise the canvassing surface; the verify/approve journey itself is
 * covered by companion-access/controller.spec.ts.
 */
async function mintApprovedSession(db: Db, tenantId: string, personId: string, userId: string): Promise<string> {
  await db
    .insertInto('companion_volunteers')
    .values({
      tenant_id: tenantId,
      person_id: personId,
      status: 'approved',
      createdby_id: userId,
      updatedby_id: userId,
    })
    .onConflict((oc) => oc.columns(['tenant_id', 'person_id']).doNothing())
    .execute();
  const volunteer = await db
    .selectFrom('companion_volunteers')
    .select('id')
    .where('tenant_id', '=', tenantId)
    .where('person_id', '=', personId)
    .executeTakeFirstOrThrow();
  const raw = `test-session-${rand()}`;
  await db
    .insertInto('companion_sessions')
    .values({
      tenant_id: tenantId,
      volunteer_id: String(volunteer.id),
      token_hash: hashToken(raw),
      expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000),
    })
    .execute();
  return raw;
}

/** Set the workspace roam policy the way the Settings page would. */
async function setRoamPolicy(db: Db, tenantId: string, userId: string, value: 'assigned' | 'campaign'): Promise<void> {
  // settings.value is jsonb, so the string has to arrive JSON-encoded ("campaign", not campaign).
  const json = JSON.stringify(value);
  await db
    .insertInto('settings')
    .values({
      tenant_id: tenantId,
      key: 'app.canvass_volunteer_roam',
      value: json,
      createdby_id: userId,
      updatedby_id: userId,
    })
    .onConflict((oc) => oc.columns(['tenant_id', 'key']).doUpdateSet({ value: json }))
    .execute();
}

/** The per-volunteer override; null hands them back to the workspace setting. */
async function setVolunteerRoam(db: Db, tenantId: string, personId: string, canRoam: boolean | null): Promise<void> {
  await db
    .updateTable('companion_volunteers')
    .set({ can_roam: canRoam })
    .where('tenant_id', '=', tenantId)
    .where('person_id', '=', personId)
    .execute();
}

async function cleanup(db: Db, tenantId: string): Promise<void> {
  await db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('settings').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('companion_ops').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('companion_sessions').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('companion_volunteers').where('tenant_id', '=', tenantId).execute();
  // Stops reference both a route and a request, so they go before either of them.
  await db.deleteFrom('delivery_route_stops').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('delivery_routes').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('delivery_requests').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('campaign_person_facts').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('campaign_subscriptions').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('map_peoples_tags').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('tags').where('tenant_id', '=', tenantId).execute();
  // "Error in data" at the door opens a review task assigned to a real user, so tasks
  // have to go before persons and authusers or the teardown trips their foreign keys.
  await db.deleteFrom('tasks').where('tenant_id', '=', tenantId).execute();
  // Pings reference their shift, so they go first.
  await db.deleteFrom('canvass_location_pings').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('canvass_shifts').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('turf_knocks').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('turf_segment_claims').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('turf_assignments').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('turf_households').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('turfs').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('user_activity').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('map_lists_households').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('lists').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('persons').where('tenant_id', '=', tenantId).execute();
  // The boundary map the turfs were cut against: the per-household rows reference both the
  // household and the set, so they go before either.
  await db.deleteFrom('household_districts').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('boundary_sets').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('households').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
  await db.updateTable('tenants').set({ admin_id: null, createdby_id: null }).where('id', '=', tenantId).execute();
  await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
}

describe('CanvassingController', () => {
  const controller = new CanvassingController();
  const db = BaseRepository.dbInstance;
  let s: Seed;
  let auth: IAuthKeyPayload;

  beforeEach(async () => {
    s = await seed(db, { geocoded: 40, ungeocoded: 3 });
    auth = { tenant_id: s.tenantId, user_id: s.userId, name: 'T U', session_id: 'sess' };
  });

  afterEach(async () => {
    await cleanup(db, s.tenantId);
  });

  /**
   * Coverage as asked for with no rectangle — the answer that carries the turf outlines, the
   * by-area roll-up, the workspace door total and the area word. A request that carries a
   * rectangle deliberately carries none of those, so a test wanting them has to say so.
   */
  async function fullCoverage(input: CoverageRequestType): Promise<CoverageFull> {
    const cov = await controller.getCoverage(auth, input);
    if (cov.doors_only) throw new Error('expected the full coverage answer, not a doors-only one');
    return cov;
  }

  it('previews a cut with math that matches the engine, reporting unplaced doors', async () => {
    const preview = await controller.previewCut(auth, { list_id: s.listId, doors_per_turf: 20 });
    expect(preview.doors).toBe(40);
    expect(preview.unplaced).toBe(3);
    expect(preview.turfCount).toBeGreaterThanOrEqual(2);
    expect(preview.avgDoorsPerTurf).toBeGreaterThan(0);
    // The seeded map applies to this campaign, so the preview promises a bounded cut.
    expect(preview.bounded).toBe(true);
  });

  it('cuts turfs (draft, unassigned) with doors, never crossing a boundary', async () => {
    const res = await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 20 });
    expect(res.created).toBeGreaterThanOrEqual(2);
    expect(res.unplaced).toBe(3);

    const turfs = await controller.getTurfs(auth);
    expect(turfs.length).toBe(res.created);
    for (const t of turfs) {
      expect(t.status).toBe('draft');
      expect(t.canvassers).toEqual([]);
      expect(t.door_count).toBeGreaterThan(0);
      expect(['W1', 'W2', null]).toContain(t.boundary_name);
    }
    // Every geocoded door placed exactly once across turfs.
    const total = turfs.reduce((n, t) => n + t.door_count, 0);
    expect(total).toBe(40);
  });

  it('renames a turf everywhere it is read, without disturbing its doors or its links', async () => {
    await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 40 });
    const [turf] = await controller.getTurfs(auth);
    if (!turf) throw new Error('expected a turf');

    const { token } = await controller.assignTurf(auth, {
      turf_id: turf.id,
      team_id: null,
      volunteer_person_id: s.volunteerPersonId,
    });
    const session = await mintApprovedSession(db, s.tenantId, s.volunteerPersonId, s.userId);
    // Snapshot AFTER the assignment: putting a canvasser on a turf legitimately moves its
    // display status, so comparing against the pre-assign shape would blame the rename.
    const before = await controller.getTurfDetail(auth, turf.id);

    await controller.updateTurf(auth, turf.id, { name: 'North of Elm' });

    // The staff surfaces and the link a volunteer is already holding all read the new
    // name — a rename that only landed on the list would leave canvassers on the old one.
    const renamed = (await controller.getTurfs(auth)).find((t) => t.id === turf.id);
    expect(renamed?.name).toBe('North of Elm');
    const detail = await controller.getTurfDetail(auth, turf.id);
    expect(detail.name).toBe('North of Elm');
    expect(detail.door_count).toBe(before.door_count);
    expect(detail.status).toBe(before.status);
    expect(detail.canvassers.map((c) => c.name)).toEqual(before.canvassers.map((c) => c.name));
    const payload = await controller.getCompanionTurf(token, session);
    expect(payload.turf_name).toBe('North of Elm');

    await expect(controller.updateTurf(auth, rand(), { name: 'Nowhere' })).rejects.toThrow(
      /We couldn’t find that turf/,
    );
  });

  it('puts several volunteers on one turf, each with their own working link', async () => {
    await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 40 });
    // Turfs never cross a boundary, so the cut yields more than one; hold on to the
    // shape before assigning so the roster can be shown not to disturb it.
    const before = await controller.getTurfs(auth);
    const [turf] = before;
    if (!turf) throw new Error('expected a turf');

    const first = await controller.assignTurf(auth, {
      turf_id: turf.id,
      team_id: null,
      volunteer_person_id: s.volunteerPersonId,
    });
    const second = await controller.assignTurf(auth, {
      turf_id: turf.id,
      team_id: null,
      volunteer_person_id: s.volunteer2PersonId,
    });

    // The second assignment must NOT evict the first — that was the old behavior.
    const sessionA = await mintApprovedSession(db, s.tenantId, s.volunteerPersonId, s.userId);
    const sessionB = await mintApprovedSession(db, s.tenantId, s.volunteer2PersonId, s.userId);
    const payloadA = await controller.getCompanionTurf(first.token, sessionA);
    const payloadB = await controller.getCompanionTurf(second.token, sessionB);
    expect(payloadA.canvasser_name).toBe('Sam Volunteer');
    expect(payloadB.canvasser_name).toBe('Riya Volunteer');
    // Both walk the same doors.
    expect(payloadA.households.length).toBe(payloadB.households.length);

    const roster = await controller.getTurfCanvassers(auth, turf.id);
    expect(roster.map((c) => c.name).sort()).toEqual(['Riya Volunteer', 'Sam Volunteer']);

    const after = await controller.getTurfs(auth);
    const listed = after.find((t) => t.id === turf.id);
    expect(listed?.canvassers.length).toBe(2);
    expect(listed?.has_link).toBe(true);
    // Two volunteers on a turf must not fan the list out into a row per volunteer,
    // nor multiply the door count hanging off it.
    expect(after.length).toBe(before.length);
    expect(listed?.door_count).toBe(turf.door_count);
  });

  describe('advisory street claims', () => {
    /** One turf with both volunteers on it, and a session each. */
    async function turfWithTwoCanvassers(): Promise<{ turfId: string; sessionA: string; sessionB: string }> {
      await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 40 });
      const [turf] = await controller.getTurfs(auth);
      if (!turf) throw new Error('expected a turf');
      for (const personId of [s.volunteerPersonId, s.volunteer2PersonId]) {
        await controller.assignTurf(auth, { turf_id: turf.id, team_id: null, volunteer_person_id: personId });
      }
      return {
        turfId: turf.id,
        sessionA: await mintApprovedSession(db, s.tenantId, s.volunteerPersonId, s.userId),
        sessionB: await mintApprovedSession(db, s.tenantId, s.volunteer2PersonId, s.userId),
      };
    }

    it('shows one volunteer’s street to the other, flagged as theirs and not mine', async () => {
      const { turfId, sessionA, sessionB } = await turfWithTwoCanvassers();

      await controller.claimSegment(sessionA, turfId, { street_key: 'scott blvd', street: 'Scott Blvd' });

      const mine = await controller.getCompanionTurfBySession(sessionA, turfId);
      expect(mine.segment_claims).toEqual([
        expect.objectContaining({ street_key: 'scott blvd', street: 'Scott Blvd', mine: true }),
      ]);
      const theirs = await controller.getCompanionTurfBySession(sessionB, turfId);
      expect(theirs.segment_claims[0]).toMatchObject({ canvasser_name: 'Sam Volunteer', mine: false });
    });

    it('never blocks the other volunteer from taking the same street', async () => {
      const { turfId, sessionA, sessionB } = await turfWithTwoCanvassers();
      await controller.claimSegment(sessionA, turfId, { street_key: 'scott blvd', street: 'Scott Blvd' });

      // Two people deciding to work one street together is their call, not the app's.
      await expect(
        controller.claimSegment(sessionB, turfId, { street_key: 'scott blvd', street: 'Scott Blvd' }),
      ).resolves.toEqual({ ok: true });
      const payload = await controller.getCompanionTurfBySession(sessionA, turfId);
      expect(payload.segment_claims).toHaveLength(2);
    });

    it('replaces a volunteer’s own claim rather than stacking them up', async () => {
      const { turfId, sessionA } = await turfWithTwoCanvassers();
      await controller.claimSegment(sessionA, turfId, { street_key: 'scott blvd', street: 'Scott Blvd' });
      await controller.claimSegment(sessionA, turfId, { street_key: 'alder st', street: 'Alder St' });

      const payload = await controller.getCompanionTurfBySession(sessionA, turfId);
      // Nobody is standing in two places.
      expect(payload.segment_claims.map((c) => c.street_key)).toEqual(['alder st']);
    });

    it('releases the street on a null key and drops expired claims', async () => {
      const { turfId, sessionA } = await turfWithTwoCanvassers();
      await controller.claimSegment(sessionA, turfId, { street_key: 'scott blvd', street: 'Scott Blvd' });
      await controller.claimSegment(sessionA, turfId, { street_key: null });
      expect((await controller.getCompanionTurfBySession(sessionA, turfId)).segment_claims).toEqual([]);

      await controller.claimSegment(sessionA, turfId, { street_key: 'alder st', street: 'Alder St' });
      await db
        .updateTable('turf_segment_claims')
        .set({ expires_at: new Date(Date.now() - 1000) })
        .where('tenant_id', '=', s.tenantId)
        .execute();
      // A phone that went into a pocket must not tell tomorrow's group a street is taken.
      expect((await controller.getCompanionTurfBySession(sessionA, turfId)).segment_claims).toEqual([]);
    });

    it('refuses a claim from someone who is not on the turf', async () => {
      const { turfId } = await turfWithTwoCanvassers();
      await controller.removeVolunteerFromTurf(auth, { turf_id: turfId, volunteer_person_id: s.volunteer2PersonId });
      const stranger = await mintApprovedSession(db, s.tenantId, s.volunteer2PersonId, s.userId);

      await expect(
        controller.claimSegment(stranger, turfId, { street_key: 'scott blvd', street: 'Scott Blvd' }),
      ).rejects.toThrow(/not assigned to these doors/i);
    });
  });

  it('removes one canvasser without disturbing the rest of the roster', async () => {
    await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 40 });
    const [turf] = await controller.getTurfs(auth);
    if (!turf) throw new Error('expected a turf');

    const stays = await controller.assignTurf(auth, {
      turf_id: turf.id,
      team_id: null,
      volunteer_person_id: s.volunteerPersonId,
    });
    const goes = await controller.assignTurf(auth, {
      turf_id: turf.id,
      team_id: null,
      volunteer_person_id: s.volunteer2PersonId,
    });

    await controller.removeVolunteerFromTurf(auth, {
      turf_id: turf.id,
      volunteer_person_id: s.volunteer2PersonId,
    });

    const staysSession = await mintApprovedSession(db, s.tenantId, s.volunteerPersonId, s.userId);
    const goesSession = await mintApprovedSession(db, s.tenantId, s.volunteer2PersonId, s.userId);
    // The one who stayed is unaffected; the removed one's link is dead.
    await expect(controller.getCompanionTurf(stays.token, staysSession)).resolves.toBeTruthy();
    await expect(controller.getCompanionTurf(goes.token, goesSession)).rejects.toThrow();

    const roster = await controller.getTurfCanvassers(auth, turf.id);
    expect(roster.map((c) => c.name)).toEqual(['Sam Volunteer']);

    // Removing someone who is not on the turf is a clear error, not a silent no-op.
    await expect(
      controller.removeVolunteerFromTurf(auth, { turf_id: turf.id, volunteer_person_id: s.volunteer2PersonId }),
    ).rejects.toThrow();
  });

  it('reports a turf with nobody on it as draft rather than claiming it is assigned', async () => {
    await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 40 });
    const [turf] = await controller.getTurfs(auth);
    if (!turf) throw new Error('expected a turf');

    await controller.assignTurf(auth, {
      turf_id: turf.id,
      team_id: null,
      volunteer_person_id: s.volunteerPersonId,
    });
    expect((await controller.getTurfs(auth))[0]?.status).toBe('assigned');

    await controller.removeVolunteerFromTurf(auth, {
      turf_id: turf.id,
      volunteer_person_id: s.volunteerPersonId,
    });
    const after = (await controller.getTurfs(auth))[0];
    expect(after?.status).toBe('draft');
    expect(after?.has_link).toBe(false);
  });

  it('re-assigning the same volunteer rotates their link instead of adding a second one', async () => {
    await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 40 });
    const [turf] = await controller.getTurfs(auth);
    if (!turf) throw new Error('expected a turf');

    const original = await controller.assignTurf(auth, {
      turf_id: turf.id,
      team_id: null,
      volunteer_person_id: s.volunteerPersonId,
    });
    const reissued = await controller.assignTurf(auth, {
      turf_id: turf.id,
      team_id: null,
      volunteer_person_id: s.volunteerPersonId,
    });
    expect(reissued.token).not.toBe(original.token);

    const session = await mintApprovedSession(db, s.tenantId, s.volunteerPersonId, s.userId);
    await expect(controller.getCompanionTurf(original.token, session)).rejects.toThrow();
    await expect(controller.getCompanionTurf(reissued.token, session)).resolves.toBeTruthy();
    expect(await controller.getTurfCanvassers(auth, turf.id)).toHaveLength(1);
  });

  it('lets a volunteer switch to another turf they are on, without any link', async () => {
    await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 20 });
    const turfs = await controller.getTurfs(auth);
    const [first, second] = turfs;
    if (!first || !second) throw new Error('expected two turfs');

    for (const t of [first, second]) {
      await controller.assignTurf(auth, {
        turf_id: t.id,
        team_id: null,
        volunteer_person_id: s.volunteerPersonId,
      });
    }
    const session = await mintApprovedSession(db, s.tenantId, s.volunteerPersonId, s.userId);

    const choices = await controller.getMyTurfs(session);
    expect(choices.mine.map((t) => t.turf_id).sort()).toEqual([first.id, second.id].sort());

    // Session + turf id is enough — the tokens are hashed and never handed back.
    const payload = await controller.getCompanionTurfBySession(session, second.id);
    expect(payload.turf_id).toBe(second.id);
    expect(payload.turf_name).toBe(second.name);
  });

  it('refuses a session-first request for a turf the volunteer is not on', async () => {
    await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 20 });
    const turfs = await controller.getTurfs(auth);
    const [mine, theirs] = turfs;
    if (!mine || !theirs) throw new Error('expected two turfs');

    await controller.assignTurf(auth, {
      turf_id: mine.id,
      team_id: null,
      volunteer_person_id: s.volunteerPersonId,
    });
    const session = await mintApprovedSession(db, s.tenantId, s.volunteerPersonId, s.userId);

    await expect(controller.getCompanionTurfBySession(session, theirs.id)).rejects.toThrow();
    await expect(controller.postCompanionResultsBySession(session, theirs.id, [])).rejects.toThrow();
  });

  it('offers claimable turfs and self-claims one when the workspace allows roaming', async () => {
    await setRoamPolicy(db, s.tenantId, s.userId, 'campaign');
    await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 20 });
    const turfs = await controller.getTurfs(auth);
    const [start, target] = turfs;
    if (!start || !target) throw new Error('expected two turfs');

    // Placed once first: a volunteer who already works a campaign roams inside it, and
    // nowhere else. (The never-placed case is the test above.)
    await controller.assignTurf(auth, {
      turf_id: start.id,
      team_id: null,
      volunteer_person_id: s.volunteerPersonId,
    });
    const session = await mintApprovedSession(db, s.tenantId, s.volunteerPersonId, s.userId);

    const before = await controller.getMyTurfs(session);
    expect(before.may_roam).toBe(true);
    expect(before.available.map((t) => t.turf_id)).toContain(target.id);

    await controller.claimTurf(session, target.id);
    const after = await controller.getMyTurfs(session);
    expect(after.mine.map((t) => t.turf_id).sort()).toEqual([start.id, target.id].sort());
    // Claiming twice is not an error — a double tap on a slow connection is not a failure.
    await expect(controller.claimTurf(session, target.id)).resolves.toEqual({ turf_id: target.id });
    expect(await controller.getTurfCanvassers(auth, target.id)).toHaveLength(1);
  });

  it('lets a roaming volunteer with no assignment yet start from any active campaign', async () => {
    await setRoamPolicy(db, s.tenantId, s.userId, 'campaign');
    await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 20 });
    const turfs = await controller.getTurfs(auth);
    const [target] = turfs;
    if (!target) throw new Error('expected a turf');

    // Approved, verified, and never placed on anything by hand — the case an organizer
    // who turned roaming on expects to work without also assigning a first turf.
    const session = await mintApprovedSession(db, s.tenantId, s.volunteerPersonId, s.userId);

    const choices = await controller.getMyTurfs(session);
    expect(choices.mine).toEqual([]);
    expect(choices.available.map((t) => t.turf_id)).toContain(target.id);
    expect(choices.available[0]?.campaign_name).toBeTruthy();

    // And the picker never lists what self-claim would refuse.
    await expect(controller.claimTurf(session, target.id)).resolves.toEqual({ turf_id: target.id });
    expect((await controller.getMyTurfs(session)).mine.map((t) => t.turf_id)).toEqual([target.id]);
  });

  it('refuses self-claim server-side when the workspace assigns turfs by hand', async () => {
    await setRoamPolicy(db, s.tenantId, s.userId, 'assigned');
    await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 20 });
    const turfs = await controller.getTurfs(auth);
    const [start, target] = turfs;
    if (!start || !target) throw new Error('expected two turfs');

    await controller.assignTurf(auth, {
      turf_id: start.id,
      team_id: null,
      volunteer_person_id: s.volunteerPersonId,
    });
    const session = await mintApprovedSession(db, s.tenantId, s.volunteerPersonId, s.userId);

    const choices = await controller.getMyTurfs(session);
    expect(choices.may_roam).toBe(false);
    // Not merely hidden from the picker — the endpoint refuses.
    expect(choices.available).toEqual([]);
    await expect(controller.claimTurf(session, target.id)).rejects.toThrow();
  });

  it('lets a per-volunteer override beat the workspace roam setting, both ways', async () => {
    await setRoamPolicy(db, s.tenantId, s.userId, 'assigned');
    await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 20 });
    const turfs = await controller.getTurfs(auth);
    const [start, target] = turfs;
    if (!start || !target) throw new Error('expected two turfs');

    await controller.assignTurf(auth, {
      turf_id: start.id,
      team_id: null,
      volunteer_person_id: s.volunteerPersonId,
    });
    const session = await mintApprovedSession(db, s.tenantId, s.volunteerPersonId, s.userId);

    // Trusted individually, inside a workspace that otherwise assigns by hand.
    await setVolunteerRoam(db, s.tenantId, s.volunteerPersonId, true);
    expect((await controller.getMyTurfs(session)).may_roam).toBe(true);
    await expect(controller.claimTurf(session, target.id)).resolves.toEqual({ turf_id: target.id });

    // And the reverse: pinned individually inside a roaming workspace.
    await setRoamPolicy(db, s.tenantId, s.userId, 'campaign');
    await setVolunteerRoam(db, s.tenantId, s.volunteerPersonId, false);
    expect((await controller.getMyTurfs(session)).may_roam).toBe(false);
  });

  // field-7: an expired assignment used to block the volunteer from ever getting back on by claiming.
  describe('an assignment that has expired', () => {
    /** Two turfs, the volunteer's assignment on the first one expired yesterday, and a turf of another campaign. */
    async function expiredOnFirstTurf(roam: 'assigned' | 'campaign') {
      await setRoamPolicy(db, s.tenantId, s.userId, roam);
      await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 20 });
      const [turf] = await controller.getTurfs(auth);
      if (!turf) throw new Error('expected a turf');
      const { token } = await controller.assignTurf(auth, {
        turf_id: turf.id,
        team_id: null,
        volunteer_person_id: s.volunteerPersonId,
      });
      await db
        .updateTable('turf_assignments')
        .set({ expires_at: new Date(Date.now() - 24 * 60 * 60 * 1000) })
        .where('tenant_id', '=', s.tenantId)
        .execute();

      const otherCampaign = rand();
      const otherTurf = rand();
      await db
        .insertInto('campaigns')
        .values({
          id: otherCampaign,
          tenant_id: s.tenantId,
          admin_id: s.userId,
          name: 'Another campaign',
          createdby_id: s.userId,
          updatedby_id: s.userId,
        })
        .execute();
      await db
        .insertInto('turfs')
        .values({
          id: otherTurf,
          tenant_id: s.tenantId,
          campaign_id: otherCampaign,
          name: 'Other turf',
          status: 'active',
          createdby_id: s.userId,
          updatedby_id: s.userId,
        })
        .execute();
      const session = await mintApprovedSession(db, s.tenantId, s.volunteerPersonId, s.userId);
      return { turf, token, session, otherTurf };
    }

    it('is replaced when the volunteer claims the turf again, and the old link stays dead', async () => {
      const { turf, token, session, otherTurf } = await expiredOnFirstTurf('campaign');
      const choices = await controller.getMyTurfs(session);
      expect(choices.mine).toEqual([]);
      const offered = choices.available.map((t) => t.turf_id);
      expect(offered).toContain(turf.id);
      expect(offered).not.toContain(otherTurf);

      await controller.claimTurf(session, turf.id);
      expect((await controller.getCompanionTurfBySession(session, turf.id)).turf_id).toBe(turf.id);
      expect((await controller.getMyTurfs(session)).mine.map((t) => t.turf_id)).toEqual([turf.id]);
      expect(await controller.getTurfCanvassers(auth, turf.id)).toHaveLength(1);
      await expect(controller.getCompanionTurf(token, session)).rejects.toThrow('invalid or has been retired');
    });

    // Operator decision, 2026-12-22: volunteers may not put themselves on a turf once its campaign is over.
    it('cannot be claimed after the campaign’s last day, but the organizer can still assign it', async () => {
      const { turf, session, otherTurf } = await expiredOnFirstTurf('campaign');
      const endCampaign = (daysFromNow: number) =>
        db
          .updateTable('campaigns')
          .set({ enddate: new Date(Date.now() + daysFromNow * 24 * 60 * 60 * 1000).toISOString().slice(0, 10) })
          .where('tenant_id', '=', s.tenantId)
          .where('id', '=', s.campaignId)
          .execute();

      await endCampaign(-3);
      // The other campaign is still running, but the volunteer was never placed in it.
      expect((await controller.getMyTurfs(session)).available).toEqual([]);
      await expect(controller.claimTurf(session, turf.id)).rejects.toThrow('campaign has ended');
      await expect(controller.claimTurf(session, otherTurf)).rejects.toThrow('another campaign');
      await expect(controller.getCompanionTurfBySession(session, turf.id)).rejects.toThrow(
        'invalid or has been retired',
      );

      await controller.assignTurf(auth, { turf_id: turf.id, team_id: null, volunteer_person_id: s.volunteerPersonId });
      expect((await controller.getMyTurfs(session)).mine.map((t) => t.turf_id)).toEqual([turf.id]);
      expect(await controller.claimTurf(session, turf.id)).toEqual({ turf_id: turf.id });
    });

    it('can be claimed while the campaign has days left', async () => {
      const { turf, session } = await expiredOnFirstTurf('campaign');
      await db
        .updateTable('campaigns')
        .set({ enddate: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10) })
        .where('tenant_id', '=', s.tenantId)
        .where('id', '=', s.campaignId)
        .execute();
      expect((await controller.getMyTurfs(session)).available.map((t) => t.turf_id)).toContain(turf.id);
      expect(await controller.claimTurf(session, turf.id)).toEqual({ turf_id: turf.id });
    });

    it('cannot be claimed again when the organizer assigns turfs by hand', async () => {
      const { turf, session } = await expiredOnFirstTurf('assigned');
      await expect(controller.claimTurf(session, turf.id)).rejects.toThrow('Your organizer assigns turfs');
      expect((await controller.getMyTurfs(session)).mine).toEqual([]);
    });
  });

  it('assigns a turf to a volunteer, exposes the spec-§3 payload to a verified session, and syncs results', async () => {
    await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 40 });
    const [turf] = await controller.getTurfs(auth);
    if (!turf) throw new Error('expected a turf');

    const { token, sent } = await controller.assignTurf(auth, {
      turf_id: turf.id,
      team_id: null,
      volunteer_person_id: s.volunteerPersonId,
    });
    expect(token.length).toBeGreaterThan(10);

    // Assignment sends the personal link — the volunteer has an email on file (no mobile).
    expect(sent).toEqual({ email: true, sms: false, sms_limit_reached: false });
    const jobs = await db.selectFrom('background_jobs').select('payload').where('tenant_id', '=', s.tenantId).execute();
    const linkMail = jobs
      .map((j) => (typeof j.payload === 'string' ? JSON.parse(j.payload) : j.payload))
      .find((p) => p?.type === 'send-transactional-email' && String(p?.to) === 'sam@example.com');
    expect(linkMail).toBeTruthy();
    expect(String(linkMail?.text)).toContain(`/t/${token}`);

    // No session → the access layer blocks the payload.
    await expect(controller.getCompanionTurf(token, null)).rejects.toThrow();

    const session = await mintApprovedSession(db, s.tenantId, s.volunteerPersonId, s.userId);
    const companion = await controller.getCompanionTurf(token, session);
    expect(companion.turf_name).toBe(turf.name);
    expect(companion.canvasser_name).toBe('Sam Volunteer');
    expect(companion.households.length).toBe(turf.door_count);
    // Walk order is 1..N and the list arrives in that order.
    expect(companion.households.map((h) => h.walk_order)).toEqual(companion.households.map((_, i) => i + 1));
    // Payload minimization (spec §2): no emails/phones/notes anywhere.
    const json = JSON.stringify(companion);
    expect(json).not.toMatch(/@example\.com/);
    expect(json).not.toContain('notes');

    // Survey a resident through the batched ops endpoint.
    const home = companion.households.find((h) => h.people.length > 0);
    if (!home) throw new Error('expected a door with residents');
    const resident = home.people[0]!;
    const { acks } = await controller.postCompanionResults(token, session, [
      {
        op_id: 'op-survey-1',
        recorded_at: null,
        type: 'survey',
        payload: {
          household_id: home.id,
          person_id: resident.id,
          support: 'supporter',
          issues: ['Housing'],
          wants_volunteer: false,
          wants_yard_sign: false,
          set_dnc: false,
          subscribe: false,
        },
      },
    ]);
    expect(acks[0]?.status).toBe('applied');

    // Re-sending the SAME op (offline re-sync) acks duplicate and applies once.
    const again = await controller.postCompanionResults(token, session, [
      {
        op_id: 'op-survey-1',
        recorded_at: null,
        type: 'survey',
        payload: {
          household_id: home.id,
          person_id: resident.id,
          support: 'supporter',
          issues: ['Housing'],
          wants_volunteer: false,
          wants_yard_sign: false,
          set_dnc: false,
          subscribe: false,
        },
      },
    ]);
    expect(again.acks[0]?.status).toBe('duplicate');
    const knockRows = await db.selectFrom('turf_knocks').select('id').where('tenant_id', '=', s.tenantId).execute();
    expect(knockRows.length).toBe(1);

    const after = await controller.getTurfs(auth);
    const updated = after.find((t) => t.id === turf.id);
    expect(updated?.attempted).toBe(1);
    expect(updated?.conversations).toBe(1);
    expect(updated?.status).toBe('in_field');

    // Support fact written for the turf's campaign.
    const fact = await db
      .selectFrom('campaign_person_facts')
      .selectAll()
      .where('tenant_id', '=', s.tenantId)
      .where('person_id', '=', resident.id)
      .executeTakeFirst();
    expect(fact?.support_level).toBe('strong');
    expect(fact?.support_source).toBe('canvass');

    // Honest attribution: activity under the real deployer, via the volunteer's name.
    const activity = await db
      .selectFrom('user_activity')
      .selectAll()
      .where('tenant_id', '=', s.tenantId)
      .where('entity', '=', 'household')
      .execute();
    expect(activity.length).toBe(1);
    expect(String(activity[0]?.createdby_id)).toBe(s.userId);
    expect(JSON.stringify(activity[0]?.metadata)).toContain('Sam Volunteer');

    // The re-loaded payload pre-fills the surveyed resident (result + survey, no notes).
    const reload = await controller.getCompanionTurf(token, session);
    const reloadedPerson = reload.households.find((h) => h.id === home.id)?.people.find((p) => p.id === resident.id);
    expect(reloadedPerson?.result).toBe('canvassed');
    expect(reloadedPerson?.survey?.support).toBe('supporter');
    expect(reloadedPerson?.survey?.issues).toEqual(['Housing']);

    // …and tells the next volunteer at that door who was here and when.
    const reloadedDoor = reload.households.find((h) => h.id === home.id);
    expect(reloadedDoor?.last_knock?.canvasser_name).toBe('Sam Volunteer');
    expect(reloadedDoor?.last_knock?.conversation).toBe(true);
    expect(Date.parse(String(reloadedDoor?.last_knock?.at))).toBeLessThanOrEqual(Date.now());
    // A door nobody has been to has nothing to say about it.
    expect(reload.households.find((h) => h.id !== home.id)?.last_knock).toBeNull();
  });

  it('applies survey side-effects: yard sign intake, DNC, contact fill-if-blank, subscribe, volunteer tag', async () => {
    await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 40 });
    const [turf] = await controller.getTurfs(auth);
    if (!turf) throw new Error('expected a turf');
    const { token } = await controller.assignTurf(auth, {
      turf_id: turf.id,
      team_id: null,
      volunteer_person_id: s.volunteerPersonId,
    });
    const session = await mintApprovedSession(db, s.tenantId, s.volunteerPersonId, s.userId);
    const companion = await controller.getCompanionTurf(token, session);
    const home = companion.households.find((h) => h.people.length > 0);
    if (!home) throw new Error('expected a door with residents');
    const [alice, bob] = home.people;

    const { acks } = await controller.postCompanionResults(token, session, [
      {
        op_id: 'op-fx-1',
        recorded_at: null,
        type: 'survey',
        payload: {
          household_id: home.id,
          person_id: alice!.id,
          support: 'supporter',
          issues: ['Housing', 'Transit'],
          wants_volunteer: true,
          wants_yard_sign: true,
          set_dnc: false,
          contact_phone: '(613) 555-0100',
          contact_email: 'alice@newmail.test',
          subscribe: true,
        },
      },
      {
        op_id: 'op-fx-2',
        recorded_at: null,
        type: 'survey',
        payload: {
          household_id: home.id,
          person_id: bob!.id,
          support: null,
          issues: [],
          wants_volunteer: false,
          wants_yard_sign: false,
          set_dnc: true,
          subscribe: false,
        },
      },
    ]);
    expect(acks.map((a) => a.status)).toEqual(['applied', 'applied']);

    // Yard sign → a canvass-sourced delivery request in the intake pool.
    const request = await db
      .selectFrom('delivery_requests')
      .selectAll()
      .where('tenant_id', '=', s.tenantId)
      .where('household_id', '=', home.id)
      .executeTakeFirst();
    expect(request?.source).toBe('canvass');
    expect(request?.status).toBe('new');

    // A second yard-sign survey at the same door doesn't duplicate the open request.
    await controller.postCompanionResults(token, session, [
      {
        op_id: 'op-fx-3',
        recorded_at: null,
        type: 'survey',
        payload: {
          household_id: home.id,
          person_id: alice!.id,
          support: 'supporter',
          issues: [],
          wants_volunteer: false,
          wants_yard_sign: true,
          set_dnc: false,
          subscribe: false,
        },
      },
    ]);
    const requests = await db
      .selectFrom('delivery_requests')
      .select('id')
      .where('tenant_id', '=', s.tenantId)
      .where('household_id', '=', home.id)
      .execute();
    expect(requests.length).toBe(1);

    // Contact capture fills blanks only; subscribe wrote canvass-sourced consent.
    const alicePerson = await db
      .selectFrom('persons')
      .selectAll()
      .where('tenant_id', '=', s.tenantId)
      .where('id', '=', alice!.id)
      .executeTakeFirstOrThrow();
    expect(alicePerson.mobile).toBe('(613) 555-0100');
    expect(alicePerson.email).toBe('alice@newmail.test');
    const sub = await db
      .selectFrom('campaign_subscriptions')
      .selectAll()
      .where('tenant_id', '=', s.tenantId)
      .where('person_id', '=', alice!.id)
      .executeTakeFirst();
    expect(sub?.status).toBe('subscribed');
    expect(sub?.consent_source).toBe('canvass');

    // "Wants to volunteer" sets first-class volunteer standing (§15), not a tag.
    const volunteerRow = await db
      .selectFrom('persons')
      .select('volunteer_status')
      .where('tenant_id', '=', s.tenantId)
      .where('id', '=', alice!.id)
      .executeTakeFirst();
    expect(volunteerRow?.volunteer_status).toBe('prospective');

    // DNC-only save (no support level) is allowed and flips the person flag.
    const bobPerson = await db
      .selectFrom('persons')
      .select('do_not_contact')
      .where('tenant_id', '=', s.tenantId)
      .where('id', '=', bob!.id)
      .executeTakeFirstOrThrow();
    expect(bobPerson.do_not_contact).toBe(true);
  });

  /** One turf holding the first door's residents, a volunteer on it, and a way to send surveys. */
  async function surveyAtFirstDoor() {
    await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 40 });
    const turfs = await controller.getTurfs(auth);
    const homeId = s.householdIds[0]!;
    const doors = await Promise.all(turfs.map((t) => doorsOf(db, s.tenantId, t.id)));
    const turf = turfs[doors.findIndex((ids) => ids.includes(homeId))];
    if (!turf) throw new Error('expected a turf with the first door');
    const { token } = await controller.assignTurf(auth, {
      turf_id: turf.id,
      team_id: null,
      volunteer_person_id: s.volunteerPersonId,
    });
    const session = await mintApprovedSession(db, s.tenantId, s.volunteerPersonId, s.userId);
    const send = (
      person_id: string,
      answers: {
        support?: 'supporter' | 'non_supporter';
        set_dnc?: boolean;
        contact_email?: string;
        wants_yard_sign?: boolean;
        yard_sign_delivered?: boolean;
        notes?: string;
      },
      recorded_at: string | null = null,
    ) =>
      controller.postCompanionResults(token, session, [
        {
          op_id: `op-${rand()}`,
          recorded_at,
          type: 'survey',
          payload: {
            household_id: homeId,
            person_id,
            support: answers.support ?? null,
            issues: [],
            wants_volunteer: false,
            wants_yard_sign: answers.wants_yard_sign ?? false,
            set_dnc: answers.set_dnc ?? false,
            subscribe: false,
            ...(answers.yard_sign_delivered ? { yard_sign_delivered: true } : {}),
            ...(answers.notes ? { notes: answers.notes } : {}),
            ...(answers.contact_email ? { contact_email: answers.contact_email } : {}),
          },
        },
      ]);
    return { turf, token, session, send };
  }

  it('saves a survey whose email already belongs to someone else, as the person’s second email', async () => {
    const { send } = await surveyAtFirstDoor();
    const [alice, bob] = s.residentIds as [string, string];
    await send(alice, { contact_email: 'shared@home.test' });
    // Upper case: the address is unique whatever its case.
    const { acks } = await send(bob, { support: 'supporter', set_dnc: true, contact_email: 'Shared@home.test' });
    expect(acks.map((a) => a.status)).toEqual(['applied']);

    const people = await db
      .selectFrom('persons')
      .select(['id', 'email', 'email2', 'do_not_contact'])
      .where('tenant_id', '=', s.tenantId)
      .where('id', 'in', [alice, bob])
      .execute();
    const byId = new Map(people.map((p) => [String(p.id), p]));
    expect(byId.get(alice)).toMatchObject({ email: 'shared@home.test', email2: null });
    expect(byId.get(bob)).toMatchObject({ email: null, email2: 'shared@home.test', do_not_contact: true });
    const knock = await db
      .selectFrom('turf_knocks')
      .select(['response', 'contact_email'])
      .where('tenant_id', '=', s.tenantId)
      .where('person_id', '=', bob)
      .executeTakeFirstOrThrow();
    expect(knock).toEqual({ response: 'supporter', contact_email: 'shared@home.test' });
  });

  // field-9: the survey screen starts from the last answers, so correcting a note asked for a sign again.
  describe('saving a survey again after the sign request is closed', () => {
    const signStatuses = async (): Promise<string[]> =>
      (
        await db
          .selectFrom('delivery_requests')
          .select('status')
          .where('tenant_id', '=', s.tenantId)
          .where('household_id', '=', s.householdIds[0]!)
          .where('purpose', '=', 'yard_sign')
          .orderBy('id')
          .execute()
      ).map((r) => String(r.status));
    const close = (status: 'delivered' | 'declined') =>
      db.updateTable('delivery_requests').set({ status }).where('tenant_id', '=', s.tenantId).execute();

    it.each(['delivered', 'declined'] as const)('does not ask for another sign once it was %s', async (status) => {
      const { send } = await surveyAtFirstDoor();
      const alice = s.residentIds[0]!;
      await send(alice, { wants_yard_sign: true });
      expect(await signStatuses()).toEqual(['new']);
      await close(status);
      const { acks } = await send(alice, { wants_yard_sign: true, notes: 'Side gate' });
      expect(acks.map((a) => a.status)).toEqual(['applied']);
      expect(await signStatuses()).toEqual([status]);
    });

    it('does not ask for another sign when it was handed over during the first survey', async () => {
      const { send } = await surveyAtFirstDoor();
      const alice = s.residentIds[0]!;
      await send(alice, { wants_yard_sign: true, yard_sign_delivered: true });
      await send(alice, { wants_yard_sign: true, yard_sign_delivered: true, notes: 'Side gate' });
      expect(await signStatuses()).toEqual(['delivered']);
    });

    it('asks for another sign when the answer changed from no to yes', async () => {
      const { send } = await surveyAtFirstDoor();
      const alice = s.residentIds[0]!;
      await send(alice, { wants_yard_sign: true });
      await close('delivered');
      await send(alice, { wants_yard_sign: false });
      await send(alice, { wants_yard_sign: true });
      expect(await signStatuses()).toEqual(['delivered', 'new']);
    });

    // "Not home" empties the survey screen, so a tick after it was made by hand.
    it('asks for another sign when the survey started empty again after a "not home"', async () => {
      const { send, token, session } = await surveyAtFirstDoor();
      const alice = s.residentIds[0]!;
      await send(alice, { wants_yard_sign: true });
      await close('delivered');
      const { acks } = await controller.postCompanionResults(token, session, [
        {
          op_id: `op-${rand()}`,
          recorded_at: null,
          type: 'person_result',
          payload: { household_id: s.householdIds[0]!, person_id: alice, result: 'not_home' },
        },
      ]);
      expect(acks.map((a) => a.status)).toEqual(['applied']);
      await send(alice, { wants_yard_sign: true });
      expect(await signStatuses()).toEqual(['delivered', 'new']);
    });
  });

  it('keeps the newer support level when an older survey arrives late', async () => {
    const { send } = await surveyAtFirstDoor();
    const alice = s.residentIds[0]!;
    const support = async () =>
      (
        await db
          .selectFrom('campaign_person_facts')
          .select('support_level')
          .where('tenant_id', '=', s.tenantId)
          .where('person_id', '=', alice)
          .executeTakeFirstOrThrow()
      ).support_level;
    const hoursAgo = (h: number) => new Date(Date.now() - h * 60 * 60 * 1000).toISOString();

    await send(alice, { support: 'supporter' }, hoursAgo(1));
    await send(alice, { support: 'non_supporter' }, hoursAgo(5));
    expect(await support()).toBe('strong');
    await send(alice, { support: 'non_supporter' }, null);
    expect(await support()).toBe('against');
  });

  it('closes a volunteer’s turf while its campaign is archived, and opens it again after', async () => {
    const { turf, token, session } = await surveyAtFirstDoor();
    const setStatus = (status: 'active' | 'archived') =>
      db
        .updateTable('campaigns')
        .set({ status })
        .where('tenant_id', '=', s.tenantId)
        .where('id', '=', s.campaignId)
        .execute();

    await setStatus('archived');
    await expect(controller.getCompanionTurf(token, session)).rejects.toThrow('invalid or has been retired');
    await expect(controller.getCompanionTurfBySession(session, turf.id)).rejects.toThrow('not assigned to these doors');
    expect((await controller.getMyTurfs(session)).mine).toEqual([]);
    await expect(
      controller.assignTurf(auth, { turf_id: turf.id, team_id: null, volunteer_person_id: s.volunteer2PersonId }),
    ).rejects.toThrow('archived');

    await setStatus('active');
    expect((await controller.getCompanionTurf(token, session)).turf_id).toBe(turf.id);
  });

  // Operator decision, 2026-12-22: the field report leaves out undone results, like every other count.
  it('leaves an undone result out of every part of the field report', async () => {
    const { token, session } = await surveyAtFirstDoor();
    const household_id = s.householdIds[0]!;
    const noAnswer = () => ({
      op_id: `op-${rand()}`,
      recorded_at: null,
      type: 'door_outcome' as const,
      payload: { household_id, outcome: 'no_answer' as const },
    });
    await controller.postCompanionResults(token, session, [
      noAnswer(),
      { op_id: `op-${rand()}`, recorded_at: null, type: 'clear_outcome', payload: { household_id } },
    ]);
    const read = async () => {
      const report = await controller.getFieldReport(auth, { range: 'campaign' });
      const sum = (rows: { doors: number }[]) => rows.reduce((n, row) => n + row.doors, 0);
      return {
        doors: report.doors,
        noAnswer: report.responseMix.no_answer,
        canvassers: sum(report.topCanvassers),
        teams: sum(report.byTeam),
        modes: sum(report.byMode),
        days: report.perDay.length,
      };
    };
    expect(await read()).toEqual({ doors: 0, noAnswer: 0, canvassers: 0, teams: 0, modes: 0, days: 0 });

    // A result recorded after the undo counts again.
    await controller.postCompanionResults(token, session, [noAnswer()]);
    expect(await read()).toEqual({ doors: 1, noAnswer: 1, canvassers: 1, teams: 1, modes: 1, days: 1 });
  });

  // field-6: an undone result kept counting as an attempted door everywhere but on the phone.
  it('counts a door as attempted only while a result on it has not been undone', async () => {
    const { turf, token, session, send } = await surveyAtFirstDoor();
    const household_id = s.householdIds[0]!;
    const tap = (op: 'no_answer' | 'undo') =>
      controller.postCompanionResults(token, session, [
        op === 'undo'
          ? { op_id: `op-${rand()}`, recorded_at: null, type: 'clear_outcome', payload: { household_id } }
          : {
              op_id: `op-${rand()}`,
              recorded_at: null,
              type: 'door_outcome',
              payload: { household_id, outcome: 'no_answer' },
            },
      ]);
    const read = async () => {
      const detail = await controller.getTurfDetail(auth, turf.id);
      const door = detail.doors.find((d) => d.household_id === household_id);
      const listed = (await controller.getTurfs(auth)).find((t) => t.id === turf.id);
      const coverage = await fullCoverage({ range: 'campaign' });
      const phone = await controller.getCompanionTurf(token, session);
      const live = (await controller.getTurfLive(auth, turf.id)).now[0];
      const today = await controller.getInFieldToday(auth);
      const work = detail.canvassers.find((c) => c.name === 'Sam Volunteer');
      const canvassed = await new HouseholdsController().getLastCanvass(household_id, auth);
      return {
        list: listed?.attempted,
        detail: detail.attempted,
        door: door?.status,
        tries: door?.attempts,
        last: door?.last_outcome,
        map: coverage.doors.filter((d) => d.status !== 'not_yet').length,
        turfs: coverage.turfs.reduce((n, t) => n + t.attempted + t.conversation, 0),
        // regress-2, field2-4 and mail2-9: these kept counting the undone result.
        canvasser: [work?.doors, work?.conversations],
        lastVisit: phone.households.find((h) => h.id === household_id)?.last_knock?.conversation ?? null,
        live: [live?.doors, live?.conversations],
        householdPage: canvassed?.outcome ?? null,
        today: [today.doorsKnocked, today.conversations, today.responseMix.no_answer],
      };
    };
    const untouched = {
      list: 0,
      detail: 0,
      door: 'not_yet',
      tries: 0,
      last: null,
      map: 0,
      turfs: 0,
      canvasser: [0, 0],
      lastVisit: null,
      live: [0, 0],
      householdPage: null,
      today: [0, 0, 0],
    };

    await tap('no_answer');
    expect(await read()).toEqual({
      list: 1,
      detail: 1,
      door: 'attempted',
      tries: 1,
      last: 'no_answer',
      map: 1,
      turfs: 1,
      canvasser: [1, 0],
      lastVisit: false,
      live: [1, 0],
      householdPage: 'no_answer',
      today: [1, 0, 1],
    });
    await tap('undo');
    expect(await read()).toEqual(untouched);
    // The canvasser stays listed, with the time they were last active.
    const undone = await controller.getTurfDetail(auth, turf.id);
    expect(undone.canvassers.find((c) => c.name === 'Sam Volunteer')?.last_knock_at).not.toBeNull();
    // The turf was still worked a moment ago.
    expect((await controller.getTurfs(auth)).find((t) => t.id === turf.id)?.status).toBe('in_field');
    expect((await controller.getTurfDetail(auth, turf.id)).status).toBe('in_field');

    // Undo takes back the result of the door, not what a resident said.
    await send(s.residentIds[0]!, { support: 'supporter' });
    await tap('no_answer');
    await tap('undo');
    expect(await read()).toEqual({
      list: 1,
      detail: 1,
      door: 'conversation',
      tries: 1,
      last: 'conversation',
      map: 1,
      turfs: 1,
      canvasser: [1, 1],
      lastVisit: true,
      live: [1, 1],
      householdPage: 'conversation',
      today: [1, 1, 0],
    });
  });

  it('carries prior ID, unit and yard-sign standing out to the walk list', async () => {
    // A walk list is useful on its first morning only if it shows what the CRM already
    // knows — otherwise every door reads "no ID" until your own team has knocked it.
    const [alice] = s.residentIds;
    await db
      .insertInto('campaign_person_facts')
      .values({
        tenant_id: s.tenantId,
        campaign_id: s.campaignId,
        person_id: alice!,
        support_level: 'leaning',
        voting_status: 'voted_advance',
        createdby_id: s.userId,
        updatedby_id: s.userId,
      })
      .execute();
    await db
      .updateTable('households')
      .set({ apt: '302' })
      .where('tenant_id', '=', s.tenantId)
      .where('id', '=', s.householdIds[0]!)
      .execute();
    await db
      .insertInto('delivery_requests')
      .values({
        tenant_id: s.tenantId,
        campaign_id: s.campaignId,
        household_id: s.householdIds[0]!,
        source: 'manual',
        status: 'new',
        createdby_id: s.userId,
        updatedby_id: s.userId,
      })
      .execute();

    await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 40 });
    const turf = (await controller.getTurfs(auth)).find((t) => t.door_count > 0);
    if (!turf) throw new Error('expected a turf');
    const { token } = await controller.assignTurf(auth, {
      turf_id: turf.id,
      team_id: null,
      volunteer_person_id: s.volunteerPersonId,
    });
    const session = await mintApprovedSession(db, s.tenantId, s.volunteerPersonId, s.userId);
    const companion = await controller.getCompanionTurf(token, session);

    const home = companion.households.find((h) => h.id === s.householdIds[0]);
    if (!home) throw new Error('expected the seeded door');
    expect(home.apt).toBe('302');
    // Bare digits get "Unit" in front so 302 cannot read as part of the street number.
    expect(home.address).toContain('Unit 302');
    expect(home.yard_sign?.status).toBe('requested');
    const person = home.people.find((p) => p.id === alice);
    expect(person?.support).toBe('leaning');
    expect(person?.voting_status).toBe('voted_advance');
    expect(person?.last_name).toBe('Door');
    // Still payload-minimized: prior ID widened the payload, contact details did not.
    expect(JSON.stringify(companion)).not.toMatch(/@example\.com/);
  });

  it('a canvasser delivering the sign flips the request, and undo puts it back', async () => {
    const householdId = s.householdIds[0]!;
    const request = await db
      .insertInto('delivery_requests')
      .values({
        tenant_id: s.tenantId,
        campaign_id: s.campaignId,
        household_id: householdId,
        source: 'manual',
        status: 'approved',
        createdby_id: s.userId,
        updatedby_id: s.userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();

    await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 40 });
    const turf = (await controller.getTurfs(auth)).find((t) => t.door_count > 0);
    if (!turf) throw new Error('expected a turf');
    const { token } = await controller.assignTurf(auth, {
      turf_id: turf.id,
      team_id: null,
      volunteer_person_id: s.volunteerPersonId,
    });
    const session = await mintApprovedSession(db, s.tenantId, s.volunteerPersonId, s.userId);
    const before = await controller.getCompanionTurf(token, session);
    expect(before.households.find((h) => h.id === householdId)?.yard_sign?.status).toBe('requested');

    const { acks } = await controller.postCompanionResults(token, session, [
      {
        op_id: 'op-sign-1',
        recorded_at: null,
        type: 'yard_sign',
        payload: { household_id: householdId, delivered: true },
      },
    ]);
    expect(acks[0]?.status).toBe('applied');

    const readRequest = async () =>
      db
        .selectFrom('delivery_requests')
        .select(['status'])
        .where('tenant_id', '=', s.tenantId)
        .where('id', '=', String(request.id))
        .executeTakeFirst();

    expect((await readRequest())?.status).toBe('delivered');
    // And the door says so on the next load, instead of still asking for a sign.
    const after = await controller.getCompanionTurf(token, session);
    expect(after.households.find((h) => h.id === householdId)?.yard_sign?.status).toBe('delivered');

    // Undo returns the sign to owed.
    await controller.postCompanionResults(token, session, [
      {
        op_id: 'op-sign-2',
        recorded_at: null,
        type: 'yard_sign',
        payload: { household_id: householdId, delivered: false },
      },
    ]);
    expect((await readRequest())?.status).toBe('approved');
  });

  it('records deceased, a data-error task, and the senior band from the door', async () => {
    await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 40 });
    const turf = (await controller.getTurfs(auth)).find((t) => t.door_count > 0);
    if (!turf) throw new Error('expected a turf');
    const { token } = await controller.assignTurf(auth, {
      turf_id: turf.id,
      team_id: null,
      volunteer_person_id: s.volunteerPersonId,
    });
    const session = await mintApprovedSession(db, s.tenantId, s.volunteerPersonId, s.userId);
    const companion = await controller.getCompanionTurf(token, session);
    const home = companion.households.find((h) => h.people.length > 1);
    if (!home) throw new Error('expected a door with two residents');
    // Pick the residents by name, not by position: the payload sorts them by person id and
    // the fixture assigns those ids randomly, so position does not tell you who is who.
    const alice = home.people.find((p) => p.name.startsWith('Alice'));
    const bob = home.people.find((p) => p.name.startsWith('Bob'));
    if (!alice || !bob) throw new Error('expected Alice and Bob at this door');

    const { acks } = await controller.postCompanionResults(token, session, [
      {
        op_id: 'op-dead-1',
        recorded_at: null,
        type: 'person_result',
        payload: { household_id: home.id, person_id: alice.id, result: 'deceased' },
      },
      {
        op_id: 'op-err-1',
        recorded_at: null,
        type: 'person_result',
        payload: { household_id: home.id, person_id: bob.id, result: 'data_error', note: 'Nobody by that name here' },
      },
      {
        op_id: 'op-senior-1',
        recorded_at: null,
        type: 'survey',
        payload: {
          household_id: home.id,
          person_id: bob.id,
          support: null,
          issues: [],
          wants_volunteer: false,
          wants_yard_sign: false,
          set_dnc: false,
          senior: true,
          subscribe: false,
        },
      },
    ]);
    expect(acks.map((a) => a.status)).toEqual(['applied', 'applied', 'applied']);

    // Deceased stamps the date AND stops contact — the harm is one more letter.
    const alicePerson = await db
      .selectFrom('persons')
      .select(['deceased_at', 'do_not_contact'])
      .where('tenant_id', '=', s.tenantId)
      .where('id', '=', alice.id)
      .executeTakeFirstOrThrow();
    expect(alicePerson.deceased_at).not.toBeNull();
    expect(alicePerson.do_not_contact).toBe(true);

    // "Error in data" changes nothing about the person — it asks a human to look.
    const bobPerson = await db
      .selectFrom('persons')
      .select(['first_name', 'senior', 'do_not_contact'])
      .where('tenant_id', '=', s.tenantId)
      .where('id', '=', bob.id)
      .executeTakeFirstOrThrow();
    expect(bobPerson.first_name).toBe('Bob');
    expect(bobPerson.do_not_contact).toBe(false);
    // A save carrying only "65 or older" is still a save worth keeping.
    expect(bobPerson.senior).toBe(true);

    const tasks = await db
      .selectFrom('tasks')
      .select(['name', 'details', 'assigned_to', 'person_id'])
      .where('tenant_id', '=', s.tenantId)
      .execute();
    expect(tasks).toHaveLength(1);
    expect(tasks[0]?.name).toContain('Bob Door');
    expect(tasks[0]?.details).toContain('Nobody by that name here');
    // Owned by the campaign admin, because an unassigned task is one nobody notices.
    expect(String(tasks[0]?.assigned_to)).toBe(s.userId);

    // A second report about the same person does not become a second task.
    await controller.postCompanionResults(token, session, [
      {
        op_id: 'op-err-2',
        recorded_at: null,
        type: 'person_result',
        payload: { household_id: home.id, person_id: bob.id, result: 'data_error', note: 'Still wrong' },
      },
    ]);
    expect(await db.selectFrom('tasks').select('id').where('tenant_id', '=', s.tenantId).execute()).toHaveLength(1);

    // Un-ticking the toggle is a correction, and only ever clears a value that was true.
    await controller.postCompanionResults(token, session, [
      {
        op_id: 'op-senior-2',
        recorded_at: null,
        type: 'survey',
        payload: {
          household_id: home.id,
          person_id: bob.id,
          support: 'undecided',
          issues: [],
          wants_volunteer: false,
          wants_yard_sign: false,
          set_dnc: false,
          senior: false,
          subscribe: false,
        },
      },
    ]);
    const corrected = await db
      .selectFrom('persons')
      .select('senior')
      .where('tenant_id', '=', s.tenantId)
      .where('id', '=', bob.id)
      .executeTakeFirstOrThrow();
    expect(corrected.senior).toBe(false);

    // Everyone else stays NULL: "nobody has asked" is not the same claim as "under 65".
    const untouched = await db
      .selectFrom('persons')
      .select('senior')
      .where('tenant_id', '=', s.tenantId)
      .where('id', '=', s.volunteerPersonId)
      .executeTakeFirstOrThrow();
    expect(untouched.senior).toBeNull();

    // The door reads it back: a deceased resident is marked, not quietly removed.
    const after = await controller.getCompanionTurf(token, session);
    const reread = after.households.find((h) => h.id === home.id);
    expect(reread?.people.find((p) => p.id === alice.id)?.deceased).toBe(true);
    expect(reread?.people.find((p) => p.id === bob.id)?.result).toBe('canvassed');
  });

  // field2-9: an older "nobody home" used to be sent beside a newer conversation with a resident.
  it('sends a door outcome to the phone only when no resident has talked since', async () => {
    await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 40 });
    const [turf] = await controller.getTurfs(auth);
    if (!turf) throw new Error('expected a turf');
    const { token } = await controller.assignTurf(auth, {
      turf_id: turf.id,
      team_id: null,
      volunteer_person_id: s.volunteerPersonId,
    });
    const session = await mintApprovedSession(db, s.tenantId, s.volunteerPersonId, s.userId);
    const companion = await controller.getCompanionTurf(token, session);
    const home = companion.households.find((h) => h.people.length > 0);
    const resident = home?.people[0];
    if (!home || !resident) throw new Error('expected a door with a resident');
    const minutesAgo = (n: number): string => new Date(Date.now() - n * 60_000).toISOString();
    const noAnswer = (op_id: string, minutes: number) => ({
      op_id,
      recorded_at: minutesAgo(minutes),
      type: 'door_outcome' as const,
      payload: { household_id: home.id, outcome: 'no_answer' as const },
    });
    const door = async () =>
      (await controller.getCompanionTurf(token, session)).households.find((h) => h.id === home.id);

    // One resident not being home is no conversation, so the door outcome stands.
    await controller.postCompanionResults(token, session, [
      noAnswer('o1', 40),
      {
        op_id: 'o2',
        recorded_at: minutesAgo(30),
        type: 'person_result',
        payload: { household_id: home.id, person_id: resident.id, result: 'not_home' },
      },
    ]);
    expect((await door())?.door_outcome).toBe('no_answer');

    await controller.postCompanionResults(token, session, [
      {
        op_id: 'o3',
        recorded_at: minutesAgo(20),
        type: 'survey',
        payload: {
          household_id: home.id,
          person_id: resident.id,
          support: 'supporter',
          issues: [],
          wants_volunteer: false,
          wants_yard_sign: false,
          yard_sign_delivered: false,
          set_dnc: false,
          senior: false,
          subscribe: false,
        },
      },
    ]);
    const talked = await door();
    expect(talked?.door_outcome).toBeNull();
    expect(talked?.people.find((p) => p.id === resident.id)?.result).toBe('canvassed');

    await controller.postCompanionResults(token, session, [noAnswer('o4', 10)]);
    expect((await door())?.door_outcome).toBe('no_answer');
  });

  it('handles door outcomes, clears, no-conversation codes, and add-person-at-door', async () => {
    await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 40 });
    const [turf] = await controller.getTurfs(auth);
    if (!turf) throw new Error('expected a turf');
    const { token } = await controller.assignTurf(auth, {
      turf_id: turf.id,
      team_id: null,
      volunteer_person_id: s.volunteerPersonId,
    });
    const session = await mintApprovedSession(db, s.tenantId, s.volunteerPersonId, s.userId);
    const companion = await controller.getCompanionTurf(token, session);
    const emptyDoor = companion.households.find((h) => h.people.length === 0);
    const homeDoor = companion.households.find((h) => h.people.length > 0);
    if (!emptyDoor || !homeDoor) throw new Error('expected doors');

    const { acks } = await controller.postCompanionResults(token, session, [
      {
        op_id: 'd1',
        recorded_at: null,
        type: 'door_outcome',
        payload: { household_id: emptyDoor.id, outcome: 'no_answer' },
      },
      {
        op_id: 'd2',
        recorded_at: null,
        type: 'person_result',
        payload: { household_id: homeDoor.id, person_id: homeDoor.people[0]!.id, result: 'moved' },
      },
      {
        op_id: 'd3',
        recorded_at: null,
        type: 'person_create',
        payload: { household_id: homeDoor.id, name: 'Casey New Neighbor' },
      },
    ]);
    expect(acks.map((a) => a.status)).toEqual(['applied', 'applied', 'applied']);
    const newPersonId = acks[2]?.person_id;
    expect(newPersonId).toBeTruthy();

    // Payload shows the outcome + the new person; clearing re-opens the door.
    let reload = await controller.getCompanionTurf(token, session);
    expect(reload.households.find((h) => h.id === emptyDoor.id)?.door_outcome).toBe('no_answer');
    expect(reload.households.find((h) => h.id === homeDoor.id)?.people.map((p) => p.id)).toContain(newPersonId);
    expect(
      reload.households.find((h) => h.id === homeDoor.id)?.people.find((p) => p.id === homeDoor.people[0]!.id)?.result,
    ).toBe('moved');

    await controller.postCompanionResults(token, session, [
      { op_id: 'd4', recorded_at: null, type: 'clear_outcome', payload: { household_id: emptyDoor.id } },
    ]);
    reload = await controller.getCompanionTurf(token, session);
    expect(reload.households.find((h) => h.id === emptyDoor.id)?.door_outcome).toBeNull();

    // "Added at door" tag on the created person.
    const tagged = await db
      .selectFrom('map_peoples_tags')
      .innerJoin('tags', 'tags.id', 'map_peoples_tags.tag_id')
      .select('tags.name')
      .where('map_peoples_tags.tenant_id', '=', s.tenantId)
      .where('map_peoples_tags.person_id', '=', String(newPersonId))
      .execute();
    expect(tagged.map((t) => t.name)).toContain('added at door');

    // An op against a household outside the turf is rejected (ack, not throw).
    const bad = await controller.postCompanionResults(token, session, [
      {
        op_id: 'd5',
        recorded_at: null,
        type: 'door_outcome',
        payload: { household_id: '999999999', outcome: 'no_answer' },
      },
    ]);
    expect(bad.acks[0]?.status).toBe('rejected');
  });

  it('re-answers a retried person_create with the id it created the first time', async () => {
    await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 40 });
    const [turf] = await controller.getTurfs(auth);
    if (!turf) throw new Error('expected a turf');
    const { token } = await controller.assignTurf(auth, {
      turf_id: turf.id,
      team_id: null,
      volunteer_person_id: s.volunteerPersonId,
    });
    const session = await mintApprovedSession(db, s.tenantId, s.volunteerPersonId, s.userId);
    const companion = await controller.getCompanionTurf(token, session);
    const door = companion.households[0];
    if (!door) throw new Error('expected a door');

    const op = {
      op_id: 'op-create-retry',
      recorded_at: null,
      type: 'person_create' as const,
      payload: { household_id: door.id, name: 'Robin Newcomer' },
    };

    const first = await controller.postCompanionResults(token, session, [op]);
    expect(first.acks[0]?.status).toBe('applied');
    const personId = first.acks[0]?.person_id;
    expect(personId).toBeTruthy();

    // The phone never saw that reply (dropped connection) and sends the batch again.
    // Without the stored result this came back as a bare `duplicate`, the phone kept
    // its `tmp-…` placeholder, and every queued survey for that person jammed forever.
    const retry = await controller.postCompanionResults(token, session, [op]);
    expect(retry.acks[0]?.status).toBe('duplicate');
    expect(retry.acks[0]?.person_id).toBe(personId);

    // Still exactly one person: the duplicate answered from the ledger, it did not re-apply.
    const people = await db
      .selectFrom('persons')
      .select('id')
      .where('tenant_id', '=', s.tenantId)
      .where('first_name', '=', 'Robin')
      .execute();
    expect(people).toHaveLength(1);
  });

  it('rejects an invalid Companion token', async () => {
    await expect(controller.getCompanionTurf('not-a-real-token', null)).rejects.toThrow();
  });

  it('summarises the field for the header sentence', async () => {
    await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 20 });
    const summary = await controller.getFieldSummary(auth);
    expect(summary.turfCount).toBeGreaterThanOrEqual(2);
    expect(summary.doorsTotal).toBe(40);
    expect(summary.doorsAttempted).toBe(0);
    // Freshly cut, everything is waiting for a canvasser.
    expect(summary.waitingCount).toBe(summary.turfCount);
    expect(summary.inFieldCount).toBe(0);
  });

  it('counts the same turfs as waiting for a canvasser in the table, the header and the Live tab', async () => {
    const counts = async (): Promise<{ table: number; header: number; live: number }> => {
      const [turfs, summary, live] = await Promise.all([
        controller.getTurfs(auth),
        controller.getFieldSummary(auth),
        controller.getLive(auth),
      ]);
      return {
        table: turfs.filter((t) => t.status === 'draft').length,
        header: summary.waitingCount,
        live: live.turfs.filter((t) => t.status === 'waiting').length,
      };
    };
    await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 20 });
    const turfs = await controller.getTurfs(auth);
    const all = turfs.length;
    const [first, second] = turfs;
    if (!first || !second) throw new Error('expected two turfs');
    expect(await counts()).toEqual({ table: all, header: all, live: all });

    // Assigned and not started yet: it has someone, so it no longer waits for one.
    await controller.assignTurf(auth, { turf_id: first.id, team_id: null, volunteer_person_id: s.volunteerPersonId });
    expect(await counts()).toEqual({ table: all - 1, header: all - 1, live: all - 1 });
    expect((await controller.getLive(auth)).turfs.find((t) => t.id === first.id)?.status).toBe('not_started');

    // Knocked a moment ago, but its only volunteer was taken off: it waits again.
    const session = await mintApprovedSession(db, s.tenantId, s.volunteerPersonId, s.userId);
    const [door] = (await controller.getCompanionTurfBySession(session, first.id)).households;
    if (!door) throw new Error('expected a door');
    await controller.postCompanionResultsBySession(session, first.id, [
      {
        op_id: 'op-waiting-1',
        recorded_at: null,
        type: 'door_outcome',
        payload: { household_id: door.id, outcome: 'no_answer' },
      },
    ]);
    expect(await counts()).toEqual({ table: all - 1, header: all - 1, live: all - 1 });
    await controller.removeVolunteerFromTurf(auth, {
      turf_id: first.id,
      volunteer_person_id: s.volunteerPersonId,
    });
    expect(await counts()).toEqual({ table: all, header: all, live: all });

    // A retired turf is closed, so nobody has to be found for it.
    await controller.retireTurf(auth, second.id);
    expect(await counts()).toEqual({ table: all - 1, header: all - 1, live: all - 1 });
  });

  // field-10: an area that was cut, retired and cut again was counted twice.
  it('leaves retired turfs out of the header sentence', async () => {
    await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 20 });
    for (const t of await controller.getTurfs(auth)) await controller.retireTurf(auth, t.id);
    expect(await controller.getFieldSummary(auth)).toMatchObject({ turfCount: 0, doorsTotal: 0, doorsAttempted: 0 });

    const { created } = await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 20 });
    expect(await controller.getFieldSummary(auth)).toMatchObject({ turfCount: created, doorsTotal: 40 });
  });

  it('builds a field report from synced knocks', async () => {
    await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 40 });
    const [turf] = await controller.getTurfs(auth);
    if (!turf) throw new Error('expected a turf');
    const { token } = await controller.assignTurf(auth, {
      turf_id: turf.id,
      team_id: null,
      volunteer_person_id: s.volunteerPersonId,
    });
    const session = await mintApprovedSession(db, s.tenantId, s.volunteerPersonId, s.userId);
    const companion = await controller.getCompanionTurf(token, session);
    await controller.postCompanionResults(token, session, [
      {
        op_id: 'fr-1',
        recorded_at: null,
        type: 'survey',
        payload: {
          household_id: companion.households[0]!.id,
          person_id: null,
          support: 'supporter',
          issues: [],
          wants_volunteer: false,
          wants_yard_sign: false,
          set_dnc: false,
          subscribe: false,
        },
      },
      {
        op_id: 'fr-2',
        recorded_at: null,
        type: 'door_outcome',
        payload: { household_id: companion.households[1]!.id, outcome: 'no_answer' },
      },
    ]);

    const report = await controller.getFieldReport(auth, { range: 'campaign' });
    expect(report.doors).toBe(2);
    expect(report.conversations).toBe(1);
    expect(report.supportIds).toBe(1);
    expect(report.contactRatePct).toBe(50);
    expect(report.topCanvassers[0]?.name).toBe('Sam Volunteer');
    // Both knocks landed on a canvass-mode turf, so the by-mode split holds one bucket
    // whose numbers agree with the totals.
    expect(report.byMode).toEqual([
      { mode: 'canvass', doors: 2, conversations: 1, supporter: 1, already_voted: 0, reminded: 0 },
    ]);
  });

  it('maps coverage: a door per geocoded household, coloured by its knock status, with turf hulls and a by-boundary roll-up', async () => {
    await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 40 });
    const [turf] = await controller.getTurfs(auth);
    if (!turf) throw new Error('expected a turf');
    const { token } = await controller.assignTurf(auth, {
      turf_id: turf.id,
      team_id: null,
      volunteer_person_id: s.volunteerPersonId,
    });
    const session = await mintApprovedSession(db, s.tenantId, s.volunteerPersonId, s.userId);
    const companion = await controller.getCompanionTurf(token, session);
    await controller.postCompanionResults(token, session, [
      {
        op_id: 'cov-1',
        recorded_at: null,
        type: 'survey',
        payload: {
          household_id: companion.households[0]!.id,
          person_id: null,
          support: 'supporter',
          issues: [],
          wants_volunteer: false,
          wants_yard_sign: false,
          set_dnc: false,
          subscribe: false,
        },
      },
      {
        op_id: 'cov-2',
        recorded_at: null,
        type: 'door_outcome',
        payload: { household_id: companion.households[1]!.id, outcome: 'no_answer' },
      },
    ]);

    const cov = await fullCoverage({ range: 'campaign' });

    // One dot per geocoded door only — the 3 ungeocoded households are excluded.
    expect(cov.doors.length).toBe(40);
    const byStatus = { conversation: 0, attempted: 0, not_yet: 0 };
    for (const d of cov.doors) byStatus[d.status] += 1;
    expect(byStatus.conversation).toBe(1);
    expect(byStatus.attempted).toBe(1);
    expect(byStatus.not_yet).toBe(38);

    // Every turf gets a boundary hull of at least a triangle, and carries its own exact counts.
    expect(cov.turfs.length).toBeGreaterThanOrEqual(1);
    for (const t of cov.turfs) expect(t.path.length).toBeGreaterThanOrEqual(3);
    // The per-turf counts are what the map shades by when there are too many doors to draw, so
    // they have to account for every door exactly once, like the by-area roll-up below does.
    expect(cov.turfs.reduce((n, t) => n + t.doors, 0)).toBe(40);
    expect(cov.turfs.reduce((n, t) => n + t.conversation, 0)).toBe(1);
    expect(cov.turfs.reduce((n, t) => n + t.attempted, 0)).toBe(1);
    expect(cov.turfs.reduce((n, t) => n + t.not_yet, 0)).toBe(38);

    // Both counts describe the same 40 doors when no rectangle was asked for.
    expect(cov.doors_in_view).toBe(40);
    expect(cov.doors_total).toBe(40);

    // By-boundary roll-up covers every mapped door exactly once.
    const areaDoors = cov.byBoundary.reduce((n, a) => n + a.doors, 0);
    expect(areaDoors).toBe(40);
    expect(cov.byBoundary.map((a) => a.boundary_name).sort()).toEqual(['W1', 'W2']);
    // The campaign declares no office, so the word is the neutral default rather than a guess.
    expect(cov.boundary_label).toBe('Subdivision');
    expect(cov.boundary_label_plural).toBe('Subdivisions');
  });

  it('maps coverage for only the rectangle asked for, and re-sends nothing that describes the workspace', async () => {
    await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 40 });

    // The seeded doors run from latitude 41.850 to 41.857. This rectangle takes the lower part of
    // that spread and every longitude, so it holds some doors but not all of them.
    const cov = await controller.getCoverage(auth, {
      range: 'campaign',
      viewport: { north: 41.8525, south: 41.8495, east: -87.6, west: -87.7 },
    });

    expect(cov.doors_only).toBe(true);
    expect(cov.doors_in_view).toBeGreaterThan(0);
    expect(cov.doors_in_view).toBeLessThan(40);
    expect(cov.doors.length).toBe(cov.doors_in_view);
    for (const d of cov.doors) {
      expect(d.lat).toBeGreaterThanOrEqual(41.8495);
      expect(d.lat).toBeLessThanOrEqual(41.8525);
    }

    // The turf outlines, the by-area roll-up, the workspace total and the area word all describe
    // the whole workspace, so moving the map cannot change any of them. Scoping them to the
    // rectangle would make a turf read as barely walked purely because most of it was off screen;
    // recomputing them unchanged would rebuild every turf's hull to send back what the caller
    // already has. So a rectangle request carries none of them, and the caller keeps its own.
    expect(Object.keys(cov).sort()).toEqual(['doors', 'doors_in_view', 'doors_only']);

    // The request with no rectangle is the one that carries them, over the same doors.
    const whole = await fullCoverage({ range: 'campaign' });
    expect(whole.doors_only).toBe(false);
    expect(whole.doors_total).toBe(40);
    expect(whole.turfs.reduce((n, t) => n + t.doors, 0)).toBe(40);
    expect(whole.byBoundary.reduce((n, a) => n + a.doors, 0)).toBe(40);
  });

  it('sends no doors at all once too many are in view, rather than a sample of them', async () => {
    await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 40 });
    const [turf] = await controller.getTurfs(auth);
    if (!turf) throw new Error('expected a turf');

    // Enough extra doors in this turf to cross the cap. A sample would be worse than nothing here:
    // whichever doors happened to be sent would decide which parts of the map look walked.
    const extra = COVERAGE_MAX_DOORS + 1 - 40;
    const base = Number(rand()) * 10_000;
    const ids = Array.from({ length: extra }, (_unused, i) => String(base + i));
    await db
      .insertInto('households')
      .values(
        ids.map((id, i) => ({
          id,
          tenant_id: s.tenantId,
          campaign_id: s.campaignId,
          createdby_id: s.userId,
          updatedby_id: s.userId,
          street_num: String(i),
          street1: 'Crowded Ave',
          city: 'Springfield',
          lat: 41.85 + (i % 40) * 0.0005,
          lng: -87.69 + Math.floor(i / 40) * 0.0005,
          geocoding_status: 'success',
        })),
      )
      .execute();
    await db
      .insertInto('turf_households')
      .values(
        ids.map((id) => ({
          tenant_id: s.tenantId,
          turf_id: turf.id,
          household_id: id,
          createdby_id: s.userId,
          updatedby_id: s.userId,
        })),
      )
      .execute();

    const cov = await fullCoverage({ range: 'campaign' });

    expect(cov.doors_in_view).toBe(COVERAGE_MAX_DOORS + 1);
    expect(cov.doors).toEqual([]);
    // The shaded outlines are what the map falls back to, so they must still be there and must
    // still account for every door — that is the whole reason dropping the doors is acceptable.
    // Past the cap these counts come from the SQL aggregate, not from per-door rows, so this
    // also pins that the aggregate and the per-door derivation agree.
    expect(cov.turfs.length).toBeGreaterThanOrEqual(1);
    expect(cov.turfs.reduce((n, t) => n + t.doors, 0)).toBe(COVERAGE_MAX_DOORS + 1);
    for (const t of cov.turfs) expect(t.path.length).toBeGreaterThanOrEqual(3);
    // The by-area roll-up is folded from the same per-turf aggregate and still covers every door.
    expect(cov.byBoundary.reduce((n, a) => n + a.doors, 0)).toBe(COVERAGE_MAX_DOORS + 1);

    // A zoomed-out rectangle holds the same overflow. The pan path counts the doors in view
    // FIRST and skips the per-door read entirely when they will not be sent — so the answer is
    // the exact count with no doors, never a sample.
    const wide = await controller.getCoverage(auth, {
      range: 'campaign',
      viewport: { north: 90, south: -90, east: 180, west: -180 },
    });
    expect(wide.doors_only).toBe(true);
    expect(wide.doors).toEqual([]);
    expect(wide.doors_in_view).toBe(COVERAGE_MAX_DOORS + 1);
  });

  it('refreshes a turf from its list, dropping members that left (knocks preserved)', async () => {
    await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 40 });
    const [turf] = await controller.getTurfs(auth);
    if (!turf) throw new Error('expected a turf');
    const { token } = await controller.assignTurf(auth, {
      turf_id: turf.id,
      team_id: null,
      volunteer_person_id: s.volunteerPersonId,
    });
    const session = await mintApprovedSession(db, s.tenantId, s.volunteerPersonId, s.userId);
    const companion = await controller.getCompanionTurf(token, session);
    const droppedDoor = companion.households[0]!.id;
    await controller.postCompanionResults(token, session, [
      {
        op_id: 'rf-1',
        recorded_at: null,
        type: 'survey',
        payload: {
          household_id: droppedDoor,
          person_id: null,
          support: 'undecided',
          issues: [],
          wants_volunteer: false,
          wants_yard_sign: false,
          set_dnc: false,
          subscribe: false,
        },
      },
    ]);

    const progress = async () => {
      const listed = (await controller.getTurfs(auth)).find((t) => t.id === turf.id);
      const detail = await controller.getTurfDetail(auth, turf.id);
      return { list: listed?.attempted, detail: detail.attempted };
    };
    expect(await progress()).toEqual({ list: 1, detail: 1 });

    // Remove that household from the list universe.
    await db
      .deleteFrom('map_lists_households')
      .where('tenant_id', '=', s.tenantId)
      .where('household_id', '=', droppedDoor)
      .execute();

    const result = await controller.refreshFromList(auth, turf.id);
    expect(result.removed).toBe(1);
    // field-5: progress is about the doors the turf has now.
    expect(await progress()).toEqual({ list: 0, detail: 0 });
    // An ordinary turf still knows its map, so the response does not claim otherwise.
    expect(result.boundary_map_missing).toBe(false);

    // The knock history survives even though the door was removed.
    const knocks = await db
      .selectFrom('turf_knocks')
      .selectAll()
      .where('tenant_id', '=', s.tenantId)
      .where('household_id', '=', droppedDoor)
      .execute();
    expect(knocks.length).toBe(1);
  });

  // field-5: knocked doors leave a "Never canvassed" list, and the turf then read as finished.
  it('does not call a turf complete because its knocked doors were refreshed away', async () => {
    const kept = [s.householdIds[0]!, s.householdIds[2]!];
    await db
      .deleteFrom('map_lists_households')
      .where('tenant_id', '=', s.tenantId)
      .where('household_id', 'not in', kept)
      .execute();
    const { turf, send } = await surveyAtFirstDoor();
    expect(turf.door_count).toBe(2);
    await send(s.residentIds[0]!, { support: 'supporter' });
    await db
      .deleteFrom('map_lists_households')
      .where('tenant_id', '=', s.tenantId)
      .where('household_id', '=', s.householdIds[0]!)
      .execute();
    await controller.refreshFromList(auth, turf.id);

    const [listed] = await controller.getTurfs(auth);
    expect(listed).toMatchObject({ door_count: 1, attempted: 0, status: 'in_field' });
    expect(await controller.getTurfDetail(auth, turf.id)).toMatchObject({
      door_count: 1,
      attempted: 0,
      status: 'in_field',
    });
  });

  it('a turf cut outside every area of the map records the map, and refresh cannot steal doors from named areas', async () => {
    // Three doors lose their area rows: still geocoded, still in the list, but outside every
    // area of the map the cut resolves.
    const outside = s.householdIds.slice(0, 3);
    await db
      .deleteFrom('household_districts')
      .where('tenant_id', '=', s.tenantId)
      .where('household_id', 'in', outside)
      .execute();

    await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 40 });
    const turfs = await controller.getTurfs(auth);
    const leftover = turfs.find((t) => t.boundary_name == null);
    const w1 = turfs.find((t) => t.boundary_name === 'W1');
    if (!leftover || !w1) throw new Error('expected a leftover turf and a W1 turf');
    expect(leftover.door_count).toBe(3);

    // "Cut against map S, outside every area of it" (set kept, name null) is stored as a state
    // of its own, distinct from "cut with no map" (both null).
    const stored = await db
      .selectFrom('turfs')
      .select(['boundary_set_id', 'boundary_name'])
      .where('tenant_id', '=', s.tenantId)
      .where('id', '=', leftover.id)
      .executeTakeFirstOrThrow();
    expect(String(stored.boundary_set_id)).toBe(s.boundarySetId);
    expect(stored.boundary_name).toBeNull();

    // The coverage roll-up files those doors under 'Unbounded' — the same word the turf pages
    // use — never under 'Unassigned', which on the canvassing page means "no canvasser".
    const cov = await fullCoverage({ range: 'campaign' });
    const bucket = cov.byBoundary.find((a) => a.boundary_name === 'Unbounded');
    expect(bucket?.doors).toBe(3);
    expect(cov.byBoundary.map((a) => a.boundary_name)).not.toContain('Unassigned');

    // Two new list members: one inside W1, one outside every area.
    const insideNew = await addListedHousehold(db, s, { area: 'W1' });
    const outsideNew = await addListedHousehold(db, s, { area: null });

    // Refreshing the leftover turf FIRST takes only the door that is still outside every area.
    // Before the map id was stored, this turf read as "no map", every unassigned door matched,
    // and it permanently swallowed doors that belonged inside named areas.
    const leftoverRes = await controller.refreshFromList(auth, leftover.id);
    expect(leftoverRes).toEqual({ added: 1, removed: 0, boundary_map_missing: false, left_out: 0 });
    const leftoverDoors = await doorsOf(db, s.tenantId, leftover.id);
    expect(leftoverDoors).toContain(outsideNew);
    expect(leftoverDoors).not.toContain(insideNew);

    // The W1 door is still free, and the W1 turf picks it up.
    const w1Res = await controller.refreshFromList(auth, w1.id);
    expect(w1Res.added).toBe(1);
    expect(await doorsOf(db, s.tenantId, w1.id)).toContain(insideNew);
  });

  it('a turf cut with no map at all takes the unassigned doors near it on refresh, and says how many it left', async () => {
    // The workspace loses its map entirely before the cut.
    await db.deleteFrom('household_districts').where('tenant_id', '=', s.tenantId).execute();
    await db.deleteFrom('boundary_sets').where('tenant_id', '=', s.tenantId).execute();

    const preview = await controller.previewCut(auth, { list_id: s.listId, doors_per_turf: 40 });
    expect(preview.bounded).toBe(false);

    await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 40 });
    const [turf] = await controller.getTurfs(auth);
    if (!turf) throw new Error('expected a turf');
    const stored = await db
      .selectFrom('turfs')
      .select(['boundary_set_id', 'boundary_name'])
      .where('tenant_id', '=', s.tenantId)
      .where('id', '=', turf.id)
      .executeTakeFirstOrThrow();
    expect(stored.boundary_set_id).toBeNull();
    expect(stored.boundary_name).toBeNull();

    // One door beside the turf, and thirty new members across town. No map says the thirty belong
    // anywhere else, but they are not this turf's streets.
    const newDoor = await addListedHousehold(db, s, { area: null });
    for (let i = 0; i < 30; i++) {
      await addListedHousehold(db, s, { area: null, at: { lat: 42.1 + i * 0.001, lng: -87.9 } });
    }
    const res = await controller.refreshFromList(auth, turf.id);
    expect(res).toEqual({ added: 1, removed: 0, boundary_map_missing: false, left_out: 30 });
    expect(await doorsOf(db, s.tenantId, turf.id)).toContain(newDoor);

    // The doors left out are exactly what the next cut of the same list picks up.
    const again = await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 40 });
    expect(again).toMatchObject({ created: 1, already_in_turf: 41 });
  });

  it('keeps a refreshed turf to one and a half times the size it was cut for', async () => {
    await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 20 });
    const w1 = (await controller.getTurfs(auth)).find((t) => t.boundary_name === 'W1');
    if (!w1) throw new Error('expected a W1 turf');
    for (let i = 0; i < 25; i++) await addListedHousehold(db, s, { area: 'W1' });

    const res = await controller.refreshFromList(auth, w1.id);
    expect(w1.door_count + res.added).toBe(30);
    expect(res.left_out).toBe(25 - res.added);
  });

  describe('cutting the same doors again', () => {
    const cut = { doors_per_turf: 20 };
    /** How many turfs each household is in. */
    async function turfsPerDoor(): Promise<number[]> {
      const rows = await db
        .selectFrom('turf_households')
        .select(({ fn }) => ['household_id', fn.countAll<number>().as('turfs')])
        .where('tenant_id', '=', s.tenantId)
        .groupBy('household_id')
        .execute();
      return rows.map((r) => Number(r.turfs));
    }

    it('makes turfs only for the doors no turf covers, and says how many it left out', async () => {
      await controller.cutTurfs(auth, { ...cut, list_id: s.listId });
      const before = (await controller.getTurfs(auth)).length;
      const added = await addListedHousehold(db, s, { area: null });

      const preview = await controller.previewCut(auth, { ...cut, list_id: s.listId });
      expect(preview).toMatchObject({ doors: 1, turfCount: 1, already_in_turf: 40 });
      const res = await controller.cutTurfs(auth, { ...cut, list_id: s.listId });
      expect(res).toEqual({ created: 1, unplaced: 3, already_in_turf: 40 });

      const turfs = await controller.getTurfs(auth);
      expect(turfs).toHaveLength(before + 1);
      const last = turfs.at(-1);
      expect(await doorsOf(db, s.tenantId, String(last?.id))).toEqual([added]);
    });

    it('refuses in words when every door is covered, and changes nothing', async () => {
      await controller.cutTurfs(auth, cut);
      const before = await controller.getTurfs(auth);
      await expect(controller.cutTurfs(auth, cut)).rejects.toThrow(
        'All 40 located doors in the workspace are already in a turf',
      );
      await expect(controller.cutTurfs(auth, { ...cut, list_id: s.listId })).rejects.toThrow('in that list');
      expect(await controller.previewCut(auth, cut)).toMatchObject({ doors: 0, turfCount: 0, already_in_turf: 40 });
      expect(await controller.getTurfs(auth)).toHaveLength(before.length);
    });

    it('frees the doors of a retired turf, which cannot then be put back into use', async () => {
      await controller.cutTurfs(auth, cut);
      const [turf] = await controller.getTurfs(auth);
      if (!turf) throw new Error('expected a turf');
      const doors = await doorsOf(db, s.tenantId, turf.id);
      await controller.retireTurf(auth, turf.id);

      const res = await controller.cutTurfs(auth, cut);
      expect(res.already_in_turf).toBe(40 - doors.length);
      await controller.updateTurf(auth, turf.id, { name: 'Renamed' });
      expect((await controller.getTurfDetail(auth, turf.id)).status).toBe('retired');
      await expect(
        controller.assignTurf(auth, { turf_id: turf.id, team_id: null, volunteer_person_id: s.volunteerPersonId }),
      ).rejects.toThrow('retired turf');
      await expect(controller.refreshFromList(auth, turf.id)).rejects.toThrow('retired turf');
    });

    it('does not count turfs of another mode or another campaign', async () => {
      await controller.cutTurfs(auth, cut);
      expect(await controller.cutTurfs(auth, { ...cut, mode: 'gotv' })).toMatchObject({ already_in_turf: 0 });

      const otherCampaign = rand();
      await db
        .insertInto('campaigns')
        .values({
          id: otherCampaign,
          tenant_id: s.tenantId,
          admin_id: s.userId,
          name: 'Another campaign',
          createdby_id: s.userId,
          updatedby_id: s.userId,
        })
        .execute();
      await db
        .updateTable('turfs')
        .set({ campaign_id: otherCampaign })
        .where('tenant_id', '=', s.tenantId)
        .where('mode', '=', 'canvass')
        .execute();
      expect(await controller.cutTurfs(auth, cut)).toMatchObject({ already_in_turf: 0 });
    });

    it('gives each door to one turf when several people cut at the same time', async () => {
      const results = await Promise.allSettled(Array.from({ length: 4 }, () => controller.cutTurfs(auth, cut)));
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      for (const r of results) {
        if (r.status === 'rejected') expect(String(r.reason)).toContain('already in a turf');
      }
      expect(await turfsPerDoor()).toEqual(Array.from({ length: 40 }, () => 1));
      const names = (await controller.getTurfs(auth)).map((t) => t.name);
      expect(new Set(names).size).toBe(names.length);
    });

    it('gives a new door to one turf when a cut and two refreshes run at the same time', async () => {
      await db.deleteFrom('household_districts').where('tenant_id', '=', s.tenantId).execute();
      await db.deleteFrom('boundary_sets').where('tenant_id', '=', s.tenantId).execute();
      await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 20 });
      const turfs = await controller.getTurfs(auth);
      await addListedHousehold(db, s, { area: null });
      await Promise.allSettled([
        ...turfs.map((t) => controller.refreshFromList(auth, t.id)),
        controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 20 }),
      ]);
      expect(await turfsPerDoor()).toEqual(Array.from({ length: 41 }, () => 1));
    });
  });

  it('files knocks under the day and hour of the workspace, not of UTC', async () => {
    await controller.cutTurfs(auth, { doors_per_turf: 40 });
    const [turf] = await controller.getTurfs(auth);
    if (!turf) throw new Error('expected a turf');
    // Toronto changed its clocks at 2 AM on Sunday 9 March 2025.
    const knocked = [
      '2025-03-08T23:30:00Z', // Saturday 6:30 PM
      '2025-03-09T03:30:00Z', // Saturday 10:30 PM, Sunday in UTC
      '2025-03-09T22:30:00Z', // Sunday 6:30 PM
      '2025-03-10T01:30:00Z', // Sunday 9:30 PM, Monday in UTC
    ];
    await db
      .insertInto('turf_knocks')
      .values(
        knocked.map((knocked_at, i) => ({
          tenant_id: s.tenantId,
          turf_id: turf.id,
          household_id: String(s.householdIds[i]),
          outcome: 'no_answer' as const,
          client_knock_id: `zone-${s.tenantId}-${i}`,
          knocked_at: new Date(knocked_at),
          createdby_id: s.userId,
          updatedby_id: s.userId,
        })),
      )
      .execute();
    const report = (time_zone: string) =>
      new TurfKnocksRepo().getFieldReport({
        tenant_id: s.tenantId,
        from: new Date('2025-03-01T00:00:00Z'),
        to: new Date('2025-04-01T00:00:00Z'),
        time_zone,
      });

    const toronto = await report('America/Toronto');
    expect(toronto.perDay.map((d) => [d.day, d.no_answer])).toEqual([
      ['2025-03-08', 2],
      ['2025-03-09', 2],
    ]);
    expect(toronto.byHour.map((h) => h.hour)).toEqual([18, 21, 22]);
    const kathmandu = await report('Asia/Kathmandu');
    expect(kathmandu.perDay.map((d) => [d.day, d.no_answer])).toEqual([
      ['2025-03-09', 2],
      ['2025-03-10', 2],
    ]);
    expect(kathmandu.byHour.map((h) => h.hour)).toEqual([4, 5, 7, 9]);
    // The older name, which some Postgres servers do not have.
    expect(await report('Asia/Katmandu')).toEqual(kathmandu);

    // The setting is what picks the zone.
    await db
      .insertInto('settings')
      .values({
        tenant_id: s.tenantId,
        key: 'organization.timezone',
        value: JSON.stringify('Asia/Kathmandu'),
        createdby_id: s.userId,
        updatedby_id: s.userId,
      })
      .execute();
    const { content } = await controller.exportFieldReportCsv(auth, { range: 'campaign' });
    expect(content).toContain('By day,2025-03-10,2,0,');
    expect(content).not.toContain('2025-03-08');
  });

  it('counts a door once in the field report, however many results were recorded at it', async () => {
    await controller.cutTurfs(auth, { doors_per_turf: 40 });
    const [turf] = await controller.getTurfs(auth);
    if (!turf) throw new Error('expected a turf');
    const [family, single] = s.householdIds;
    const [ann, ben] = await Promise.all(
      ['Ann', 'Ben'].map(async (first_name) => {
        const by = { createdby_id: s.userId, updatedby_id: s.userId };
        const row = await db
          .insertInto('persons')
          .values({ tenant_id: s.tenantId, campaign_id: s.campaignId, household_id: family, first_name, ...by })
          .returning('id')
          .executeTakeFirstOrThrow();
        return String(row.id);
      }),
    );
    const supporter = { outcome: 'conversation' as const, response: 'supporter' as const };
    const noAnswer = { outcome: 'no_answer' as const };
    // Saturday: two residents of one home, and nobody at another. Sunday: the first home again.
    const knocks = [
      { ...supporter, household_id: family, person_id: ann, knocked_at: '2025-03-08T18:00:00Z' },
      { ...supporter, household_id: family, person_id: ben, knocked_at: '2025-03-08T18:05:00Z' },
      { ...noAnswer, household_id: single, person_id: null, knocked_at: '2025-03-08T19:00:00Z' },
      { ...noAnswer, household_id: family, person_id: null, knocked_at: '2025-03-09T18:00:00Z' },
    ];
    await db
      .insertInto('turf_knocks')
      .values(
        knocks.map((knock, i) => ({
          ...knock,
          tenant_id: s.tenantId,
          turf_id: turf.id,
          canvasser_name: 'Sam Volunteer',
          client_knock_id: `door-${s.tenantId}-${i}`,
          knocked_at: new Date(knock.knocked_at),
          createdby_id: s.userId,
          updatedby_id: s.userId,
        })),
      )
      .execute();

    const report = await new TurfKnocksRepo().getFieldReport({
      tenant_id: s.tenantId,
      from: new Date('2025-03-01T00:00:00Z'),
      to: new Date('2025-04-01T00:00:00Z'),
      time_zone: 'America/Toronto',
    });
    expect({
      doors: report.doors,
      results: report.results,
      conversations: report.conversations,
      noAnswer: report.responseMix.no_answer,
      contactRatePct: report.contactRatePct,
      teams: report.byTeam.map((t) => t.doors),
      canvassers: report.topCanvassers.map((c) => c.doors),
      modes: report.byMode.map((m) => m.doors),
      days: report.perDay.map((d) => [d.day, d.doors]),
    }).toEqual({
      doors: 2,
      results: 4,
      conversations: 2,
      noAnswer: 2,
      contactRatePct: 50,
      teams: [2],
      canvassers: [2],
      modes: [2],
      days: [
        ['2025-03-08', 2],
        ['2025-03-09', 1],
      ],
    });
  });

  it('is honest about a turf whose boundary map is gone: doors still leave, none are added, and the response says why', async () => {
    await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 40 });
    const w1 = (await controller.getTurfs(auth)).find((t) => t.boundary_name === 'W1');
    if (!w1) throw new Error('expected a W1 turf');

    // Migration d's backfill shape — an area name with no map behind it. Deleting the map
    // produces the same state through the FK's ON DELETE SET NULL; writing it directly keeps
    // the other turf out of this test.
    await db
      .updateTable('turfs')
      .set({ boundary_set_id: null })
      .where('tenant_id', '=', s.tenantId)
      .where('id', '=', w1.id)
      .execute();

    // One member leaves the list, one W1 member joins it.
    const [leaving] = await doorsOf(db, s.tenantId, w1.id);
    if (!leaving) throw new Error('expected the W1 turf to have doors');
    await db
      .deleteFrom('map_lists_households')
      .where('tenant_id', '=', s.tenantId)
      .where('household_id', '=', leaving)
      .execute();
    const joining = await addListedHousehold(db, s, { area: 'W1' });

    const res = await controller.refreshFromList(auth, w1.id);
    // The removal is work the refresh still does; the add phase is skipped because 'W1' can no
    // longer be resolved against any map — and the flag says so instead of the response reading
    // as "this turf already matches its list".
    expect(res).toEqual({ added: 0, removed: 1, boundary_map_missing: true, left_out: 0 });
    const doors = await doorsOf(db, s.tenantId, w1.id);
    expect(doors).not.toContain(leaving);
    expect(doors).not.toContain(joining);
  });

  it('picks the boundary map for the campaign’s chamber, not the finer map of the other chamber', async () => {
    // A two-chamber workspace: the seeded map becomes the upper-house map, and a FINER
    // lower-house map arrives. Finest-wins must not cross the chamber line.
    await db
      .updateTable('campaigns')
      .set({ chamber: 'upper' })
      .where('tenant_id', '=', s.tenantId)
      .where('id', '=', s.campaignId)
      .execute();
    await db
      .updateTable('boundary_sets')
      .set({ chamber: 'upper' })
      .where('tenant_id', '=', s.tenantId)
      .where('id', '=', s.boundarySetId)
      .execute();
    await db
      .insertInto('boundary_sets')
      .values({
        tenant_id: s.tenantId,
        slug: `house-map-${rand()}`,
        label: 'House districts',
        jurisdiction: 'other',
        role: 'subdivision',
        source: 'drawn',
        chamber: 'lower',
        feature_count: 99,
        createdby_id: s.userId,
      })
      .execute();

    const boundary = await resolveTurfBoundary(db, { tenant_id: s.tenantId, campaign_id: s.campaignId });
    expect(boundary.set_id).toBe(s.boundarySetId);
  });

  it('opens one turf: every door with what happened at it, and the roster with their work', async () => {
    await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 40 });
    const [turf] = await controller.getTurfs(auth);
    if (!turf) throw new Error('expected a turf');
    const { token } = await controller.assignTurf(auth, {
      turf_id: turf.id,
      team_id: null,
      volunteer_person_id: s.volunteerPersonId,
    });
    const session = await mintApprovedSession(db, s.tenantId, s.volunteerPersonId, s.userId);
    const companion = await controller.getCompanionTurf(token, session);
    const talked = companion.households[0]!.id;
    const noAnswer = companion.households[1]!.id;

    await controller.postCompanionResults(token, session, [
      {
        op_id: 'det-1',
        recorded_at: null,
        type: 'survey',
        payload: {
          household_id: talked,
          person_id: null,
          support: 'supporter',
          issues: [],
          wants_volunteer: false,
          wants_yard_sign: false,
          set_dnc: false,
          subscribe: false,
        },
      },
      {
        op_id: 'det-2',
        recorded_at: null,
        type: 'door_outcome',
        payload: { household_id: noAnswer, outcome: 'no_answer' },
      },
    ]);

    const detail = await controller.getTurfDetail(auth, turf.id);

    // Header numbers are the list page's, derived the same way.
    expect(detail.name).toBe(turf.name);
    expect(detail.door_count).toBe(turf.door_count);
    expect(detail.attempted).toBe(2);
    expect(detail.conversations).toBe(1);
    expect(detail.last_activity_at).not.toBeNull();

    // Every door of the turf is listed, in walk order, each with its own status.
    expect(detail.doors.length).toBe(turf.door_count);
    expect(detail.doors.map((d) => d.walk_order)).toEqual(
      [...detail.doors.map((d) => d.walk_order)].sort((a, b) => a - b),
    );
    // The address parts travel alongside the flattened address string, because the walking
    // order groups by street and sorts by house number and cannot re-parse "218 Alder St".
    const withStreet = detail.doors.find((d) => d.street != null && d.street_num != null);
    expect(withStreet).toBeDefined();
    expect(withStreet?.street).toBe('Main St');
    expect(withStreet?.address).toContain(String(withStreet?.street_num));
    expect(withStreet?.address).toContain('Main St');
    expect(detail.doors.every((d) => 'apt' in d)).toBe(true);

    const talkedDoor = detail.doors.find((d) => d.household_id === talked);
    expect(talkedDoor?.status).toBe('conversation');
    expect(talkedDoor?.last_outcome).toBe('conversation');
    expect(talkedDoor?.last_response).toBe('supporter');
    expect(talkedDoor?.last_canvasser).toBe('Sam Volunteer');
    expect(talkedDoor?.residents.length).toBeGreaterThan(0);
    expect(detail.doors.find((d) => d.household_id === noAnswer)?.status).toBe('attempted');
    expect(detail.doors.filter((d) => d.status === 'not_yet').length).toBe(turf.door_count - 2);

    // The turf is drawn from its own doors.
    expect(detail.boundary.length).toBeGreaterThanOrEqual(3);

    // The canvasser is credited with the doors they actually walked.
    expect(detail.canvassers.length).toBe(1);
    const [canvasser] = detail.canvassers;
    expect(canvasser?.name).toBe('Sam Volunteer');
    expect(canvasser?.active).toBe(true);
    expect(canvasser?.doors).toBe(2);
    expect(canvasser?.conversations).toBe(1);

    // Taking them off the turf does not unmake the doors they walked.
    await controller.removeVolunteerFromTurf(auth, {
      turf_id: turf.id,
      volunteer_person_id: s.volunteerPersonId,
    });
    const after = await controller.getTurfDetail(auth, turf.id);
    expect(after.canvassers.length).toBe(1);
    expect(after.canvassers[0]?.active).toBe(false);
    expect(after.canvassers[0]?.doors).toBe(2);
    expect(after.attempted).toBe(2);
  });

  describe('live volunteer locations', () => {
    /** Cut one turf, put the seed volunteer on it, and hand back their session. */
    async function assignedTurfWithSession(): Promise<{ turfId: string; session: string }> {
      await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 40 });
      const [turf] = await controller.getTurfs(auth);
      if (!turf) throw new Error('expected a turf');
      await controller.assignTurf(auth, {
        turf_id: turf.id,
        team_id: null,
        volunteer_person_id: s.volunteerPersonId,
      });
      const session = await mintApprovedSession(db, s.tenantId, s.volunteerPersonId, s.userId);
      return { turfId: turf.id, session };
    }

    it('opens a shift on the first ping and shows the canvasser live, then wraps on finish', async () => {
      const { turfId, session } = await assignedTurfWithSession();

      await controller.postLocationPing(session, turfId, { lat: 41.85, lng: -87.69, accuracy_m: 12 });
      // 80 m north a minute of wall-clock later would be walking pace; the accumulator
      // compares ping arrival times, so back-date the first ping's mirror to make the
      // second segment plausible rather than instantaneous.
      await db
        .updateTable('canvass_shifts')
        .set({ last_ping_at: new Date(Date.now() - 60_000) })
        .where('tenant_id', '=', s.tenantId)
        .execute();
      await controller.postLocationPing(session, turfId, { lat: 41.8507, lng: -87.69, accuracy_m: 10 });

      const live = await controller.getLive(auth);
      expect(live.out_now).toBe(1);
      expect(live.canvassers.length).toBe(1);
      const [row] = live.canvassers;
      expect(row?.name).toBe('Sam Volunteer');
      expect(row?.turf_id).toBe(turfId);
      expect(row?.location_state).toBe('sharing');
      expect(row?.position?.lat).toBeCloseTo(41.8507, 3);
      expect(row?.path?.length).toBeGreaterThanOrEqual(2);
      // ~78 m between the two pings, at a plausible walking speed.
      expect(row?.distance_m).toBeGreaterThan(50);
      expect(row?.distance_m).toBeLessThan(110);

      const summary = await controller.getFieldSummary(auth);
      expect(summary.outNowCount).toBe(1);

      // The turf reads as being walked while the shift is open.
      expect(live.turfs.find((t) => t.id === turfId)?.status).toBe('walking');

      // Finish: the dot and path go, the row moves to wrapped with an end time.
      await controller.finishCompanionShift(session);
      const after = await controller.getLive(auth);
      expect(after.out_now).toBe(0);
      expect(after.canvassers).toEqual([]);
      expect(after.wrapped.length).toBe(1);
      expect(after.wrapped[0]?.name).toBe('Sam Volunteer');
      expect(after.wrapped[0]?.distance_m).toBe(live.canvassers[0]?.distance_m);
      expect(after.last_shift_ended_at).not.toBeNull();
    });

    it('reports "location off" for a denied permission, and knocks still open the shift', async () => {
      const { turfId, session } = await assignedTurfWithSession();

      // A knock batch alone opens the shift — location never granted.
      const payload = await controller.getCompanionTurfBySession(session, turfId);
      const door = payload.households[0]!;
      await controller.postCompanionResultsBySession(session, turfId, [
        {
          op_id: 'op-live-knock-1',
          recorded_at: null,
          type: 'door_outcome',
          payload: { household_id: door.id, outcome: 'no_answer' },
        },
      ]);
      await controller.postLocationPing(session, turfId, { denied: true });

      const live = await controller.getLive(auth);
      expect(live.canvassers.length).toBe(1);
      const [row] = live.canvassers;
      expect(row?.location_state).toBe('off');
      expect(row?.position).toBeNull();
      expect(row?.path).toBeNull();
      expect(row?.doors).toBe(1);
      expect(row?.tape.some(Boolean)).toBe(true);
    });

    it('keeps the shift of a volunteer without location open for as long as results come in', async () => {
      const { turfId, session } = await assignedTurfWithSession();
      const [door] = (await controller.getCompanionTurfBySession(session, turfId)).households;
      const knock = (op_id: string, household_id = String(door?.id)) =>
        controller.postCompanionResultsBySession(session, turfId, [
          { op_id, recorded_at: null, type: 'door_outcome', payload: { household_id, outcome: 'no_answer' } },
        ]);
      const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);
      const quietMinutes = async () => {
        const shifts = await db
          .selectFrom('canvass_shifts')
          .select('last_activity_at')
          .where('tenant_id', '=', s.tenantId)
          .execute();
        expect(shifts).toHaveLength(1);
        return Math.round((Date.now() - new Date(shifts[0].last_activity_at).getTime()) / 60_000);
      };

      await knock('op-shift-activity-1');
      await db
        .updateTable('canvass_shifts')
        .set({ started_at: minutesAgo(60), last_activity_at: minutesAgo(20) })
        .where('tenant_id', '=', s.tenantId)
        .execute();
      // A refused result is not work at a door.
      expect((await knock('op-shift-activity-2', '1')).acks[0]?.status).toBe('rejected');
      expect(await quietMinutes()).toBe(20);
      expect((await knock('op-shift-activity-3')).acks[0]?.status).toBe('applied');
      expect(await quietMinutes()).toBe(0);
    });

    it('no longer counts a quiet volunteer as out on the page of all turfs', async () => {
      const { turfId, session } = await assignedTurfWithSession();
      await controller.postLocationPing(session, turfId, { lat: 41.85, lng: -87.69, accuracy_m: 12 });
      expect((await controller.getFieldSummary(auth)).outNowCount).toBe(1);
      await db
        .updateTable('canvass_shifts')
        .set({ last_activity_at: new Date(Date.now() - 45 * 60_000) })
        .where('tenant_id', '=', s.tenantId)
        .execute();
      expect((await controller.getFieldSummary(auth)).outNowCount).toBe(0);
    });

    it('closes a quiet shift at its last activity, not the moment the timeout was noticed', async () => {
      const { turfId, session } = await assignedTurfWithSession();
      await controller.postLocationPing(session, turfId, { lat: 41.85, lng: -87.69, accuracy_m: 12 });

      const lastActivity = new Date(Date.now() - 45 * 60 * 1000);
      await db
        .updateTable('canvass_shifts')
        .set({ last_activity_at: lastActivity })
        .where('tenant_id', '=', s.tenantId)
        .execute();

      const live = await controller.getLive(auth);
      expect(live.out_now).toBe(0);
      // The claim under test is "closed at its last activity (45 min ago), not at notice time
      // (now)" — so read ended_at straight off the shift row. The previous assertions went
      // through live.wrapped, which filters to shifts that ended TODAY in the tenant's local
      // day: for 45 minutes after local midnight the closed shift legitimately belongs to
      // yesterday and vanishes from that group, which is exactly when CI runs this suite
      // (03:4x–04:1x UTC), and its 500ms toBeCloseTo also raced the ping round-trip. The 10s
      // window still separates the two hypotheses (last activity vs notice time) by 45 minutes.
      const closedShift = await db
        .selectFrom('canvass_shifts')
        .select('ended_at')
        .where('tenant_id', '=', s.tenantId)
        .executeTakeFirstOrThrow();
      expect(closedShift.ended_at).not.toBeNull();
      // Non-null proven by the assertion above.
      expect(Math.abs(new Date(closedShift.ended_at!).getTime() - lastActivity.getTime())).toBeLessThan(10_000);
    });

    it('never returns a coordinate on any surface under turf-level precision', async () => {
      await controller.updateCompanionSettings(auth, {
        campaign_id: s.campaignId,
        issues: [],
        script: null,
        location_precision: 'turf',
      });
      const { turfId, session } = await assignedTurfWithSession();
      await controller.postLocationPing(session, turfId, { lat: 41.85, lng: -87.69, accuracy_m: 12 });

      const live = await controller.getLive(auth);
      const [row] = live.canvassers;
      expect(row?.precision).toBe('turf');
      expect(row?.position).toBeNull();
      expect(row?.path).toBeNull();
      // Presence still reads: the turf, the person, and the last-heard-from time survive.
      expect(row?.turf_id).toBe(turfId);
      expect(row?.last_ping_at).not.toBeNull();

      const personLive = await controller.getPersonLive(auth, s.volunteerPersonId);
      expect(personLive.open?.position).toBeNull();
      expect(personLive.open?.path).toBeNull();

      const turfLive = await controller.getTurfLive(auth, turfId);
      expect(turfLive.now[0]?.position).toBeNull();
      expect(turfLive.now[0]?.path).toBeNull();

      expect(JSON.stringify(live)).not.toContain('87.69');
      expect(JSON.stringify(personLive)).not.toContain('87.69');
      expect(JSON.stringify(turfLive)).not.toContain('87.69');
    });

    // field2-2: results recorded without signal belonged to no shift once they arrived.
    describe('results recorded before they are sent', () => {
      const MINUTE = 60_000;
      const ago = (minutes: number): Date => new Date(Date.now() - minutes * MINUTE);

      /** Put the workspace in a zone where it is about noon, so "minutes ago" is never yesterday. */
      async function setZoneToNoon(): Promise<void> {
        const hour = new Date().getUTCHours();
        // POSIX signs are reversed: Etc/GMT+5 is five hours behind UTC.
        const zone = hour === 12 ? 'Etc/GMT' : hour > 12 ? `Etc/GMT+${hour - 12}` : `Etc/GMT-${12 - hour}`;
        await db
          .insertInto('settings')
          .values({
            tenant_id: s.tenantId,
            key: 'organization.timezone',
            value: JSON.stringify(zone),
            createdby_id: s.userId,
            updatedby_id: s.userId,
          })
          .execute();
      }

      const notHome = (household_id: string, recorded_at: Date) => ({
        op_id: `op-${rand()}`,
        recorded_at: recorded_at.toISOString(),
        type: 'door_outcome' as const,
        payload: { household_id, outcome: 'no_answer' as const },
      });

      async function atWork() {
        await setZoneToNoon();
        const { turfId, session } = await assignedTurfWithSession();
        const ids = await doorsOf(db, s.tenantId, turfId);
        const door = (i: number): string => {
          const id = ids[i];
          if (!id) throw new Error('expected a door');
          return id;
        };
        const ping = () => controller.postLocationPing(session, turfId, { lat: 41.85, lng: -87.69, accuracy_m: 12 });
        const send = async (...recorded: Date[]) => {
          const ops = recorded.map((at, i) => notHome(door(i), at));
          const { acks } = await controller.postCompanionResultsBySession(session, turfId, ops);
          expect(acks.map((a) => a.status)).toEqual(recorded.map(() => 'applied'));
        };
        const ageShift = (at: Date) =>
          db
            .updateTable('canvass_shifts')
            .set({ started_at: at, last_activity_at: at })
            .where('tenant_id', '=', s.tenantId)
            .execute();
        const read = async () => {
          const { now, earlier } = await controller.getTurfLive(auth, turfId);
          return { open: now.length, closed: earlier.length, doors: [...now, ...earlier].map((r) => r.doors), now };
        };
        return { ping, send, ageShift, read };
      }

      it('credits them to the shift that opens when they arrive', async () => {
        const { ping, send, ageShift, read } = await atWork();
        await ping();
        await ageShift(ago(60));
        await send(ago(40), ago(20));
        expect(await read()).toMatchObject({ open: 1, closed: 1, doors: [2, 0] });
      });

      it('credits them when a location ping arrived first and opened the shift', async () => {
        const { ping, send, ageShift, read } = await atWork();
        await ping();
        await ageShift(ago(60));
        await ping();
        await send(ago(40), ago(20));
        expect(await read()).toMatchObject({ open: 1, closed: 1, doors: [2, 0] });
      });

      it('credits the first result of a phone that sent no location', async () => {
        const { send, read } = await atWork();
        await send(new Date(Date.now() - 5000));
        expect(await read()).toMatchObject({ open: 1, closed: 0, doors: [1] });
      });

      it('starts no shift before the last one ended, and leaves its doors with it', async () => {
        const { ping, send, ageShift, read } = await atWork();
        await ping();
        await ageShift(ago(60));
        await db
          .updateTable('canvass_shifts')
          .set({ last_activity_at: ago(45) })
          .where('tenant_id', '=', s.tenantId)
          .execute();
        await send(ago(50), ago(20));
        const board = await read();
        expect(board.doors).toEqual([1, 1]);
        expect(Math.abs(Date.parse(board.now[0]?.started_at ?? '') - ago(20).getTime())).toBeLessThan(MINUTE);
      });

      it('does not start a shift yesterday for a result recorded then', async () => {
        const { send, read } = await atWork();
        await send(ago(26 * 60));
        const { now } = await read();
        expect(Math.abs(Date.parse(now[0]?.started_at ?? '') - Date.now())).toBeLessThan(MINUTE);
      });
    });

    it('serves the person block and the turf block from the same shift', async () => {
      const { turfId, session } = await assignedTurfWithSession();
      await controller.postLocationPing(session, turfId, { lat: 41.85, lng: -87.69, accuracy_m: 12 });
      const payload = await controller.getCompanionTurfBySession(session, turfId);
      const home = payload.households.find((h) => h.people.length > 0);
      if (!home) throw new Error('expected a door with residents');
      await controller.postCompanionResultsBySession(session, turfId, [
        {
          op_id: 'op-live-survey-1',
          recorded_at: null,
          type: 'survey',
          payload: {
            household_id: home.id,
            person_id: home.people[0]?.id ?? null,
            support: 'supporter',
            issues: [],
            wants_volunteer: false,
            wants_yard_sign: false,
            set_dnc: false,
            subscribe: false,
          },
        },
      ]);

      const personLive = await controller.getPersonLive(auth, s.volunteerPersonId);
      expect(personLive.open?.turf_id).toBe(turfId);
      expect(personLive.open?.position).not.toBeNull();
      expect(personLive.today.doors).toBe(1);
      expect(personLive.today.conversations).toBe(1);
      expect(personLive.today.support_ids).toBe(1);

      const turfLive = await controller.getTurfLive(auth, turfId);
      expect(turfLive.now.length).toBe(1);
      expect(turfLive.now[0]?.person_id).toBe(s.volunteerPersonId);
      expect(turfLive.earlier).toEqual([]);
    });

    it('purges yesterday’s pings at local midnight and keeps the shift aggregates', async () => {
      const { turfId, session } = await assignedTurfWithSession();
      await controller.postLocationPing(session, turfId, { lat: 41.85, lng: -87.69, accuracy_m: 12 });

      // Age the whole shift into yesterday: pings received before local midnight, the
      // shift opened before it and long quiet.
      const yesterday = new Date(Date.now() - 26 * 60 * 60 * 1000);
      await db
        .updateTable('canvass_location_pings')
        .set({ received_at: yesterday })
        .where('tenant_id', '=', s.tenantId)
        .execute();
      await db
        .updateTable('canvass_shifts')
        .set({ started_at: yesterday, last_activity_at: yesterday, last_ping_at: yesterday })
        .where('tenant_id', '=', s.tenantId)
        .execute();

      const deleted = await purgeCanvassPingsForTenant(db, s.tenantId);
      expect(deleted).toBe(1);

      const pings = await db
        .selectFrom('canvass_location_pings')
        .select('id')
        .where('tenant_id', '=', s.tenantId)
        .execute();
      expect(pings).toEqual([]);

      // The shift row survives with its totals; ended_at is its last activity (it went
      // quiet long before midnight), and no coordinate remains anywhere.
      const shift = await db
        .selectFrom('canvass_shifts')
        .selectAll()
        .where('tenant_id', '=', s.tenantId)
        .executeTakeFirstOrThrow();
      expect(shift.ended_at).not.toBeNull();
      expect(new Date(shift.ended_at ?? 0).getTime()).toBeCloseTo(yesterday.getTime(), -3);
      expect(shift.end_reason).toBe('timeout');
    });
  });

  describe('universe presets and the Everyone cut', () => {
    it('ensureUniverseList creates a dynamic people list carrying the preset rules', async () => {
      const res = await controller.ensureUniverseList(auth, { preset: 'supporters' });
      expect(res.reused).toBe(false);
      expect(res.name).toBe('All supporters');

      const row = await db
        .selectFrom('lists')
        .selectAll()
        .where('tenant_id', '=', s.tenantId)
        .where('id', '=', res.list_id)
        .executeTakeFirstOrThrow();
      expect(row.object).toBe('people');
      expect(row.is_dynamic).toBe(true);
      const definition = row.definition as { advancedFilterModel?: { rules?: { field?: string }[] } } | null;
      expect(definition?.advancedFilterModel?.rules?.map((r) => r.field)).toEqual(['support_level', 'support_level']);
    });

    it('asking for the same preset again reuses the existing list by name', async () => {
      const first = await controller.ensureUniverseList(auth, { preset: 'not_recent', days: 14 });
      const second = await controller.ensureUniverseList(auth, { preset: 'not_recent', days: 14 });
      expect(second.list_id).toBe(first.list_id);
      expect(second.reused).toBe(true);
      // A different window is a different list — the name carries the X.
      const other = await controller.ensureUniverseList(auth, { preset: 'not_recent', days: 60 });
      expect(other.list_id).not.toBe(first.list_id);
    });

    it('previewCut with no list is the Everyone universe: every located household, none unplaced', async () => {
      const preview = await controller.previewCut(auth, { list_id: null, doors_per_turf: 20 });
      // The seed holds 40 located + 3 unlocated households; Everyone only ever
      // resolves located doors, so nothing can come back unplaced for want of
      // coordinates.
      expect(preview.doors).toBe(40);
      expect(preview.unplaced).toBe(0);
    });

    it('a drive cut stores a complete driving sequence: every door numbered exactly once', async () => {
      // The sequence's quality (nearest-first chain, 2-opt refinement, determinism) is
      // the orderStops unit spec's job — here the claim is that the drive path wires it
      // in without losing or double-numbering a door.
      await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 20, mode: 'gotv', travel: 'drive' });
      const turfs = await controller.getTurfs(auth);
      expect(turfs.length).toBeGreaterThan(0);

      for (const t of turfs) {
        expect(t.travel).toBe('drive');
        const detail = await controller.getTurfDetail(auth, t.id);
        const orders = detail.doors.map((d) => d.walk_order).sort((a, b) => a - b);
        expect(orders).toEqual(detail.doors.map((_, i) => i + 1));
      }
    });

    it('cutTurfs with no list stores list_id NULL, and refreshFromList still works on those turfs', async () => {
      const res = await controller.cutTurfs(auth, { list_id: null, doors_per_turf: 20 });
      expect(res.created).toBeGreaterThanOrEqual(2);

      const turfs = await controller.getTurfs(auth);
      for (const t of turfs) {
        expect(t.list_id).toBeNull();
        expect(t.list_name).toBeNull();
        // The turf page tells such a turf from one built by hand by this number, as the list page does.
        expect((await controller.getTurfDetail(auth, t.id)).target_doors).toBe(20);
      }
      const total = turfs.reduce((n, t) => n + t.door_count, 0);
      expect(total).toBe(40);

      // Refresh re-resolves the Everyone universe instead of refusing for want of a list.
      const first = turfs[0];
      if (!first) throw new Error('expected a turf');
      const refresh = await controller.refreshFromList(auth, first.id);
      expect(refresh).toEqual({ added: 0, removed: 0, boundary_map_missing: false, left_out: 0 });
    });
  });

  describe('delivery turfs (the pointer column)', () => {
    const deliveries = new DeliveriesController();

    /** One approved request per given household, in the seed campaign. */
    async function seedApproved(householdIds: string[], purpose: 'yard_sign' | 'flyer' = 'yard_sign'): Promise<void> {
      for (const hid of householdIds) {
        await db
          .insertInto('delivery_requests')
          .values({
            tenant_id: s.tenantId,
            campaign_id: s.campaignId,
            household_id: hid,
            status: 'approved',
            source: 'manual',
            purpose,
            createdby_id: s.userId,
            updatedby_id: s.userId,
          })
          .execute();
      }
    }

    async function requestRows(): Promise<{ household_id: string; status: string; turf_id: string | null }[]> {
      const rows = await db
        .selectFrom('delivery_requests')
        .select(['household_id', 'status', 'turf_id'])
        .where('tenant_id', '=', s.tenantId)
        .execute();
      return rows.map((r) => ({
        household_id: String(r.household_id),
        status: String(r.status),
        turf_id: r.turf_id == null ? null : String(r.turf_id),
      }));
    }

    it('cuts from the approved pool, claims every request, and empties the pool', async () => {
      const pool = s.householdIds.slice(0, 6);
      await seedApproved(pool);
      // A declined request is not in the pool and must stay unclaimed.
      const declinedHousehold = s.householdIds[6];
      if (!declinedHousehold) throw new Error('expected a seventh household');
      await db
        .insertInto('delivery_requests')
        .values({
          tenant_id: s.tenantId,
          campaign_id: s.campaignId,
          household_id: declinedHousehold,
          status: 'declined',
          source: 'manual',
          purpose: 'yard_sign',
          createdby_id: s.userId,
          updatedby_id: s.userId,
        })
        .execute();

      const res = await controller.cutTurfs(auth, { doors_per_turf: 20, mode: 'delivery', travel: 'drive' });
      expect(res.created).toBeGreaterThan(0);

      const rows = await requestRows();
      for (const hid of pool) {
        expect(rows.find((r) => r.household_id === hid)?.turf_id).not.toBeNull();
      }
      expect(rows.find((r) => r.household_id === declinedHousehold)?.turf_id).toBeNull();

      // The turfs carry mode, purpose, and no list; their doors are exactly the pool.
      const turfs = await controller.getTurfs(auth);
      expect(turfs.every((t) => t.mode === 'delivery' && t.list_id === null)).toBe(true);
      expect(turfs.reduce((n, t) => n + t.door_count, 0)).toBe(pool.length);

      // Everything claimed: nothing is ready to plan, and a second cut finds nothing.
      expect(await deliveries.getReadyCount(s.tenantId)).toBe(0);
      await expect(controller.cutTurfs(auth, { doors_per_turf: 20, mode: 'delivery' })).rejects.toThrow(
        /No approved requests/,
      );
    });

    it('sends a house out again for a new request, but not while its first one is still out', async () => {
      const house = s.householdIds[0];
      if (!house) throw new Error('expected seeded households');
      const cutDeliveries = () => controller.cutTurfs(auth, { doors_per_turf: 20, mode: 'delivery' });
      await seedApproved([house], 'yard_sign');
      await cutDeliveries();

      // A flyer for the same house while its sign is still on the way.
      await seedApproved([house], 'flyer');
      await expect(cutDeliveries()).rejects.toThrow('with a waiting request is already in a turf');

      // The sign is handed over; the door stays on that turf as a record.
      await db
        .updateTable('delivery_requests')
        .set({ status: 'delivered' })
        .where('tenant_id', '=', s.tenantId)
        .where('turf_id', 'is not', null)
        .execute();
      expect(await cutDeliveries()).toEqual({ created: 1, unplaced: 0, already_in_turf: 0 });
    });

    it('puts each request on one outing when two people cut at the same time', async () => {
      await seedApproved(s.householdIds.slice(0, 6));
      const results = await Promise.allSettled(
        Array.from({ length: 3 }, () => controller.cutTurfs(auth, { doors_per_turf: 20, mode: 'delivery' })),
      );
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const turfs = await controller.getTurfs(auth);
      expect(turfs.reduce((n, t) => n + t.door_count, 0)).toBe(6);
      expect(turfs.every((t) => t.door_count > 0)).toBe(true);
    });

    it('a purpose-filtered cut leaves the other kind in the pool', async () => {
      const signHousehold = s.householdIds[0];
      const flyerHousehold = s.householdIds[1];
      if (!signHousehold || !flyerHousehold) throw new Error('expected seeded households');
      await seedApproved([signHousehold], 'yard_sign');
      await seedApproved([flyerHousehold], 'flyer');

      await controller.cutTurfs(auth, { doors_per_turf: 20, mode: 'delivery', delivery_purpose: 'yard_sign' });

      const rows = await requestRows();
      expect(rows.find((r) => r.household_id === signHousehold)?.turf_id).not.toBeNull();
      expect(rows.find((r) => r.household_id === flyerHousehold)?.turf_id).toBeNull();
    });

    it('declining a carried request clears the pointer and takes the door off the turf', async () => {
      const pool = s.householdIds.slice(0, 4);
      await seedApproved(pool);
      await controller.cutTurfs(auth, { doors_per_turf: 20, mode: 'delivery' });
      const [turf] = await controller.getTurfs(auth);
      if (!turf) throw new Error('expected a turf');

      const target = (await requestRows()).find((r) => r.turf_id === turf.id);
      if (!target) throw new Error('expected a carried request');
      const targetId = String(
        (
          await db
            .selectFrom('delivery_requests')
            .select('id')
            .where('tenant_id', '=', s.tenantId)
            .where('household_id', '=', target.household_id)
            .executeTakeFirstOrThrow()
        ).id,
      );

      await deliveries.setRequestStatus(auth, { ids: [targetId], status: 'declined' });

      const after = (await requestRows()).find((r) => r.household_id === target.household_id);
      expect(after?.status).toBe('declined');
      expect(after?.turf_id).toBeNull();
      const detail = await controller.getTurfDetail(auth, turf.id);
      expect(detail.doors.some((d) => d.household_id === target.household_id)).toBe(false);
    });

    it('refresh from the pool: a newly approved request joins (claimed), an orphaned door comes off', async () => {
      const pool = s.householdIds.slice(0, 3);
      await seedApproved(pool);
      await controller.cutTurfs(auth, { doors_per_turf: 20, mode: 'delivery', travel: 'drive' });
      const turfs = await controller.getTurfs(auth);
      expect(turfs.length).toBeGreaterThan(0);

      // Approved after the cut — the reason refresh exists.
      const newcomer = s.householdIds[3];
      if (!newcomer) throw new Error('expected a fourth household');
      await seedApproved([newcomer]);

      // A carried request whose pointer was cleared without the door coming off — the
      // orphan state refresh's prune half exists for. (No normal write path leaves this;
      // simulated directly.)
      const orphan = (await requestRows()).find((r) => r.turf_id != null);
      if (!orphan) throw new Error('expected a carried request');
      await db
        .updateTable('delivery_requests')
        .set({ turf_id: null })
        .where('tenant_id', '=', s.tenantId)
        .where('household_id', '=', orphan.household_id)
        .execute();

      let added = 0;
      let removed = 0;
      for (const t of turfs) {
        const res = await controller.refreshFromList(auth, t.id);
        added += res.added;
        removed += res.removed;
        expect(res.boundary_map_missing).toBe(false);
      }
      expect(added).toBe(1);
      expect(removed).toBe(1);

      const rows = await requestRows();
      // The newcomer's request is claimed by the outing that took its door.
      expect(rows.find((r) => r.household_id === newcomer)?.turf_id).not.toBeNull();
      // The orphan is back in the pool: unclaimed, and its door on no turf.
      expect(rows.find((r) => r.household_id === orphan.household_id)?.turf_id).toBeNull();
      const doorSets = await Promise.all(
        turfs.map(async (t) => (await controller.getTurfDetail(auth, t.id)).doors.map((d) => d.household_id)),
      );
      const allDoors = doorSets.flat();
      expect(allDoors).toContain(newcomer);
      expect(allDoors).not.toContain(orphan.household_id);
    });

    it('refresh from the pool takes a house that is also a door in a canvassing turf', async () => {
      const [first, newcomer] = s.householdIds as [string, string];
      // One area for both houses, so the outing's own area never keeps the second one out.
      await db.deleteFrom('household_districts').where('tenant_id', '=', s.tenantId).execute();
      await db.deleteFrom('boundary_sets').where('tenant_id', '=', s.tenantId).execute();
      await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 40 });
      await seedApproved([first]);
      await controller.cutTurfs(auth, { doors_per_turf: 20, mode: 'delivery' });
      const outing = (await controller.getTurfs(auth)).find((t) => t.mode === 'delivery');
      if (!outing) throw new Error('expected a delivery outing');
      await seedApproved([newcomer]);

      expect(await controller.refreshFromList(auth, outing.id)).toMatchObject({ added: 1, left_out: 0 });
      expect((await doorsOf(db, s.tenantId, outing.id)).sort()).toEqual([first, newcomer].sort());
    });

    it("the delivery door taps: deliver writes the knock and flips the carried request; couldn't-deliver and undo follow", async () => {
      const pool = s.householdIds.slice(0, 2);
      await seedApproved(pool);
      await controller.cutTurfs(auth, { doors_per_turf: 20, mode: 'delivery' });
      const turfs = await controller.getTurfs(auth);
      const turf = turfs.find((t) => t.door_count > 0);
      if (!turf) throw new Error('expected a delivery turf with doors');

      const { token } = await controller.assignTurf(auth, {
        turf_id: turf.id,
        team_id: null,
        volunteer_person_id: s.volunteerPersonId,
      });
      const session = await mintApprovedSession(db, s.tenantId, s.volunteerPersonId, s.userId);
      const companion = await controller.getCompanionTurf(token, session);

      // The payload says what the outing carries at each door.
      expect(companion.mode).toBe('delivery');
      for (const h of companion.households) expect(h.delivery_status).toBe('pending');
      const door = companion.households[0];
      if (!door) throw new Error('expected a door');

      // Deliver: the carried request flips and ONE knock row records the visit.
      const deliver = await controller.postCompanionResults(token, session, [
        { op_id: 'dlv-1', recorded_at: null, type: 'yard_sign', payload: { household_id: door.id, delivered: true } },
      ]);
      expect(deliver.acks[0]?.status).toBe('applied');
      const requestNow = await db
        .selectFrom('delivery_requests')
        .select(['status', 'turf_id'])
        .where('tenant_id', '=', s.tenantId)
        .where('household_id', '=', door.id)
        .executeTakeFirstOrThrow();
      expect(String(requestNow.status)).toBe('delivered');
      expect(requestNow.turf_id).not.toBeNull(); // provenance kept
      const knocks = await db
        .selectFrom('turf_knocks')
        .select(['outcome'])
        .where('tenant_id', '=', s.tenantId)
        .where('household_id', '=', door.id)
        .execute();
      expect(knocks.map((k) => String(k.outcome))).toEqual(['delivered']);

      // A retried op is a duplicate, not a second knock.
      const retry = await controller.postCompanionResults(token, session, [
        { op_id: 'dlv-1', recorded_at: null, type: 'yard_sign', payload: { household_id: door.id, delivered: true } },
      ]);
      expect(retry.acks[0]?.status).toBe('duplicate');

      // Undo: the request is owed again and the append-only cleared marker lands.
      const undo = await controller.postCompanionResults(token, session, [
        { op_id: 'dlv-2', recorded_at: null, type: 'yard_sign', payload: { household_id: door.id, delivered: false } },
      ]);
      expect(undo.acks[0]?.status).toBe('applied');
      const afterUndo = await db
        .selectFrom('delivery_requests')
        .select(['status'])
        .where('tenant_id', '=', s.tenantId)
        .where('household_id', '=', door.id)
        .executeTakeFirstOrThrow();
      expect(String(afterUndo.status)).toBe('approved');
      expect((await controller.getTurfs(auth)).find((t) => t.id === turf.id)?.attempted).toBe(0);
      const undoneDetail = await controller.getTurfDetail(auth, turf.id);
      expect(undoneDetail.attempted).toBe(0);
      expect(undoneDetail.doors.find((d) => d.household_id === door.id)?.status).toBe('not_yet');
      // regress-2
      expect(undoneDetail.canvassers.map((c) => c.doors)).toEqual([0]);

      // Couldn't deliver: the reason lands on the request and the attempt is a knock.
      const skip = await controller.postCompanionResults(token, session, [
        {
          op_id: 'dlv-3',
          recorded_at: null,
          type: 'delivery_result',
          payload: { household_id: door.id, reason: 'Gate locked' },
        },
      ]);
      expect(skip.acks[0]?.status).toBe('applied');
      const afterSkip = await db
        .selectFrom('delivery_requests')
        .select(['status', 'skip_reason'])
        .where('tenant_id', '=', s.tenantId)
        .where('household_id', '=', door.id)
        .executeTakeFirstOrThrow();
      expect(String(afterSkip.status)).toBe('approved');
      expect(afterSkip.skip_reason).toBe('Gate locked');
      const outcomes = (
        await db
          .selectFrom('turf_knocks')
          .select(['outcome'])
          .where('tenant_id', '=', s.tenantId)
          .where('household_id', '=', door.id)
          .orderBy('id')
          .execute()
      ).map((k) => String(k.outcome));
      expect(outcomes).toEqual(['delivered', 'cleared', 'undeliverable']);

      // The refreshed payload derives the door's state from the requests.
      const refreshed = await controller.getCompanionTurf(token, session);
      expect(refreshed.households.find((h) => h.id === door.id)?.delivery_status).toBe('undeliverable');
    });

    it('a deliver tap on a door the office pulled back is rejected, not silently absorbed', async () => {
      const pool = s.householdIds.slice(0, 1);
      await seedApproved(pool);
      await controller.cutTurfs(auth, { doors_per_turf: 20, mode: 'delivery' });
      const turfs = await controller.getTurfs(auth);
      const turf = turfs.find((t) => t.door_count > 0);
      if (!turf) throw new Error('expected a delivery turf with doors');
      const { token } = await controller.assignTurf(auth, {
        turf_id: turf.id,
        team_id: null,
        volunteer_person_id: s.volunteerPersonId,
      });
      const session = await mintApprovedSession(db, s.tenantId, s.volunteerPersonId, s.userId);
      const companion = await controller.getCompanionTurf(token, session);
      const door = companion.households[0];
      if (!door) throw new Error('expected a door');

      // The office declines the request while the volunteer is out. The pointer clears
      // and the door leaves the turf; a deliver op queued before that must be rejected.
      const requestId = String(
        (
          await db
            .selectFrom('delivery_requests')
            .select('id')
            .where('tenant_id', '=', s.tenantId)
            .where('household_id', '=', door.id)
            .executeTakeFirstOrThrow()
        ).id,
      );
      const deliveries = new DeliveriesController();
      await deliveries.setRequestStatus(auth, { ids: [requestId], status: 'declined' });

      const res = await controller.postCompanionResults(token, session, [
        {
          op_id: 'dlv-gone',
          recorded_at: null,
          type: 'yard_sign',
          payload: { household_id: door.id, delivered: true },
        },
      ]);
      expect(res.acks[0]?.status).toBe('rejected');
    });

    it('retiring a delivery turf hands its undelivered requests back to the pool; delivered keep provenance', async () => {
      const pool = s.householdIds.slice(0, 3);
      await seedApproved(pool);
      await controller.cutTurfs(auth, { doors_per_turf: 20, mode: 'delivery' });
      // The seed's doors span two boundary areas, so the cut can make several turfs.
      const turfs = await controller.getTurfs(auth);
      expect(turfs.length).toBeGreaterThan(0);

      // One of the three gets delivered while out.
      const deliveredHousehold = pool[0];
      if (!deliveredHousehold) throw new Error('expected a household');
      await db
        .updateTable('delivery_requests')
        .set({ status: 'delivered' })
        .where('tenant_id', '=', s.tenantId)
        .where('household_id', '=', deliveredHousehold)
        .execute();

      for (const turf of turfs) await controller.retireTurf(auth, turf.id);

      const rows = await requestRows();
      const delivered = rows.find((r) => r.household_id === deliveredHousehold);
      expect(delivered?.status).toBe('delivered');
      expect(delivered?.turf_id).not.toBeNull(); // provenance kept
      for (const hid of pool.slice(1)) {
        const r = rows.find((row) => row.household_id === hid);
        expect(r?.status).toBe('approved');
        expect(r?.turf_id).toBeNull(); // back in the pool
      }
      expect(await deliveries.getReadyCount(s.tenantId)).toBe(pool.length - 1);
    });

    /** Cut the pool, put the volunteer on the outing that holds this house, and read the phone's view of it. */
    async function outingWith(householdId: string) {
      await controller.cutTurfs(auth, { doors_per_turf: 20, mode: 'delivery', delivery_purpose: 'both' });
      const inUse = (await controller.getTurfs(auth)).filter((t) => t.mode === 'delivery' && t.status !== 'retired');
      const doors = await Promise.all(inUse.map((t) => doorsOf(db, s.tenantId, t.id)));
      const turf = inUse[doors.findIndex((ids) => ids.includes(householdId))];
      if (!turf) throw new Error('expected an outing with this house');
      await controller.assignTurf(auth, {
        turf_id: turf.id,
        team_id: null,
        volunteer_person_id: s.volunteerPersonId,
      });
      const session = await mintApprovedSession(db, s.tenantId, s.volunteerPersonId, s.userId);
      /** What the phone shows for this house; undefined when the house is not on the outing. */
      const onPhone = async () =>
        (await controller.getCompanionTurfBySession(session, turf.id)).households.find((h) => h.id === householdId)
          ?.delivery_status;
      return { turf, session, onPhone };
    }

    async function requestsAt(householdId: string) {
      const rows = await db
        .selectFrom('delivery_requests')
        .select(['id', 'purpose', 'status', 'turf_id', 'skip_reason'])
        .where('tenant_id', '=', s.tenantId)
        .where('household_id', '=', householdId)
        .execute();
      const of = (purpose: string) => {
        const row = rows.find((r) => r.purpose === purpose);
        if (!row) throw new Error(`expected a ${purpose} request`);
        return { ...row, id: String(row.id), turf_id: row.turf_id == null ? null : String(row.turf_id) };
      };
      return { sign: () => of('yard_sign'), flyer: () => of('flyer') };
    }

    // field-2
    it('starts a house that was skipped on one outing afresh on the next', async () => {
      const house = s.householdIds[0]!;
      await seedApproved([house]);
      const first = await outingWith(house);
      await controller.postCompanionResultsBySession(first.session, first.turf.id, [
        {
          op_id: `op-${rand()}`,
          recorded_at: null,
          type: 'delivery_result',
          payload: { household_id: house, reason: 'Gate locked' },
        },
      ]);
      expect(await first.onPhone()).toBe('undeliverable');

      // The reason stays readable while the request waits for its next outing.
      await controller.retireTurf(auth, first.turf.id);
      expect((await requestsAt(house)).sign()).toMatchObject({ skip_reason: 'Gate locked', turf_id: null });

      const second = await outingWith(house);
      expect(await second.onPhone()).toBe('pending');
      expect((await requestsAt(house)).sign()).toMatchObject({ skip_reason: null, turf_id: second.turf.id });
    });

    // field-3
    describe('a house with a sign and a flyer on one outing', () => {
      async function bothAtOneHouse() {
        const house = s.householdIds[0]!;
        await seedApproved([house], 'yard_sign');
        await seedApproved([house], 'flyer');
        const outing = await outingWith(house);
        const at = await requestsAt(house);
        const set = (ids: string[], status: 'approved' | 'declined' | 'delivered') =>
          deliveries.setRequestStatus(auth, { ids, status });
        return { ...outing, house, signId: at.sign().id, flyerId: at.flyer().id, set };
      }

      // regress-1
      it('takes the flyer again on a refresh after it was declined and approved again', async () => {
        const { house, turf, session, flyerId, set } = await bothAtOneHouse();
        await set([flyerId], 'declined');
        await set([flyerId], 'approved');
        expect((await requestsAt(house)).flyer().turf_id).toBeNull();

        expect(await controller.refreshFromList(auth, turf.id)).toMatchObject({ added: 0, requests_joined: 1 });
        expect((await requestsAt(house)).flyer().turf_id).toBe(turf.id);
        expect((await doorsOf(db, s.tenantId, turf.id)).filter((id) => id === house)).toHaveLength(1);

        await controller.postCompanionResultsBySession(session, turf.id, [
          {
            op_id: `op-${rand()}`,
            recorded_at: null,
            type: 'yard_sign',
            payload: { household_id: house, delivered: true },
          },
        ]);
        const after = await requestsAt(house);
        expect([after.sign().status, after.flyer().status]).toEqual(['delivered', 'delivered']);
      });

      it('takes a flyer approved after the outing was cut for its sign', async () => {
        const house = s.householdIds[0]!;
        await seedApproved([house], 'yard_sign');
        const { turf } = await outingWith(house);
        await seedApproved([house], 'flyer');
        expect(await controller.refreshFromList(auth, turf.id)).toMatchObject({ added: 0, requests_joined: 1 });
        expect((await requestsAt(house)).flyer().turf_id).toBe(turf.id);
      });

      it('leaves the flyer for a new cut once the sign was delivered', async () => {
        const { house, turf, signId, flyerId, set } = await bothAtOneHouse();
        await set([signId], 'delivered');
        await set([flyerId], 'declined');
        await set([flyerId], 'approved');
        expect(await controller.refreshFromList(auth, turf.id)).toMatchObject({ added: 0, requests_joined: 0 });
        expect((await requestsAt(house)).flyer().turf_id).toBeNull();

        await controller.cutTurfs(auth, { doors_per_turf: 20, mode: 'delivery', delivery_purpose: 'both' });
        const next = (await requestsAt(house)).flyer().turf_id;
        expect(next).not.toBeNull();
        expect(next).not.toBe(turf.id);
      });

      it('stays on the outing until neither is left', async () => {
        const { onPhone, signId, flyerId, set } = await bothAtOneHouse();
        await set([flyerId], 'declined');
        expect(await onPhone()).toBe('pending');
        await set([signId], 'declined');
        expect(await onPhone()).toBeUndefined();
      });

      it('leaves the outing when both are declined together', async () => {
        const { onPhone, signId, flyerId, set } = await bothAtOneHouse();
        await set([signId, flyerId], 'declined');
        expect(await onPhone()).toBeUndefined();
      });

      it('stays as a served door when the sign was delivered and the flyer is declined', async () => {
        const { onPhone, signId, flyerId, set } = await bothAtOneHouse();
        await set([signId], 'delivered');
        await set([flyerId], 'declined');
        expect(await onPhone()).toBe('delivered');
      });
    });

    // field-4
    describe('a delivered sign that is owed again', () => {
      it('goes back to the pool when its outing is retired', async () => {
        const house = s.householdIds[0]!;
        await seedApproved([house]);
        const first = await outingWith(house);
        const { id } = (await requestsAt(house)).sign();
        await deliveries.setRequestStatus(auth, { ids: [id], status: 'delivered' });
        await controller.retireTurf(auth, first.turf.id);

        await deliveries.setRequestStatus(auth, { ids: [id], status: 'approved' });
        expect((await requestsAt(house)).sign()).toMatchObject({ status: 'approved', turf_id: null });
        expect(await deliveries.getReadyCount(s.tenantId)).toBe(1);
        expect(await (await outingWith(house)).onPhone()).toBe('pending');
      });

      it('stays with its outing while that outing is in use', async () => {
        const house = s.householdIds[0]!;
        await seedApproved([house]);
        const { turf, onPhone } = await outingWith(house);
        const { id } = (await requestsAt(house)).sign();
        await deliveries.setRequestStatus(auth, { ids: [id], status: 'delivered' });
        await deliveries.setRequestStatus(auth, { ids: [id], status: 'approved' });
        expect((await requestsAt(house)).sign()).toMatchObject({ status: 'approved', turf_id: turf.id });
        expect(await onPhone()).toBe('pending');
      });

      it('goes back to the pool when a canvasser undoes the delivery after the outing retired', async () => {
        const house = s.householdIds[0]!;
        await seedApproved([house]);
        const { turf, session: outingSession } = await outingWith(house);
        await controller.postCompanionResultsBySession(outingSession, turf.id, [
          {
            op_id: `op-${rand()}`,
            recorded_at: null,
            type: 'yard_sign',
            payload: { household_id: house, delivered: true },
          },
        ]);
        await controller.retireTurf(auth, turf.id);

        await controller.cutTurfs(auth, { list_id: s.listId, doors_per_turf: 40 });
        const walks = (await controller.getTurfs(auth)).filter((t) => t.mode === 'canvass');
        const doors = await Promise.all(walks.map((t) => doorsOf(db, s.tenantId, t.id)));
        const walk = walks[doors.findIndex((ids) => ids.includes(house))];
        if (!walk) throw new Error('expected a canvassing turf with this house');
        await controller.assignTurf(auth, {
          turf_id: walk.id,
          team_id: null,
          volunteer_person_id: s.volunteerPersonId,
        });
        const session = await mintApprovedSession(db, s.tenantId, s.volunteerPersonId, s.userId);
        const { acks } = await controller.postCompanionResultsBySession(session, walk.id, [
          {
            op_id: `op-${rand()}`,
            recorded_at: null,
            type: 'yard_sign',
            payload: { household_id: house, delivered: false },
          },
        ]);
        expect(acks.map((a) => a.status)).toEqual(['applied']);
        expect((await requestsAt(house)).sign()).toMatchObject({ status: 'approved', turf_id: null });
      });
    });

    // field-8
    it('refuses to refresh a retired outing, so approved requests stay in the pool', async () => {
      const house = s.householdIds[0]!;
      const nearby = s.householdIds[2]!;
      await seedApproved([house]);
      const { turf } = await outingWith(house);
      await controller.retireTurf(auth, turf.id);
      await seedApproved([nearby]);
      expect(await deliveries.getReadyCount(s.tenantId)).toBe(2);

      await expect(controller.refreshFromList(auth, turf.id)).rejects.toThrow('retired turf');
      expect((await requestRows()).map((r) => r.turf_id)).toEqual([null, null]);
      expect(await deliveries.getReadyCount(s.tenantId)).toBe(2);
    });

    it('leaves no request on a retired outing when a refresh and a retire run at the same time', async () => {
      const house = s.householdIds[0]!;
      await seedApproved([house]);
      const { turf } = await outingWith(house);
      await seedApproved([s.householdIds[2]!, s.householdIds[4]!]);
      await Promise.allSettled([controller.refreshFromList(auth, turf.id), controller.retireTurf(auth, turf.id)]);
      expect((await requestRows()).map((r) => r.turf_id)).toEqual([null, null, null]);
    });
  });
});
