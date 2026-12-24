import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BaseRepository } from './base.repo';
import { currentTenantId, runWithTenant } from './tenant-context';

/**
 * S-1 (schema review 2026-07-06 §6): proves the row-level-security backstop is
 * live and bound to the async tenant context.
 *
 * These queries deliberately go through `BaseRepository.dbInstance` *without* an
 * app-level `.where('tenant_id', …)` filter — so the only thing that can scope
 * them is the Postgres RLS policy driven by the `app.tenant_id` GUC, which the
 * runtime pool's `onReserveConnection` hook sets from `runWithTenant`. If RLS
 * were off (or the hook were broken) the "scoped" reads below would see the
 * other tenant's rows and the assertions would fail.
 *
 * The spec seeds its OWN two tenants and asserts isolation between them, rather
 * than depending on ambient rows in the shared database — so it is deterministic
 * on a freshly-truncated test DB and robust to other specs writing concurrently.
 * Seeding inserts run across tenants, which specs may do by default
 * (test-setup/tenant-scope.ts).
 */
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
const db = BaseRepository.dbInstance;

/** Tables with a tenant_id and no policy. An API key is looked up by its hash before the workspace is known. */
const WITHOUT_POLICY = ['workspace_api_keys'];

const A_PERSONS = 2;
const B_PERSONS = 3;

async function seedTenantWithPersons(personCount: number): Promise<string> {
  const tenantId = rand();
  const userId = rand();
  const campaignId = rand();
  const householdId = rand();

  await db.insertInto('tenants').values({ id: tenantId, name: 'RLS Test Tenant' }).execute();
  await db
    .insertInto('authusers')
    .values({
      id: userId,
      tenant_id: tenantId,
      email: `rls-${userId}@example.com`,
      password: 'password',
      first_name: 'Rls',
      last_name: 'Test',
      verified: true,
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();
  await db.updateTable('tenants').set({ admin_id: userId, createdby_id: userId }).where('id', '=', tenantId).execute();
  await db
    .insertInto('campaigns')
    .values({
      id: campaignId,
      tenant_id: tenantId,
      admin_id: userId,
      name: 'RLS Campaign',
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();
  await db
    .insertInto('households')
    .values({
      id: householdId,
      tenant_id: tenantId,
      campaign_id: campaignId,
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();

  for (let i = 0; i < personCount; i++) {
    await db
      .insertInto('persons')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        household_id: householdId,
        first_name: `Person${i}`,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
  }

  return tenantId;
}

async function purgeTenant(tenantId: string): Promise<void> {
  await db.deleteFrom('persons').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('households').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
  await db.updateTable('tenants').set({ admin_id: null, createdby_id: null }).where('id', '=', tenantId).execute();
  await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
}

describe('RLS tenant isolation', () => {
  let tenantA = '';
  let tenantB = '';

  beforeAll(async () => {
    tenantA = await seedTenantWithPersons(A_PERSONS);
    tenantB = await seedTenantWithPersons(B_PERSONS);
  });

  afterAll(async () => {
    if (tenantA) await purgeTenant(tenantA);
    if (tenantB) await purgeTenant(tenantB);
  });

  async function scopedPersonTenantIds(tenantId: string): Promise<string[]> {
    return runWithTenant(tenantId, async () => {
      const rows = await db.selectFrom('persons').select('tenant_id').execute();
      return rows.map((r) => String(r.tenant_id));
    });
  }

  async function countPersonsUnfiltered(): Promise<number> {
    const row = await db
      .selectFrom('persons')
      .select(({ fn }) => fn.countAll<number>().as('c'))
      .executeTakeFirst();
    return Number(row?.c ?? 0);
  }

  it('names no tenant by default', () => {
    expect(currentTenantId()).toBe('');
  });

  it('working across tenants, an unfiltered read sees both seeded tenants', async () => {
    const rows = await db.selectFrom('persons').select('tenant_id').distinct().execute();
    const tenantIds = new Set(rows.map((r) => String(r.tenant_id)));
    expect(tenantIds.has(tenantA)).toBe(true);
    expect(tenantIds.has(tenantB)).toBe(true);
  });

  it('scopes an unfiltered read to exactly the bound tenant', async () => {
    const aIds = await scopedPersonTenantIds(tenantA);
    expect(aIds.length).toBe(A_PERSONS);
    expect(aIds.every((id) => id === tenantA)).toBe(true);

    const bIds = await scopedPersonTenantIds(tenantB);
    expect(bIds.length).toBe(B_PERSONS);
    expect(bIds.every((id) => id === tenantB)).toBe(true);
  });

  it('hides other tenants: a scoped read never returns another tenant’s rows', async () => {
    const aIds = await scopedPersonTenantIds(tenantA);
    expect(aIds.includes(tenantB)).toBe(false);

    // Scoped count is strictly less than the unscoped total, which includes at
    // least tenant B's rows on top of tenant A's.
    const scopedA = aIds.length;
    const total = await countPersonsUnfiltered();
    expect(scopedA).toBeLessThan(total);
  });

  it('every table with a tenant_id shows a workspace its own rows only, also to the role that owns the table', async () => {
    const { rows } = await sql<{ name: string; closed: boolean }>`
      SELECT c.relname AS name, c.relrowsecurity AND c.relforcerowsecurity AND EXISTS (
        SELECT 1 FROM pg_policy p
        WHERE p.polrelid = c.oid
          AND pg_get_expr(p.polqual, p.polrelid) LIKE '%app.tenant_id%'
          AND pg_get_expr(p.polwithcheck, p.polrelid) LIKE '%app.tenant_id%'
      ) AS closed
      FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND a.attname = 'tenant_id'
      ORDER BY 1
    `.execute(db);
    expect(rows.length).toBeGreaterThan(50);
    expect(rows.filter((table) => !table.closed).map((table) => table.name)).toEqual(WITHOUT_POLICY);
  });

  it('hides sent-to addresses and deleted mailbox messages of another workspace, and refuses to add them', async () => {
    const campaign = await db.selectFrom('campaigns').select('id').where('tenant_id', '=', tenantB).executeTakeFirst();
    const user = await db.selectFrom('authusers').select('id').where('tenant_id', '=', tenantB).executeTakeFirst();
    const [campaign_id, userId] = [String(campaign?.id), String(user?.id)];
    const newsletter = await db
      .insertInto('newsletters')
      .values({ tenant_id: tenantB, campaign_id, name: 'B only', createdby_id: userId, updatedby_id: userId })
      .returning('id')
      .executeTakeFirstOrThrow();
    const sentTo = { tenant_id: tenantB, newsletter_id: String(newsletter.id) };
    const deleted = { tenant_id: tenantB, campaign_id };
    await db
      .insertInto('newsletter_recipients')
      .values({ ...sentTo, email: 'b@example.com' })
      .execute();
    await db
      .insertInto('deleted_provider_messages')
      .values({ ...deleted, provider_message_id: 'google:b' })
      .execute();

    const seenBy = (tenantId: string): Promise<number[]> =>
      runWithTenant(tenantId, async () => [
        (await db.selectFrom('newsletter_recipients').select('email').execute()).length,
        (await db.selectFrom('deleted_provider_messages').select('provider_message_id').execute()).length,
      ]);
    expect(await seenBy(tenantB)).toEqual([1, 1]);
    expect(await seenBy(tenantA)).toEqual([0, 0]);

    await runWithTenant(tenantA, async () => {
      await expect(
        db
          .insertInto('newsletter_recipients')
          .values({ ...sentTo, email: 'a@example.com' })
          .execute(),
      ).rejects.toThrow('row-level security');
      await expect(
        db
          .insertInto('deleted_provider_messages')
          .values({ ...deleted, provider_message_id: 'google:a' })
          .execute(),
      ).rejects.toThrow('row-level security');
    });

    await db.deleteFrom('newsletters').where('tenant_id', '=', tenantB).execute();
  });

  it('restores the previous context after runWithTenant resolves', async () => {
    await runWithTenant('101', async () => {
      expect(currentTenantId()).toBe('101');
    });
    expect(currentTenantId()).toBe('');
  });
});
