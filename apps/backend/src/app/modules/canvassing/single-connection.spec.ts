import type * as PgModule from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CompanionOpType, IAuthKeyPayload } from '@common';

/**
 * N-1: a canvassing write that holds one pooled connection must never ask the pool for another.
 * When every connection is held by a write waiting for a second one, none of them can finish.
 *
 * The whole backend runs on a pool of ONE connection here, so any query sent outside an open
 * transaction cannot get a connection until that transaction ends: the checkout fails after
 * CHECKOUT_TIMEOUT_MS. Failed checkouts are also recorded, because several callers catch the error
 * and carry on (the rate limiter, the automation trigger).
 */
const { CHECKOUT_TIMEOUT_MS, failedCheckouts } = vi.hoisted(() => ({
  CHECKOUT_TIMEOUT_MS: 5_000, // as in base.repo.ts
  failedCheckouts: [] as string[],
}));

vi.mock('pg', async (importOriginal) => {
  const actual = await importOriginal<typeof PgModule>();
  class SingleConnectionPool extends actual.Pool {
    constructor(config: PgModule.PoolConfig) {
      super({ ...config, max: 1, connectionTimeoutMillis: CHECKOUT_TIMEOUT_MS });
      const connect = this.connect.bind(this) as () => Promise<PgModule.PoolClient>;
      (this as any).connect = (): Promise<PgModule.PoolClient> =>
        connect().catch((err: unknown) => {
          failedCheckouts.push(String(err));
          throw err;
        });
    }
  }
  return { ...actual, default: { ...actual, Pool: SingleConnectionPool }, Pool: SingleConnectionPool };
});

import { BaseRepository } from '../../lib/base.repo';
import { hashToken } from '../../lib/token-hash';
import { CanvassingController } from './controller';

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
const DOORS = 6;

describe('canvassing writes on a pool of one connection (N-1)', () => {
  const db = (BaseRepository as any)._db;
  const controller = new CanvassingController();
  let tenantId: string;
  let userId: string;
  let campaignId: string;
  let households: string[];
  let volunteerId: string;
  let residentId: string;
  let session: string;
  let auth: IAuthKeyPayload;
  let opCount = 0;

  const addPerson = async (first_name: string, household_id: string, contacts: object = {}): Promise<string> => {
    const id = rand();
    await db
      .insertInto('persons')
      .values({
        id,
        tenant_id: tenantId,
        household_id,
        first_name,
        last_name: 'Door',
        ...contacts,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    return id;
  };

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    campaignId = rand();
    auth = { tenant_id: tenantId, user_id: userId, name: 'T U', session_id: 'sess' };
    const by = { createdby_id: userId, updatedby_id: userId };
    await db
      .insertInto('tenants')
      .values({
        id: tenantId,
        name: 'One connection',
        subscription_plan: 'grassroots',
        campaign_addon_status: 'active',
      })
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
        ...by,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ id: campaignId, tenant_id: tenantId, admin_id: userId, name: 'C', kind: 'office', ...by })
      .execute();
    await db.updateTable('tenants').set({ admin_id: userId }).where('id', '=', tenantId).execute();

    households = [];
    for (let i = 0; i < DOORS; i++) {
      const id = rand();
      households.push(id);
      await db
        .insertInto('households')
        .values({
          id,
          tenant_id: tenantId,
          campaign_id: campaignId,
          street_num: String(100 + i),
          street1: 'Main St',
          lat: 41.85 + i * 0.001,
          lng: -87.69,
          geocoding_status: 'success',
          ...by,
        })
        .execute();
    }
    residentId = await addPerson('Alice', String(households[0]));
    volunteerId = await addPerson('Sam', String(households[1]), {
      email: `sam-${rand()}@example.com`,
      mobile: `+1613${rand().slice(0, 7)}`,
    });

    const volunteer = await db
      .insertInto('companion_volunteers')
      .values({ tenant_id: tenantId, person_id: volunteerId, status: 'approved', ...by })
      .returning('id')
      .executeTakeFirstOrThrow();
    session = `session-${rand()}`;
    await db
      .insertInto('companion_sessions')
      .values({
        tenant_id: tenantId,
        volunteer_id: volunteer.id,
        token_hash: hashToken(session),
        expires_at: new Date(Date.now() + 60 * 60 * 1000),
      })
      .execute();

    // Active automations, so handing a sign to a resident and adding a person also run the enrollment path.
    for (const trigger_type of ['sign_delivered', 'contact_created']) {
      const workflow_id = rand();
      await db
        .insertInto('workflows')
        .values({ id: workflow_id, tenant_id: tenantId, name: trigger_type, trigger_type, status: 'active', ...by })
        .execute();
      await db
        .insertInto('workflow_steps')
        .values({ id: rand(), tenant_id: tenantId, workflow_id, step_number: 1, delay_days: 1, kind: 'wait' })
        .execute();
    }
    failedCheckouts.length = 0;
  });

  afterEach(async () => {
    const tables = [
      'background_jobs',
      'companion_ops',
      'companion_sessions',
      'companion_volunteers',
      'workflow_enrollments',
      'workflow_steps',
      'workflows',
      'turf_knocks',
      'canvass_shifts',
      'delivery_requests',
      'campaign_person_facts',
      'campaign_subscriptions',
      'map_peoples_tags',
      'tags',
      'tasks',
      'turf_assignments',
      'turf_households',
      'turfs',
      'user_activity',
      'persons',
      'households',
      'campaigns',
    ];
    for (const table of tables) await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('rate_limits').where('key', 'like', `%:${tenantId}:%`).execute();
    await db.updateTable('tenants').set({ admin_id: null }).where('id', '=', tenantId).execute();
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  async function cutOneTurf(mode: 'canvass' | 'delivery' = 'canvass'): Promise<string> {
    await controller.cutTurfs(auth, { doors_per_turf: 50, mode });
    const [turf] = await controller.getTurfs(auth);
    if (!turf) throw new Error('expected a turf');
    return turf.id;
  }
  const assign = (turfId: string) =>
    controller.assignTurf(auth, { turf_id: turfId, team_id: null, volunteer_person_id: volunteerId });
  const op = <T extends CompanionOpType['type']>(
    type: T,
    payload: Extract<CompanionOpType, { type: T }>['payload'],
  ): CompanionOpType => {
    opCount += 1;
    return { op_id: `one-conn-${tenantId}-${opCount}`, recorded_at: null, type, payload } as CompanionOpType;
  };
  const survey = (yard_sign_delivered: boolean): CompanionOpType =>
    op('survey', {
      household_id: String(households[0]),
      person_id: residentId,
      support: 'supporter',
      issues: [],
      wants_volunteer: true,
      wants_yard_sign: true,
      yard_sign_delivered,
      set_dnc: false,
      senior: true,
      contact_email: 'alice@newmail.test',
      subscribe: true,
    });
  async function statusesOf(turfId: string, ops: CompanionOpType[]): Promise<string[]> {
    const { acks } = await controller.postCompanionResultsBySession(session, turfId, ops);
    return acks.map((a) => a.status);
  }

  it('saves a survey with all its follow-up writes', async () => {
    const turfId = await cutOneTurf();
    await assign(turfId);
    failedCheckouts.length = 0; // assigning has its own test below
    expect(await statusesOf(turfId, [survey(false)])).toEqual(['applied']);
    expect(failedCheckouts).toEqual([]);

    // Filed under the turf's own campaign, as before.
    const fact = await db
      .selectFrom('campaign_person_facts')
      .select(['campaign_id', 'support_level'])
      .where('tenant_id', '=', tenantId)
      .where('person_id', '=', residentId)
      .executeTakeFirst();
    expect(fact).toEqual({ campaign_id: campaignId, support_level: 'strong' });
  });

  it('hands a sign to a resident and enrolls them in the automation', async () => {
    const turfId = await cutOneTurf();
    await assign(turfId);
    failedCheckouts.length = 0;
    expect(await statusesOf(turfId, [survey(true)])).toEqual(['applied']);
    expect(failedCheckouts).toEqual([]);
    const enrolled = await db
      .selectFrom('workflow_enrollments')
      .select('person_id')
      .where('tenant_id', '=', tenantId)
      .execute();
    expect(enrolled).toEqual([{ person_id: residentId }]);
  });

  it('applies every other kind of door result, and answers a retry', async () => {
    const turfId = await cutOneTurf();
    await assign(turfId);
    failedCheckouts.length = 0;
    const household_id = String(households[0]);
    const ops = [
      op('yard_sign', { household_id, delivered: true }),
      op('yard_sign', { household_id, delivered: false }),
      op('person_result', { household_id, person_id: residentId, result: 'data_error', note: 'Wrong name' }),
      op('person_result', { household_id, person_id: residentId, result: 'deceased' }),
      op('door_outcome', { household_id, outcome: 'no_answer' }),
      op('clear_outcome', { household_id }),
      op('person_create', { household_id, name: 'New Neighbour' }),
    ];
    expect(await statusesOf(turfId, ops)).toEqual(ops.map(() => 'applied'));
    expect(await statusesOf(turfId, ops.slice(0, 1))).toEqual(['duplicate']);
    expect(failedCheckouts).toEqual([]);
  });

  it('assigns, claims, refreshes and retires a turf', async () => {
    const turfId = await cutOneTurf();
    await controller.claimTurf(session, turfId);
    await assign(turfId);
    await controller.refreshFromList(auth, turfId);
    await controller.retireTurf(auth, turfId);
    expect(failedCheckouts).toEqual([]);
  });

  it('runs a delivery outing from cut to retire', async () => {
    for (const household_id of households) {
      await db
        .insertInto('delivery_requests')
        .values({
          tenant_id: tenantId,
          campaign_id: campaignId,
          household_id,
          person_id: household_id === households[0] ? residentId : null,
          status: 'approved',
          source: 'manual',
          purpose: 'yard_sign',
          createdby_id: userId,
          updatedby_id: userId,
        })
        .execute();
    }
    const turfId = await cutOneTurf('delivery');
    await controller.claimTurf(session, turfId);
    const [first, second] = households.map(String);
    const ops = [
      op('yard_sign', { household_id: String(first), delivered: true }),
      op('yard_sign', { household_id: String(first), delivered: false }),
      op('delivery_result', { household_id: String(second), reason: 'Nobody home' }),
    ];
    expect(await statusesOf(turfId, ops)).toEqual(ops.map(() => 'applied'));
    await controller.refreshFromList(auth, turfId);
    await controller.retireTurf(auth, turfId);
    expect(failedCheckouts).toEqual([]);
  });
});
