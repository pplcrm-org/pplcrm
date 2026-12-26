import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { IAuthKeyPayload } from '@common';

import { BaseRepository } from '../../lib/base.repo';
import { generateToken, hashToken } from '../../lib/token-hash';
import { TurfHouseholdsRepo } from '../canvassing/repositories/turf-households.repo';
import { DeliveriesController } from './controller';
import { WorkflowsController } from '../workflows/controller';

type Db = typeof BaseRepository.dbInstance;

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

interface Seed {
  tenantId: string;
  adminId: string;
  organizerId: string;
  campaignId: string;
  volunteerPersonId: string;
  routeId: string;
  routeToken: string;
  stopIds: string[]; // in seq order 1..3
}

/** Seed a tenant with a three-stop route whose share link belongs to a volunteer person. */
async function seed(db: Db): Promise<Seed> {
  const tenantId = rand();
  const adminId = rand();
  const organizerId = rand();
  const campaignId = rand();
  const volunteerPersonId = rand();
  const routeToken = generateToken();

  await db.insertInto('tenants').values({ id: tenantId, name: 'Deliveries Test' }).execute();
  for (const [id, role, first] of [
    [adminId, 'admin', 'Avery'],
    [organizerId, 'user', 'Sam'],
  ] as const) {
    await db
      .insertInto('authusers')
      .values({
        id,
        tenant_id: tenantId,
        email: `t-${id}@example.com`,
        password: 'x',
        first_name: first,
        last_name: 'Staff',
        role,
        verified: true,
        createdby_id: id,
        updatedby_id: id,
      })
      .execute();
  }
  await db
    .insertInto('campaigns')
    .values({
      id: campaignId,
      tenant_id: tenantId,
      admin_id: adminId,
      name: 'C',
      createdby_id: adminId,
      updatedby_id: adminId,
    })
    .execute();

  // The volunteer driving the route.
  const volunteerHouseholdId = rand();
  await db
    .insertInto('households')
    .values({
      id: volunteerHouseholdId,
      tenant_id: tenantId,
      campaign_id: campaignId,
      createdby_id: organizerId,
      updatedby_id: organizerId,
    })
    .execute();
  await db
    .insertInto('persons')
    .values({
      id: volunteerPersonId,
      tenant_id: tenantId,
      household_id: volunteerHouseholdId,
      first_name: 'Jordan',
      last_name: 'Rivera',
      email: 'jordan@example.com',
      mobile: '(613) 555-0142',
      createdby_id: organizerId,
      updatedby_id: organizerId,
    })
    .execute();

  // delivery_* ids are GENERATED ALWAYS — let Postgres assign them.
  const routeRow = await db
    .insertInto('delivery_routes')
    .values({
      tenant_id: tenantId,
      campaign_id: campaignId,
      name: 'Maple St area — test',
      status: 'assigned',
      volunteer_person_id: volunteerPersonId,
      start_address: '1 Test Way',
      start_lat: 45.0,
      start_lng: -75.0,
      est_minutes: 30,
      est_km: 5,
      share_token_hash: hashToken(routeToken),
      share_token_expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000),
      params: JSON.stringify({}),
      createdby_id: organizerId,
      updatedby_id: organizerId,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const routeId = String(routeRow.id);

  const stopIds: string[] = [];
  for (let i = 1; i <= 3; i++) {
    const householdId = rand();
    await db
      .insertInto('households')
      .values({
        id: householdId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        street_num: String(i),
        street1: 'Maple St',
        lat: 45.0 + i / 1000,
        lng: -75.0 - i / 1000,
        createdby_id: organizerId,
        updatedby_id: organizerId,
      })
      .execute();
    const requestRow = await db
      .insertInto('delivery_requests')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        household_id: householdId,
        person_id: null,
        source: 'manual',
        status: 'approved',
        createdby_id: organizerId,
        updatedby_id: organizerId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const stopRow = await db
      .insertInto('delivery_route_stops')
      .values({
        tenant_id: tenantId,
        route_id: routeId,
        request_id: String(requestRow.id),
        seq: i,
        leg_minutes: 2,
        status: 'pending',
        createdby_id: organizerId,
        updatedby_id: organizerId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    stopIds.push(String(stopRow.id));
  }

  return { tenantId, adminId, organizerId, campaignId, volunteerPersonId, routeId, routeToken, stopIds };
}

async function cleanup(db: Db, tenantId: string): Promise<void> {
  await db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('settings').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('companion_ops').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('companion_sessions').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('companion_volunteers').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('user_activity').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('delivery_route_stops').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('delivery_requests').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('delivery_routes').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('turf_households').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('turfs').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('persons').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('households').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
  await db.updateTable('tenants').set({ admin_id: null, createdby_id: null }).where('id', '=', tenantId).execute();
  await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
}

describe('DeliveriesController — one open request per household', () => {
  const controller = new DeliveriesController();
  const db = BaseRepository.dbInstance;
  let s: Seed;
  let staffAuth: IAuthKeyPayload;

  const freshHousehold = async (): Promise<string> => {
    const householdId = rand();
    await db
      .insertInto('households')
      .values({
        id: householdId,
        tenant_id: s.tenantId,
        campaign_id: s.campaignId,
        createdby_id: s.organizerId,
        updatedby_id: s.organizerId,
      })
      .execute();
    return householdId;
  };

  beforeEach(async () => {
    s = await seed(db);
    staffAuth = { tenant_id: s.tenantId, user_id: s.organizerId, name: 'Sam Staff', session_id: 'sess', role: 'user' };
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await cleanup(db, s.tenantId);
  });

  it('the pre-check refuses a second open request for the same household (fast path)', async () => {
    const householdId = await freshHousehold();
    const first = await controller.addRequest(staffAuth, { household_id: householdId, campaign_id: s.campaignId });
    expect(first.id).toBeTruthy();

    // The SELECT-then-INSERT pre-check sees the existing open request and refuses — a 409, not a
    // duplicate stop on a route.
    await expect(
      controller.addRequest(staffAuth, { household_id: householdId, campaign_id: s.campaignId }),
    ).rejects.toThrow(/already has an open yard-sign request/i);

    const open = await db
      .selectFrom('delivery_requests')
      .select(['id'])
      .where('tenant_id', '=', s.tenantId)
      .where('household_id', '=', householdId)
      .where('status', 'in', ['new', 'approved'])
      .execute();
    expect(open).toHaveLength(1);
  });

  it('converts a concurrent-insert 23505 (past the pre-check) into a graceful conflict, never a 500', async () => {
    // Simulate the race the new partial unique index closes: both callers clear the pre-check, then
    // one insert loses on uq_delivery_requests_open_per_household_purpose. The controller must translate that
    // Postgres unique-violation into the same "already open" 409 the pre-check throws.
    const householdId = await freshHousehold();
    const violation = Object.assign(new Error('duplicate key value violates unique constraint'), {
      code: '23505',
      constraint: 'uq_delivery_requests_open_per_household_purpose',
    });
    const addSpy = vi.spyOn((controller as any).requestsRepo, 'add').mockRejectedValue(violation);

    await expect(
      controller.addRequest(staffAuth, { household_id: householdId, campaign_id: s.campaignId }),
    ).rejects.toThrow(/already has an open yard-sign request/i);
    expect(addSpy).toHaveBeenCalledTimes(1);
  });

  it('re-throws an unrelated database error rather than masking it as a conflict', async () => {
    const householdId = await freshHousehold();
    const other = Object.assign(new Error('deadlock detected'), { code: '40P01' });
    vi.spyOn((controller as any).requestsRepo, 'add').mockRejectedValue(other);

    await expect(
      controller.addRequest(staffAuth, { household_id: householdId, campaign_id: s.campaignId }),
    ).rejects.toThrow(/deadlock detected/i);
  });

  /** A second, active election campaign in the seeded tenant. */
  const secondCampaign = async (name: string): Promise<string> => {
    const id = rand();
    await db
      .insertInto('campaigns')
      .values({
        id,
        tenant_id: s.tenantId,
        admin_id: s.adminId,
        name,
        kind: 'election',
        status: 'active',
        createdby_id: s.adminId,
        updatedby_id: s.adminId,
      })
      .execute();
    return id;
  };

  it('the conflict names the campaign that holds the open request', async () => {
    const householdId = await freshHousehold();
    const otherCampaignId = await secondCampaign('Fall Election');
    await controller.addRequest(staffAuth, { household_id: householdId, campaign_id: otherCampaignId });

    // The guard is per-household across campaigns; from campaign C the blocking record is
    // invisible (campaign-scoped reads), so the message must say which campaign holds it.
    await expect(
      controller.addRequest(staffAuth, { household_id: householdId, campaign_id: s.campaignId }),
    ).rejects.toThrow(/open yard-sign request in Fall Election\./);
  });

  it('getSignStatus surfaces an open request held by another campaign', async () => {
    const householdId = await freshHousehold();
    const otherCampaignId = await secondCampaign('Fall Election');
    await controller.addRequest(staffAuth, { household_id: householdId, campaign_id: otherCampaignId });

    // Viewed from campaign C: no local request, but the other campaign's hold is disclosed.
    const fromC = await controller.getSignStatus(staffAuth, {
      household_id: householdId,
      campaign_id: s.campaignId,
    });
    expect(fromC.request).toBeNull();
    expect(fromC.open_in_other_campaign).toMatchObject({
      campaign_id: otherCampaignId,
      campaign_name: 'Fall Election',
      status: 'new',
    });

    // Viewed from the holding campaign: the request itself, no cross-campaign note.
    const fromOther = await controller.getSignStatus(staffAuth, {
      household_id: householdId,
      campaign_id: otherCampaignId,
    });
    expect(fromOther.request?.status).toBe('new');
    expect(fromOther.open_in_other_campaign).toBeNull();
  });

  it('reopening a request while another campaign holds the open one is a named 409, not a 500', async () => {
    const householdId = await freshHousehold();
    const otherCampaignId = await secondCampaign('Fall Election');
    await controller.addRequest(staffAuth, { household_id: householdId, campaign_id: otherCampaignId });

    // A terminal (declined) request in campaign C can coexist — the partial index only covers
    // open statuses…
    const declined = await db
      .insertInto('delivery_requests')
      .values({
        tenant_id: s.tenantId,
        campaign_id: s.campaignId,
        household_id: householdId,
        source: 'manual',
        status: 'declined',
        createdby_id: s.organizerId,
        updatedby_id: s.organizerId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();

    // …but flipping it back to open collides with the real index and must surface as a conflict.
    await expect(controller.setRequestStatus(staffAuth, { ids: [String(declined.id)], status: 'new' })).rejects.toThrow(
      /open yard-sign request in Fall Election\./,
    );
  });
});

describe('DeliveriesController — sign_delivered automation trigger', () => {
  const controller = new DeliveriesController();
  const db = BaseRepository.dbInstance;
  let s: Seed;
  let staffAuth: IAuthKeyPayload;
  let triggerSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    s = await seed(db);
    staffAuth = { tenant_id: s.tenantId, user_id: s.organizerId, name: 'Sam Staff', session_id: 'sess', role: 'user' };
    // The workflow side is pinned shut: these tests assert WHEN the trigger fires and with
    // whom, not what enrollment does with it (workflows.handlers.spec.ts owns that).
    triggerSpy = vi.spyOn(WorkflowsController.prototype, 'triggerWorkflow').mockResolvedValue(undefined) as ReturnType<
      typeof vi.spyOn
    >;
  });

  afterEach(async () => {
    triggerSpy.mockRestore();
    await cleanup(db, s.tenantId);
  });

  /** The seeded requests in stop-seq order (the seed helper does not return them). */
  async function seededRequests(): Promise<string[]> {
    const rows = await db
      .selectFrom('delivery_route_stops')
      .select(['request_id', 'seq'])
      .where('tenant_id', '=', s.tenantId)
      .orderBy('seq', 'asc')
      .execute();
    return rows.map((r) => String(r.request_id));
  }

  it('marking a request delivered fires once, for the requester', async () => {
    const [req1] = await seededRequests();
    await db
      .updateTable('delivery_requests')
      .set({ person_id: s.volunteerPersonId })
      .where('tenant_id', '=', s.tenantId)
      .where('id', '=', req1)
      .execute();

    await controller.setRequestStatus(staffAuth, { ids: [req1], status: 'delivered' });

    expect(triggerSpy).toHaveBeenCalledTimes(1);
    expect(triggerSpy).toHaveBeenCalledWith(s.tenantId, s.volunteerPersonId, 'sign_delivered', null, expect.anything());
  });

  it('a request without a requester enrolls nobody (a sign in a lawn is not a person)', async () => {
    const requests = await seededRequests();
    await controller.setRequestStatus(staffAuth, { ids: [requests[1]], status: 'delivered' });
    expect(triggerSpy).not.toHaveBeenCalled();
  });

  it('re-marking an already-delivered request fires nothing', async () => {
    const [req1] = await seededRequests();
    await db
      .updateTable('delivery_requests')
      .set({ person_id: s.volunteerPersonId })
      .where('tenant_id', '=', s.tenantId)
      .where('id', '=', req1)
      .execute();
    await controller.setRequestStatus(staffAuth, { ids: [req1], status: 'delivered' });
    triggerSpy.mockClear();

    await controller.setRequestStatus(staffAuth, { ids: [req1], status: 'delivered' });
    expect(triggerSpy).not.toHaveBeenCalled();
  });

  it('a request that was never seeded onto anything fires too', async () => {
    // A fourth household with an approved request that never made it onto a route.
    const householdId = rand();
    await db
      .insertInto('households')
      .values({
        id: householdId,
        tenant_id: s.tenantId,
        campaign_id: s.campaignId,
        street_num: '9',
        street1: 'Birch St',
        createdby_id: s.organizerId,
        updatedby_id: s.organizerId,
      })
      .execute();
    const request = await db
      .insertInto('delivery_requests')
      .values({
        tenant_id: s.tenantId,
        campaign_id: s.campaignId,
        household_id: householdId,
        person_id: s.volunteerPersonId,
        source: 'manual',
        status: 'approved',
        createdby_id: s.organizerId,
        updatedby_id: s.organizerId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();

    await controller.setRequestStatus(staffAuth, { ids: [String(request.id)], status: 'delivered' });

    expect(triggerSpy).toHaveBeenCalledTimes(1);
    expect(triggerSpy).toHaveBeenCalledWith(s.tenantId, s.volunteerPersonId, 'sign_delivered', null, expect.anything());
  });

  // E1:EV-11
  it('a delivered flyer fires nothing, also in one batch with a sign', async () => {
    const [sign, flyer] = await seededRequests();
    const change = (id: string | undefined, row: { person_id: string; purpose?: 'flyer' }): Promise<unknown> =>
      db.updateTable('delivery_requests').set(row).where('tenant_id', '=', s.tenantId).where('id', '=', id).execute();
    await change(sign, { person_id: s.volunteerPersonId });
    await change(flyer, { person_id: s.volunteerPersonId, purpose: 'flyer' });

    await controller.setRequestStatus(staffAuth, { ids: [flyer], status: 'delivered' });
    expect(triggerSpy).not.toHaveBeenCalled();

    await controller.setRequestStatus(staffAuth, { ids: [flyer], status: 'approved' });
    await controller.setRequestStatus(staffAuth, { ids: [sign, flyer], status: 'delivered' });
    expect(triggerSpy).toHaveBeenCalledTimes(1);
  });
});

describe('DeliveriesController — request purposes (one open request per household PER KIND)', () => {
  const controller = new DeliveriesController();
  const db = BaseRepository.dbInstance;
  let s: Seed;
  let staffAuth: IAuthKeyPayload;

  const freshHousehold = async (): Promise<string> => {
    const householdId = rand();
    await db
      .insertInto('households')
      .values({
        id: householdId,
        tenant_id: s.tenantId,
        campaign_id: s.campaignId,
        createdby_id: s.organizerId,
        updatedby_id: s.organizerId,
      })
      .execute();
    return householdId;
  };

  beforeEach(async () => {
    s = await seed(db);
    staffAuth = { tenant_id: s.tenantId, user_id: s.organizerId, name: 'Sam Staff', session_id: 'sess', role: 'user' };
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await cleanup(db, s.tenantId);
  });

  it('an open yard-sign request and an open flyer request coexist on one household', async () => {
    const householdId = await freshHousehold();
    await controller.addRequest(staffAuth, { household_id: householdId, campaign_id: s.campaignId });
    const flyer = await controller.addRequest(staffAuth, {
      household_id: householdId,
      campaign_id: s.campaignId,
      purpose: 'flyer',
    });
    expect(flyer.id).toBeTruthy();

    const open = await db
      .selectFrom('delivery_requests')
      .select(['purpose'])
      .where('tenant_id', '=', s.tenantId)
      .where('household_id', '=', householdId)
      .where('status', 'in', ['new', 'approved'])
      .execute();
    expect(open.map((r) => r.purpose).sort()).toEqual(['flyer', 'yard_sign']);
  });

  // field2-5: each decline saw the other request still on the outing and kept the door.
  it('takes the door off the outing when its sign and flyer are declined at the same moment', async () => {
    const householdId = await freshHousehold();
    const stamp = { createdby_id: s.organizerId, updatedby_id: s.organizerId };
    const turfId = rand();
    await db
      .insertInto('turfs')
      .values({ id: turfId, tenant_id: s.tenantId, campaign_id: s.campaignId, name: 'O', mode: 'delivery', ...stamp })
      .execute();
    await db
      .insertInto('turf_households')
      .values({ tenant_id: s.tenantId, turf_id: turfId, household_id: householdId, ...stamp })
      .execute();
    const ids: string[] = [];
    for (const purpose of ['yard_sign', 'flyer'] as const) {
      const row = await db
        .insertInto('delivery_requests')
        .values({
          tenant_id: s.tenantId,
          campaign_id: s.campaignId,
          household_id: householdId,
          turf_id: turfId,
          source: 'manual',
          status: 'approved',
          purpose,
          ...stamp,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      ids.push(String(row.id));
    }
    const [signId = '', flyerId = ''] = ids;

    // The first decline, held open just before it commits.
    let settled = false;
    const second = await db.transaction().execute(async (trx) => {
      await new TurfHouseholdsRepo().lockDoorAssignment(trx, s.tenantId);
      await trx
        .updateTable('delivery_requests')
        .set({ status: 'declined', turf_id: null })
        .where('tenant_id', '=', s.tenantId)
        .where('id', '=', signId)
        .execute();
      const decline = controller.setRequestStatus(staffAuth, { ids: [flyerId], status: 'declined' }).finally(() => {
        settled = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 200));
      // Wrapped, so that returning it does not wait for it.
      return { decline, settledEarly: settled };
    });
    await second.decline;
    expect(second.settledEarly).toBe(false);

    const doors = await db
      .selectFrom('turf_households')
      .select('household_id')
      .where('tenant_id', '=', s.tenantId)
      .where('turf_id', '=', turfId)
      .execute();
    expect(doors).toEqual([]);
  });

  it('takes a declined door off its outing, and off no other turf that has the door', async () => {
    const householdId = await freshHousehold();
    const stamp = { tenant_id: s.tenantId, createdby_id: s.organizerId, updatedby_id: s.organizerId };
    const [outingId, walkId] = [rand(), rand()];
    await db
      .insertInto('turfs')
      .values([
        { ...stamp, id: outingId, campaign_id: s.campaignId, name: 'Outing', mode: 'delivery' },
        { ...stamp, id: walkId, campaign_id: s.campaignId, name: 'Walk', mode: 'canvass' },
      ])
      .execute();
    await db
      .insertInto('turf_households')
      .values([outingId, walkId].map((turf_id) => ({ ...stamp, turf_id, household_id: householdId })))
      .execute();
    const { id } = await controller.addRequest(staffAuth, { household_id: householdId, campaign_id: s.campaignId });
    await db
      .updateTable('delivery_requests')
      .set({ status: 'approved', turf_id: outingId })
      .where('tenant_id', '=', s.tenantId)
      .where('id', '=', id)
      .execute();

    await controller.setRequestStatus(staffAuth, { ids: [id], status: 'declined' });
    const doors = await db
      .selectFrom('turf_households')
      .select('turf_id')
      .where('tenant_id', '=', s.tenantId)
      .where('household_id', '=', householdId)
      .execute();
    expect(doors.map((door) => String(door.turf_id))).toEqual([walkId]);
  });

  it('a second open flyer request is refused with a flyer-named conflict', async () => {
    const householdId = await freshHousehold();
    await controller.addRequest(staffAuth, { household_id: householdId, campaign_id: s.campaignId, purpose: 'flyer' });
    await expect(
      controller.addRequest(staffAuth, { household_id: householdId, campaign_id: s.campaignId, purpose: 'flyer' }),
    ).rejects.toThrow(/already has an open flyer-drop request/i);
  });

  it('lists the requests with the chosen status, and "open" as the new and the approved ones', async () => {
    const seeded = (await controller.getAllRequests(s.tenantId)).rows.map((row) => row.id);
    const byStatus = new Map<string, string>();
    for (const status of ['new', 'approved', 'declined', 'delivered'] as const) {
      const { id } = await controller.addRequest(staffAuth, {
        household_id: await freshHousehold(),
        campaign_id: s.campaignId,
      });
      await controller.setRequestStatus(staffAuth, { ids: [id], status });
      byStatus.set(id, status);
    }
    const listed = async (status: string): Promise<(string | undefined)[]> => {
      const { rows, count } = await controller.getAllRequests(s.tenantId, {
        filterModel: { status: { value: status } },
      } as never);
      expect(count).toBe(rows.length);
      return rows
        .filter((row) => !seeded.includes(row.id))
        .map((row) => byStatus.get(row.id))
        .sort();
    };
    expect(await listed('open')).toEqual(['approved', 'new']);
    expect(await listed('declined')).toEqual(['declined']);
    expect(await listed('delivered')).toEqual(['delivered']);
  });

  it('says that a request is gone when its note is saved after somebody deleted it', async () => {
    const { id } = await controller.addRequest(staffAuth, {
      household_id: await freshHousehold(),
      campaign_id: s.campaignId,
    });
    await controller.updateRequestNotes(staffAuth, id, { notes: 'By the garage' });
    const note = await db
      .selectFrom('delivery_requests')
      .select('notes')
      .where('tenant_id', '=', s.tenantId)
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    expect(note.notes).toBe('By the garage');
    await expect(controller.updateRequestNotes(staffAuth, '1', { notes: 'x' })).rejects.toThrow(
      /couldn’t find that request/,
    );
  });

  it('getSignStatus ignores flyer requests — a flyer never reads as yard-sign standing', async () => {
    const householdId = await freshHousehold();
    await controller.addRequest(staffAuth, { household_id: householdId, campaign_id: s.campaignId, purpose: 'flyer' });

    const standing = await controller.getSignStatus(staffAuth, {
      household_id: householdId,
      campaign_id: s.campaignId,
    });
    expect(standing.request).toBeNull();
    // The flyer request is also not "another campaign's open request" — it is a different task.
    expect(standing.open_in_other_campaign).toBeNull();
  });

  // field-11: flyers were written to the history as yard signs.
  it('writes each request to the history as what it is, a flyer or a yard sign', async () => {
    const householdId = await freshHousehold();
    const add = (purpose: 'flyer' | 'yard_sign') =>
      controller.addRequest(staffAuth, {
        household_id: householdId,
        campaign_id: s.campaignId,
        person_id: s.volunteerPersonId,
        purpose,
      });
    const messages = async (entity: 'households' | 'persons', requestId: string): Promise<string[]> => {
      const rows = await db
        .selectFrom('user_activity')
        .select('metadata')
        .where('tenant_id', '=', s.tenantId)
        .where('entity', '=', entity)
        .orderBy('id')
        .execute();
      return rows
        .map((r) => r.metadata as { request_id?: string; message?: string; entity_label?: string } | null)
        .filter((m) => m?.request_id === requestId)
        .map((m) => {
          expect(m?.entity_label).toBe(m?.message);
          return m?.message ?? '';
        });
    };

    const flyer = await add('flyer');
    const sign = await add('yard_sign');
    await controller.setRequestStatus(staffAuth, { ids: [flyer.id], status: 'approved' });
    await controller.setRequestStatus(staffAuth, { ids: [flyer.id, sign.id], status: 'delivered' });

    for (const entity of ['households', 'persons'] as const) {
      expect(await messages(entity, flyer.id)).toEqual([
        'Flyer request recorded',
        'Flyer request approved',
        'Flyer marked delivered',
      ]);
      expect(await messages(entity, sign.id)).toEqual(['Yard sign request recorded', 'Yard sign marked delivered']);
    }
  });

  // S6:FIELD-7: a request declined when its campaign was archived could be opened again there.
  it.each(['new', 'approved', 'delivered'] as const)(
    'a declined request of an archived campaign cannot be set to %s, nor its notes changed',
    async (status) => {
      const stillOpen = await controller.addRequest(staffAuth, {
        household_id: await freshHousehold(),
        campaign_id: s.campaignId,
      });
      const { id } = await controller.addRequest(staffAuth, {
        household_id: await freshHousehold(),
        campaign_id: s.campaignId,
      });
      const stored = () =>
        db
          .selectFrom('delivery_requests')
          .select(['status', 'notes'])
          .where('tenant_id', '=', s.tenantId)
          .where('id', '=', id)
          .executeTakeFirstOrThrow();
      const setCampaign = (value: 'active' | 'archived') =>
        db.updateTable('campaigns').set({ status: value }).where('tenant_id', '=', s.tenantId).execute();

      await controller.setRequestStatus(staffAuth, { ids: [id], status: 'declined' });
      await setCampaign('archived');
      await expect(controller.setRequestStatus(staffAuth, { ids: [id], status })).rejects.toThrow('archived');
      await expect(controller.updateRequestNotes(staffAuth, id, { notes: 'Changed' })).rejects.toThrow('archived');
      expect(await stored()).toEqual({ status: 'declined', notes: null });
      // An open request keeps the household's only place of its kind, so it can still be declined.
      await controller.setRequestStatus(staffAuth, { ids: [stillOpen.id], status: 'declined' });

      // Control: the same change is accepted once the campaign is in use again.
      await setCampaign('active');
      await controller.setRequestStatus(staffAuth, { ids: [id], status });
      expect(await stored()).toEqual({ status, notes: null });
    },
  );

  it('undoHouseholdSignDelivery leaves a delivered flyer request untouched', async () => {
    const householdId = await freshHousehold();
    const flyer = await db
      .insertInto('delivery_requests')
      .values({
        tenant_id: s.tenantId,
        campaign_id: s.campaignId,
        household_id: householdId,
        person_id: null,
        source: 'manual',
        status: 'delivered',
        purpose: 'flyer',
        createdby_id: s.organizerId,
        updatedby_id: s.organizerId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();

    // The canvass door's undo looks for the household's delivered YARD SIGN; with only a
    // delivered flyer present it must find nothing and change nothing.
    const undone = await db.transaction().execute(async (trx) =>
      controller.undoHouseholdSignDelivery(trx, staffAuth, {
        household_id: householdId,
        campaign_id: s.campaignId,
        volunteer_person_id: null,
        via: 'via Canvass Companion (test)',
        undone_at: new Date(),
      }),
    );
    expect(undone).toBe('nothing_to_undo');

    const row = await db
      .selectFrom('delivery_requests')
      .select(['status'])
      .where('tenant_id', '=', s.tenantId)
      .where('id', '=', String(flyer.id))
      .executeTakeFirstOrThrow();
    expect(String(row.status)).toBe('delivered');
  });
});

describe('DeliveriesController — add requests from a list (bulk targeting intake)', () => {
  const controller = new DeliveriesController();
  const db = BaseRepository.dbInstance;
  let s: Seed;
  let staffAuth: IAuthKeyPayload;

  beforeEach(async () => {
    s = await seed(db);
    staffAuth = { tenant_id: s.tenantId, user_id: s.organizerId, name: 'Sam Staff', session_id: 'sess', role: 'user' };
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.deleteFrom('map_lists_households').where('tenant_id', '=', s.tenantId).execute();
    await db.deleteFrom('map_lists_persons').where('tenant_id', '=', s.tenantId).execute();
    await db.deleteFrom('lists').where('tenant_id', '=', s.tenantId).execute();
    await cleanup(db, s.tenantId);
  });

  async function household(): Promise<string> {
    const id = rand();
    await db
      .insertInto('households')
      .values({
        id,
        tenant_id: s.tenantId,
        campaign_id: s.campaignId,
        createdby_id: s.organizerId,
        updatedby_id: s.organizerId,
      })
      .execute();
    return id;
  }

  async function person(householdId: string, over: { dnc?: boolean; deceased?: boolean } = {}): Promise<string> {
    const id = rand();
    await db
      .insertInto('persons')
      .values({
        id,
        tenant_id: s.tenantId,
        household_id: householdId,
        first_name: `P${id}`,
        do_not_contact: over.dnc ?? false,
        deceased_at: over.deceased ? new Date() : null,
        createdby_id: s.organizerId,
        updatedby_id: s.organizerId,
      })
      .execute();
    return id;
  }

  async function staticList(object: 'people' | 'households', memberIds: string[]): Promise<string> {
    const id = rand();
    await db
      .insertInto('lists')
      .values({
        id,
        tenant_id: s.tenantId,
        campaign_id: s.campaignId,
        name: `Targets ${id}`,
        object,
        is_dynamic: false,
        createdby_id: s.organizerId,
        updatedby_id: s.organizerId,
      })
      .execute();
    const table = object === 'people' ? 'map_lists_persons' : 'map_lists_households';
    for (const member of memberIds) {
      await db
        .insertInto(table)
        .values({
          tenant_id: s.tenantId,
          list_id: id,
          [object === 'people' ? 'person_id' : 'household_id']: member,
          createdby_id: s.organizerId,
          updatedby_id: s.organizerId,
        })
        .execute();
    }
    return id;
  }

  it('a people list: one approved request per household, lowest-id member as requester; DNC-only and already-open households skipped', async () => {
    const a = await household();
    const p1 = await person(a);
    const p2 = await person(a);
    const b = await household();
    const p3 = await person(b, { dnc: true });
    const c = await household();
    const p4 = await person(c);
    // c already holds an open flyer request — the same-purpose skip.
    await controller.addRequest(staffAuth, { household_id: c, campaign_id: s.campaignId, purpose: 'flyer' });

    const listId = await staticList('people', [p1, p2, p3, p4]);
    const res = await controller.addRequestsFromList(staffAuth, {
      list_id: listId,
      purpose: 'flyer',
      campaign_id: s.campaignId,
    });

    expect(res).toEqual({ created: 1, skipped_open: 1, skipped_barred: 1, capped: false });
    const created = await db
      .selectFrom('delivery_requests')
      .select(['household_id', 'person_id', 'status', 'purpose', 'source'])
      .where('tenant_id', '=', s.tenantId)
      .where('household_id', '=', a)
      .executeTakeFirstOrThrow();
    expect(String(created.status)).toBe('approved');
    expect(String(created.purpose)).toBe('flyer');
    expect(String(created.source)).toBe('manual');
    const expectedRequester = String(Math.min(Number(p1), Number(p2)));
    expect(String(created.person_id)).toBe(expectedRequester);
    // Household b (its only member is DNC) got nothing.
    const barred = await db
      .selectFrom('delivery_requests')
      .select('id')
      .where('tenant_id', '=', s.tenantId)
      .where('household_id', '=', b)
      .executeTakeFirst();
    expect(barred).toBeUndefined();
  });

  it('a household list: unanimous-DNC households are skipped, empty households pass with no requester', async () => {
    const allDnc = await household();
    await person(allDnc, { dnc: true });
    const mixed = await household();
    await person(mixed, { dnc: true });
    await person(mixed);
    const empty = await household();

    const listId = await staticList('households', [allDnc, mixed, empty]);
    const res = await controller.addRequestsFromList(staffAuth, {
      list_id: listId,
      purpose: 'yard_sign',
      campaign_id: s.campaignId,
    });

    expect(res.created).toBe(2);
    expect(res.skipped_barred).toBe(1);
    const rows = await db
      .selectFrom('delivery_requests')
      .select(['household_id', 'person_id'])
      .where('tenant_id', '=', s.tenantId)
      .where('household_id', 'in', [allDnc, mixed, empty])
      .execute();
    expect(rows.map((r) => String(r.household_id)).sort()).toEqual([empty, mixed].sort());
    expect(rows.every((r) => r.person_id == null)).toBe(true);
  });

  it('a rerun creates nothing new — the batch is idempotent against its own output', async () => {
    const a = await household();
    await person(a);
    const listId = await staticList('households', [a]);
    const first = await controller.addRequestsFromList(staffAuth, {
      list_id: listId,
      purpose: 'flyer',
      campaign_id: s.campaignId,
    });
    expect(first.created).toBe(1);
    const second = await controller.addRequestsFromList(staffAuth, {
      list_id: listId,
      purpose: 'flyer',
      campaign_id: s.campaignId,
    });
    expect(second.created).toBe(0);
    expect(second.skipped_open).toBe(1);
  });
});
