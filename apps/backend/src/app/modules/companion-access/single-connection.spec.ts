import type * as PgModule from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { IAuthKeyPayload } from '@common';

/**
 * N-1: a volunteer-access write that holds one pooled connection must never ask the pool for
 * another. The backend runs on a pool of ONE connection here, as in
 * modules/canvassing/single-connection.spec.ts, so a query sent outside the open transaction cannot
 * get a connection and fails. Failed checkouts are recorded too, in case a caller hides the error.
 */
const { CHECKOUT_TIMEOUT_MS, failedCheckouts } = vi.hoisted(() => ({
  CHECKOUT_TIMEOUT_MS: 2_000,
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
import { generateTurfToken } from '../canvassing/repositories/turf-assignments.repo';
import { CompanionAccessController } from './controller';

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

describe('volunteer access writes on a pool of one connection (N-1)', () => {
  const db = (BaseRepository as any)._db;
  const controller = new CompanionAccessController();
  let tenantId: string;
  let adminId: string;
  let turfId: string;
  let token: string;
  let auth: IAuthKeyPayload;

  beforeEach(async () => {
    tenantId = rand();
    adminId = rand();
    turfId = rand();
    token = generateTurfToken();
    auth = { tenant_id: tenantId, user_id: adminId, name: 'Avery Staff', session_id: 'sess', role: 'admin' };
    const by = { createdby_id: adminId, updatedby_id: adminId };
    const [campaignId, householdId, personId] = [rand(), rand(), rand()];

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
        id: adminId,
        tenant_id: tenantId,
        email: `t-${adminId}@example.com`,
        password: 'x',
        first_name: 'Avery',
        last_name: 'Staff',
        role: 'admin',
        verified: true,
        ...by,
      })
      .execute();
    // The admin who assigned the turf has a mobile, so they are also texted an approval link.
    await db
      .insertInto('profiles')
      .values({ tenant_id: tenantId, auth_id: adminId, mobile: '(613) 555-0177', ...by })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ id: campaignId, tenant_id: tenantId, admin_id: adminId, name: 'C', kind: 'office', ...by })
      .execute();
    await db
      .insertInto('households')
      .values({ id: householdId, tenant_id: tenantId, campaign_id: campaignId, ...by })
      .execute();
    await db.updateTable('tenants').set({ placeholder_household_id: householdId }).where('id', '=', tenantId).execute();
    await db
      .insertInto('persons')
      .values({
        id: personId,
        tenant_id: tenantId,
        household_id: householdId,
        first_name: 'Jordan',
        last_name: 'Rivera',
        email: `jordan-${personId}@example.com`,
        ...by,
      })
      .execute();
    await db
      .insertInto('turfs')
      .values({ id: turfId, tenant_id: tenantId, campaign_id: campaignId, name: 'Maple', status: 'active', ...by })
      .execute();
    await db
      .insertInto('turf_assignments')
      .values({
        tenant_id: tenantId,
        turf_id: turfId,
        token_hash: hashToken(token),
        status: 'active',
        volunteer_person_id: personId,
        ...by,
      })
      .execute();
    failedCheckouts.length = 0;
  });

  afterEach(async () => {
    for (const part of [tenantId, adminId, token]) {
      await db.deleteFrom('rate_limits').where('key', 'like', `%${part}%`).execute();
    }
    await db.updateTable('tenants').set({ placeholder_household_id: null }).where('id', '=', tenantId).execute();
    for (const table of [
      'companion_sessions',
      'companion_approval_tokens',
      'companion_organizer_tokens',
      'campaign_join_codes',
      'companion_volunteers',
      'background_jobs',
      'notifications',
      'user_activity',
      'profiles',
      'turf_assignments',
      'turfs',
      'persons',
      'households',
      'campaigns',
      'authusers',
    ]) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  const outbox = async (): Promise<Record<string, unknown>[]> => {
    const rows = await db
      .selectFrom('background_jobs')
      .select('payload')
      .where('tenant_id', '=', tenantId)
      .orderBy('id', 'desc')
      .execute();
    return rows.map((r: { payload: unknown }) => (typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload));
  };
  const lastCode = async (): Promise<string> => {
    for (const job of await outbox()) {
      const match = `${job['text'] ?? ''} ${job['body'] ?? ''}`.match(/\b(\d{6})\b/);
      if (match?.[1]) return match[1];
    }
    throw new Error('no verification code in the outbox');
  };

  it('confirms a new volunteer, emails the admins and texts the one who invited them', async () => {
    await controller.verifyStart('turf', token, 'email');
    const confirmed = await controller.verifyConfirm('turf', token, await lastCode(), 'vitest');
    expect(confirmed.status).toBe('pending_approval');

    const jobs = await outbox();
    const text = jobs.find((job) => job['type'] === 'send-sms');
    // The volunteer's name and the workspace name are both read inside the transaction.
    expect(text?.['body']).toMatch(/^One connection: Jordan wants to help/);
    expect(jobs.some((job) => String(job['subject'] ?? '').startsWith('Jordan is waiting'))).toBe(true);
    expect(failedCheckouts).toEqual([]);
  });

  it('runs a join code from creation to an approved, then revoked, volunteer', async () => {
    const created = await controller.createJoinCode(auth, { turf_id: turfId });
    expect(await controller.sendJoinCodeToPhone(auth, created.id)).toMatchObject({ status: 'sent' });
    const email = `priya-${rand()}@example.com`;
    const started = await controller.joinStart({ code: created.code, first_name: 'Priya', email }, '203.0.113.7');
    const confirmed = await controller.verifyConfirm('join', started.claim, await lastCode(), null);

    const [volunteer] = await controller.getAllVolunteers(tenantId);
    const volunteerId = String(volunteer?.id);
    await controller.approveVolunteer(auth, volunteerId);
    await controller.attachJoinCode(created.code, confirmed.sessionToken);
    await controller.setVolunteerRoam(auth, volunteerId, true);
    await controller.revokeVolunteer(auth, volunteerId);
    const rotated = await controller.rotateJoinCode(auth, created.id);
    await controller.revokeJoinCode(auth, rotated.id);
    expect(failedCheckouts).toEqual([]);
  });
});
