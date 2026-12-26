import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { CompanionOpAck, IAuthKeyPayload } from '../../../../../../../libs/common/src';
import { BaseRepository } from '../../../lib/base.repo';
import { hashToken } from '../../../lib/token-hash';
import { CanvassingController } from '../controller';
import canvassPublicRoute from './canvass-public.route';
import { trackRequestScope } from '../../../lib/request-scope';

/**
 * The results sync, end to end: real route, real controller, real database (REVIEW10 CMP-1).
 *
 * A batch is validated op by op. One op the server cannot accept comes back as a `rejected`
 * ack with a reason; the other ops in the same request are applied and their knock rows are
 * written. Before the fix the route answered 400 for the whole request, wrote nothing, and the
 * phone re-sent the same batch without end.
 *
 * Rows are committed (the controller opens one transaction per op), scoped to a random tenant
 * and deleted afterwards.
 */

type Db = typeof BaseRepository.dbInstance;

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

interface Seed {
  tenantId: string;
  userId: string;
  turfId: string;
  /** A second turf in the same workspace that the volunteer is NOT on. */
  otherTurfId: string;
  /** The three doors on `turfId`, in walk order. */
  doorIds: string[];
  /** The raw assignment token for `/t/:token`. */
  token: string;
  /** An approved device session for the assigned volunteer. */
  session: string;
}

async function seed(db: Db, controller: CanvassingController): Promise<Seed> {
  const tenantId = rand();
  const userId = rand();
  const campaignId = rand();
  await db.insertInto('tenants').values({ id: tenantId, name: 'Results Sync Test' }).execute();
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

  const household = async (): Promise<string> => {
    const id = rand();
    await db
      .insertInto('households')
      .values({ id, tenant_id: tenantId, campaign_id: campaignId, createdby_id: userId, updatedby_id: userId })
      .execute();
    return id;
  };
  const doorIds = [await household(), await household(), await household()];
  const volunteerPersonId = rand();
  await db
    .insertInto('persons')
    .values({
      id: volunteerPersonId,
      tenant_id: tenantId,
      household_id: await household(),
      first_name: 'Sam',
      last_name: 'Volunteer',
      email: 'sam@example.com',
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();

  const auth: IAuthKeyPayload = { tenant_id: tenantId, user_id: userId, name: 'T U', session_id: 'sess' };
  const turf = await controller.addTurf(auth, { name: 'Elm Street', campaign_id: campaignId });
  const otherTurf = await controller.addTurf(auth, { name: 'Oak Street', campaign_id: campaignId });
  await db
    .insertInto('turf_households')
    .values(
      doorIds.map((household_id, i) => ({
        tenant_id: tenantId,
        turf_id: turf.id,
        household_id,
        walk_order: i + 1,
        createdby_id: userId,
        updatedby_id: userId,
      })),
    )
    .execute();
  const { token } = await controller.assignTurf(auth, {
    turf_id: turf.id,
    team_id: null,
    volunteer_person_id: volunteerPersonId,
  });

  // An approved volunteer with a verified device, fabricated directly — the verify/approve
  // journey is covered in companion-access/controller.spec.ts.
  const volunteer = await db
    .insertInto('companion_volunteers')
    .values({
      tenant_id: tenantId,
      person_id: volunteerPersonId,
      status: 'approved',
      createdby_id: userId,
      updatedby_id: userId,
    })
    .onConflict((oc) => oc.columns(['tenant_id', 'person_id']).doUpdateSet({ status: 'approved' }))
    .returning('id')
    .executeTakeFirstOrThrow();
  const session = `test-session-${rand()}`;
  await db
    .insertInto('companion_sessions')
    .values({
      tenant_id: tenantId,
      volunteer_id: String(volunteer.id),
      token_hash: hashToken(session),
      expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000),
    })
    .execute();

  return { tenantId, userId, turfId: turf.id, otherTurfId: otherTurf.id, doorIds, token, session };
}

async function cleanup(db: Db, tenantId: string): Promise<void> {
  await db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('companion_ops').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('companion_sessions').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('companion_volunteers').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('delivery_requests').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('campaign_person_facts').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('canvass_location_pings').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('canvass_shifts').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('turf_knocks').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('turf_segment_claims').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('turf_assignments').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('turf_households').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('turfs').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('user_activity').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('persons').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('households').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
  await db.updateTable('tenants').set({ admin_id: null, createdby_id: null }).where('id', '=', tenantId).execute();
  await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
}

describe('canvass-public.route results sync against the database', () => {
  const db = BaseRepository.dbInstance;
  const controller = new CanvassingController();
  let app: FastifyInstance;
  let s: Seed;

  beforeAll(async () => {
    app = Fastify({ logger: false });
    trackRequestScope(app);
    await app.register(canvassPublicRoute);
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    s = await seed(db, controller);
  });

  afterEach(async () => {
    await cleanup(db, s.tenantId);
  });

  /** Unique per test: `companion_ops` is keyed (tenant, op_id) and the tenant is new each time. */
  const opId = (n: number): string => `spec-op-${String(n).padStart(8, '0')}`;

  /** Door 1: a plain outcome. Door 2: an outcome the vocabulary lacks. Door 3: a note-only survey. */
  function mixedBatch(): { ops: Record<string, unknown>[] } {
    return {
      ops: [
        { op_id: opId(1), type: 'door_outcome', payload: { household_id: s.doorIds[0], outcome: 'no_answer' } },
        { op_id: opId(2), type: 'door_outcome', payload: { household_id: s.doorIds[1], outcome: 'left_a_flyer' } },
        {
          op_id: opId(3),
          type: 'survey',
          payload: { household_id: s.doorIds[2], person_id: null, support: null, notes: 'Use the side gate.' },
        },
      ],
    };
  }

  async function post(
    url: string,
    payload: unknown,
    session: string | null,
  ): Promise<{ statusCode: number; acks: CompanionOpAck[]; body: string }> {
    const res = await app.inject({
      method: 'POST',
      url,
      payload: payload as Record<string, unknown>,
      headers: session == null ? {} : { 'x-companion-session': session },
    });
    const parsed: unknown = res.json();
    const acks =
      parsed != null && typeof parsed === 'object' && 'acks' in parsed ? (parsed.acks as CompanionOpAck[]) : [];
    return { statusCode: res.statusCode, acks, body: res.body };
  }

  async function knocks(): Promise<
    {
      household_id: string;
      outcome: string;
      response: string | null;
      notes: string | null;
      client_knock_id: string | null;
    }[]
  > {
    const rows = await db
      .selectFrom('turf_knocks')
      .select(['household_id', 'outcome', 'response', 'notes', 'client_knock_id'])
      .where('tenant_id', '=', s.tenantId)
      .orderBy('client_knock_id')
      .execute();
    return rows.map((r) => ({ ...r, household_id: String(r.household_id) }));
  }

  it.each([
    ['the session-first endpoint', (seed: Seed): string => `/turf/${seed.turfId}/results`],
    ['the link-first endpoint', (seed: Seed): string => `/t/${seed.token}/results`],
  ])('applies the two valid ops and rejects the invalid one by name on %s', async (_label, urlOf) => {
    const res = await post(urlOf(s), mixedBatch(), s.session);

    expect(res.statusCode).toBe(200);
    expect(res.acks).toEqual([
      { op_id: opId(1), status: 'applied' },
      { op_id: opId(2), status: 'rejected', error: 'This result is not in a form pplCRM can save.' },
      { op_id: opId(3), status: 'applied' },
    ]);
    // The two valid doors were written; the refused op wrote nothing and claimed no ledger row.
    expect(await knocks()).toEqual([
      { household_id: s.doorIds[0], outcome: 'no_answer', response: null, notes: null, client_knock_id: opId(1) },
      {
        household_id: s.doorIds[2],
        outcome: 'conversation',
        response: null,
        notes: 'Use the side gate.',
        client_knock_id: opId(3),
      },
    ]);
    const ledger = await db
      .selectFrom('companion_ops')
      .select('op_id')
      .where('tenant_id', '=', s.tenantId)
      .orderBy('op_id')
      .execute();
    expect(ledger.map((r) => r.op_id)).toEqual([opId(1), opId(3)]);
  });

  it('applies every op of an all-valid batch, as before', async () => {
    const batch = {
      ops: [
        { op_id: opId(1), type: 'door_outcome', payload: { household_id: s.doorIds[0], outcome: 'no_answer' } },
        { op_id: opId(2), type: 'door_outcome', payload: { household_id: s.doorIds[1], outcome: 'refused' } },
        {
          op_id: opId(3),
          type: 'survey',
          payload: { household_id: s.doorIds[2], person_id: null, support: 'supporter' },
        },
      ],
    };

    const res = await post(`/turf/${s.turfId}/results`, batch, s.session);

    expect(res.statusCode).toBe(200);
    expect(res.acks).toEqual([
      { op_id: opId(1), status: 'applied' },
      { op_id: opId(2), status: 'applied' },
      { op_id: opId(3), status: 'applied' },
    ]);
    expect((await knocks()).map((k) => [k.outcome, k.response])).toEqual([
      ['no_answer', null],
      ['refused', null],
      ['conversation', 'supporter'],
    ]);
  });

  it('answers a re-sent batch without applying anything twice', async () => {
    const url = `/turf/${s.turfId}/results`;
    await post(url, mixedBatch(), s.session);
    const before = await knocks();

    const again = await post(url, mixedBatch(), s.session);

    expect(again.statusCode).toBe(200);
    // Applied ops are answered from the ledger; the invalid one is refused again, identically.
    expect(again.acks).toEqual([
      { op_id: opId(1), status: 'duplicate' },
      { op_id: opId(2), status: 'rejected', error: 'This result is not in a form pplCRM can save.' },
      { op_id: opId(3), status: 'duplicate' },
    ]);
    expect(await knocks()).toEqual(before);
    expect(before).toHaveLength(2);
  });

  it('still rejects an op for a door that is not on the turf, alongside the schema refusal', async () => {
    const stranger = rand();
    const batch = {
      ops: [
        { op_id: opId(1), type: 'door_outcome', payload: { household_id: stranger, outcome: 'no_answer' } },
        { op_id: opId(2), type: 'door_outcome', payload: { household_id: s.doorIds[1], outcome: 'left_a_flyer' } },
        { op_id: opId(3), type: 'door_outcome', payload: { household_id: s.doorIds[2], outcome: 'refused' } },
      ],
    };

    const res = await post(`/turf/${s.turfId}/results`, batch, s.session);

    expect(res.acks).toEqual([
      { op_id: opId(1), status: 'rejected', error: 'That household is not part of this turf.' },
      { op_id: opId(2), status: 'rejected', error: 'This result is not in a form pplCRM can save.' },
      { op_id: opId(3), status: 'applied' },
    ]);
    expect((await knocks()).map((k) => k.client_knock_id)).toEqual([opId(3)]);
  });

  describe('who may post is decided before any op is answered', () => {
    it('refuses a request with no device session with 401 and writes nothing', async () => {
      for (const url of [`/turf/${s.turfId}/results`, `/t/${s.token}/results`]) {
        const res = await post(url, mixedBatch(), null);
        expect(res.statusCode).toBe(401);
        expect(res.body).toBe(JSON.stringify({ error: 'Verification required.' }));
      }
      expect(await knocks()).toEqual([]);
    });

    it('refuses a batch of only invalid ops with 401 when the session is missing, not with per-op results', async () => {
      const onlyInvalid = { ops: [mixedBatch().ops[1]] };

      const res = await post(`/turf/${s.turfId}/results`, onlyInvalid, null);

      expect(res.statusCode).toBe(401);
      expect(res.acks).toEqual([]);
    });

    it('refuses a turf the volunteer is not on with 404 and writes nothing', async () => {
      const res = await post(`/turf/${s.otherTurfId}/results`, mixedBatch(), s.session);

      expect(res.statusCode).toBe(404);
      expect(res.body).toBe(JSON.stringify({ error: 'You are not assigned to these doors.' }));
      expect(await knocks()).toEqual([]);
    });

    it('refuses a retired link with 404 and writes nothing', async () => {
      const res = await post('/t/not-a-real-assignment-token/results', mixedBatch(), s.session);

      expect(res.statusCode).toBe(404);
      expect(await knocks()).toEqual([]);
    });

    it('opens no shift and writes nothing for a batch in which no op is valid', async () => {
      const onlyInvalid = { ops: [mixedBatch().ops[1]] };

      const res = await post(`/turf/${s.turfId}/results`, onlyInvalid, s.session);

      expect(res.statusCode).toBe(200);
      expect(res.acks).toEqual([
        { op_id: opId(2), status: 'rejected', error: 'This result is not in a form pplCRM can save.' },
      ]);
      const shifts = await db.selectFrom('canvass_shifts').select('id').where('tenant_id', '=', s.tenantId).execute();
      expect(shifts).toEqual([]);
      expect(await knocks()).toEqual([]);
    });
  });

  it('refuses a malformed request with 400 and writes nothing', async () => {
    for (const payload of [{ ops: [] }, { ops: 'door_outcome' }, { ops: [{ type: 'door_outcome' }] }, {}]) {
      const res = await post(`/turf/${s.turfId}/results`, payload, s.session);
      expect(res.statusCode).toBe(400);
      expect(res.body).toBe(JSON.stringify({ error: 'Invalid results payload.' }));
    }
    expect(await knocks()).toEqual([]);
  });
});
