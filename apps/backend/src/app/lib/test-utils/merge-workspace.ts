import { sql } from 'kysely';

import type { IAuthKeyPayload } from '../../../../../../libs/common/src';
import { BaseRepository } from '../base.repo';

/**
 * Committed rows for the specs that merge two records. A merge opens its own transaction, so a
 * transaction that is rolled back at the end of the test cannot be used. Every row belongs to one
 * random workspace, and `removeMergeWorkspace` deletes them all.
 */

// Untyped on purpose: the generated insert types require every column that has a database default,
// and these fixtures set only the columns the tests are about (the sibling specs do the same).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = BaseRepository.dbInstance as any;

const randomId = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);

export interface MergeWorkspace {
  tenantId: string;
  userId: string;
  campaignId: string;
  /** The household of people who have no address. */
  placeholderId: string;
  auth: IAuthKeyPayload;
}

export async function seedMergeWorkspace(): Promise<MergeWorkspace> {
  const [tenantId, userId, campaignId, placeholderId] = [randomId(), randomId(), randomId(), randomId()];
  const by = { createdby_id: userId, updatedby_id: userId };
  await db
    .insertInto('tenants')
    .values({ id: tenantId, name: 'Merge spec', subscription_plan: 'movement', campaign_addon_status: 'active' })
    .execute();
  await db
    .insertInto('authusers')
    .values({
      id: userId,
      tenant_id: tenantId,
      email: `merge-${userId}@example.com`,
      password: 'x',
      first_name: 'Sam',
      last_name: 'Staff',
      role: 'owner',
      verified: true,
      ...by,
    })
    .execute();
  await db
    .insertInto('campaigns')
    .values({ id: campaignId, tenant_id: tenantId, admin_id: userId, name: 'Office', kind: 'office', ...by })
    .execute();
  await db
    .insertInto('households')
    .values({ id: placeholderId, tenant_id: tenantId, campaign_id: campaignId, ...by })
    .execute();
  await db
    .updateTable('tenants')
    .set({ admin_id: userId, createdby_id: userId, placeholder_household_id: placeholderId })
    .where('id', '=', tenantId)
    .execute();
  await db
    .insertInto('settings')
    .values({ tenant_id: tenantId, key: 'current_campaign', value: JSON.stringify(campaignId), ...by })
    .execute();
  const auth: IAuthKeyPayload = {
    tenant_id: tenantId,
    user_id: userId,
    name: 'Sam Staff',
    session_id: 'merge-spec',
    role: 'owner',
  };
  return { tenantId, userId, campaignId, placeholderId, auth };
}

export async function addRecord(
  w: MergeWorkspace,
  table: 'companies' | 'households' | 'persons',
  row: object = {},
): Promise<string> {
  const required = {
    companies: { name: 'Acme' },
    households: { campaign_id: w.campaignId },
    persons: { campaign_id: w.campaignId, household_id: w.placeholderId, first_name: 'Ann' },
  };
  const id = randomId();
  await db
    .insertInto(table)
    .values({
      id,
      tenant_id: w.tenantId,
      createdby_id: w.userId,
      updatedby_id: w.userId,
      ...required[table],
      ...row,
    })
    .execute();
  return id;
}

/** How many connections wait for the connection `pid` to finish. */
export async function connectionsWaitingFor(pid: number): Promise<number> {
  const result = await sql<{ n: number }>`
    SELECT count(*)::int AS n FROM pg_stat_activity WHERE ${pid}::int = ANY (pg_blocking_pids(pid))`.execute(db);
  return result.rows[0]?.n ?? 0;
}

export async function removeMergeWorkspace(w: MergeWorkspace): Promise<void> {
  await db
    .updateTable('tenants')
    .set({ admin_id: null, createdby_id: null, placeholder_household_id: null })
    .where('id', '=', w.tenantId)
    .execute();
  for (const table of [
    'background_jobs',
    'zapier_subscriptions',
    'companion_ops',
    'companion_sessions',
    'companion_volunteers',
    'canvass_location_pings',
    'canvass_shifts',
    'turf_knocks',
    'turf_segment_claims',
    'turf_assignments',
    'delivery_requests',
    'turf_households',
    'turfs',
    'donation_receipt_items',
    'donation_receipts',
    'donations',
    'event_registrations',
    'events',
    'household_districts',
    'boundary_features',
    'boundary_sets',
    'geocode_cache',
    'data_imports',
    'user_activity',
    'potential_duplicates',
    'persons',
    'companies',
    'households',
    'settings',
    'campaigns',
    'sessions',
    'authusers',
  ]) {
    await db.deleteFrom(table).where('tenant_id', '=', w.tenantId).execute();
  }
  await db.deleteFrom('tenants').where('id', '=', w.tenantId).execute();
}
