import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { bracketIndexForSubscribers } from '@common';
import { BaseRepository } from '../../lib/base.repo';
import { checkTenantUsage, countEmailableSubscribers, getPlanLimits, queueUsageLimitCheck } from './usage-limits';
import { syncSubscriptionQuantity } from './subscription-sync';
import { subscribeEveryone } from '../../lib/test-utils/subscribe-everyone';

vi.mock('@common', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@common')>();
  return { ...actual, bracketIndexForSubscribers: vi.fn(actual.bracketIndexForSubscribers) };
});

vi.mock('./subscription-sync', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./subscription-sync')>();
  return { ...actual, syncSubscriptionQuantity: vi.fn(actual.syncSubscriptionQuantity) };
});

async function createTestSeed(db: any) {
  const rand = () => String(Math.floor(Math.random() * 100000000) + 1000000);
  const tenantId = rand();
  const userId = rand();
  const householdId = rand();

  await db
    .insertInto('tenants')
    .values({
      id: tenantId,
      name: 'Test Tenant Billing Limits',
      subscription_plan: 'free',
      subscription_status: 'trialing',
    })
    .execute();

  await db
    .insertInto('authusers')
    .values({
      id: userId,
      tenant_id: tenantId,
      email: `admin-${userId}@example.com`,
      password: 'password',
      first_name: 'Test',
      last_name: 'Admin',
      role: 'admin',
      verified: true,
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();

  // Persons requires a household_id (NOT NULL) — a single placeholder household backs every
  // emailable person this suite seeds, mirroring the `placeholder_household_id` pattern used
  // for tenants without campaign-scoped households.
  await db
    .insertInto('households')
    .values({
      id: householdId,
      tenant_id: tenantId,
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();

  await db.updateTable('tenants').set({ admin_id: userId, createdby_id: userId }).where('id', '=', tenantId).execute();

  return { tenantId, userId, householdId };
}

/** Bulk-inserts `count` emailable persons for the tenant — a single multi-row INSERT so tests
 * that need to cross a subscriber bracket boundary stay fast. */
async function insertEmailablePersons(
  db: any,
  tenantId: string,
  userId: string,
  householdId: string,
  count: number,
): Promise<void> {
  const base = Number(tenantId) * 100_000;
  const rows = Array.from({ length: count }, (_, i) => ({
    id: String(base + i + 1),
    tenant_id: tenantId,
    household_id: householdId,
    email: `sub-${tenantId}-${i}@example.com`,
    createdby_id: userId,
    updatedby_id: userId,
  }));
  await db.insertInto('persons').values(rows).execute();
  await subscribeEveryone(db, tenantId, userId);
}

async function cleanTenant(db: any, tenantId: string) {
  await db.updateTable('tenants').set({ admin_id: null, createdby_id: null }).where('id', '=', tenantId).execute();
  await db.deleteFrom('settings').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('persons').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('households').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('emails').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('files').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
}

function findEmailJob(jobs: { payload: unknown }[], match: (subject: string) => boolean) {
  return jobs.find((j) => {
    const p = typeof j.payload === 'string' ? JSON.parse(j.payload) : j.payload;
    return p.type === 'send-transactional-email' && typeof p.subject === 'string' && match(p.subject);
  });
}

describe('Usage Limits System', () => {
  const db = (BaseRepository as any)._db;
  let tenantId: string;
  let userId: string;
  let householdId: string;

  beforeEach(async () => {
    const seed = await createTestSeed(db);
    tenantId = seed.tenantId;
    userId = seed.userId;
    householdId = seed.householdId;
    vi.mocked(bracketIndexForSubscribers).mockClear();
    vi.mocked(syncSubscriptionQuantity).mockClear();
  });

  afterEach(async () => {
    await cleanTenant(db, tenantId);
  });

  describe('getPlanLimits — bracket-aware', () => {
    it('resolves Grassroots limits at quantity 1 vs 2', () => {
      const g1 = getPlanLimits('grassroots', 1);
      expect(g1.subscribers).toBe(1_000);
      expect(g1.emails).toBe(6_000); // 6x on Grassroots
      expect(g1.price).toBe('$29/month');

      const g2 = getPlanLimits('grassroots', 2);
      expect(g2.subscribers).toBe(2_500);
      expect(g2.emails).toBe(15_000);
      expect(g2.price).toBe('$49/month');

      // Seats/storage are flat per tier, independent of quantity.
      expect(g2.seats).toBe(g1.seats);
      expect(g2.storageBytes).toBe(g1.storageBytes);
    });

    it('resolves the Movement piecewise step change across quantity 7 -> 8', () => {
      const m7 = getPlanLimits('movement', 7);
      expect(m7.subscribers).toBe(25_000);
      expect(m7.price).toBe('$269/month');

      const m8 = getPlanLimits('movement', 8);
      expect(m8.subscribers).toBe(50_000);
      expect(m8.price).toBe('$399/month');
      expect(m8.seats).toBe(Number.POSITIVE_INFINITY); // unlimited seats
    });

    it('applies the Free plan 2x email multiplier (vs 6x/8x on paid tiers)', () => {
      const free = getPlanLimits('free');
      expect(free.subscribers).toBe(1_000);
      expect(free.emails).toBe(2_000);
    });

    it('resolves the retired "representative" legacy alias to movement', () => {
      expect(getPlanLimits('representative', 1)).toEqual(getPlanLimits('movement', 1));
    });

    it('reports unlimited/custom for enterprise (no pricing ladder)', () => {
      const ent = getPlanLimits('enterprise', 1);
      expect(ent.price).toBe('Custom');
      expect(ent.subscribers).toBe(Number.POSITIVE_INFINITY);
      expect(ent.emails).toBe(Number.POSITIVE_INFINITY);
    });

    it('formats the annual price (10× monthly) on the year interval, with caps unchanged', () => {
      const g1 = getPlanLimits('grassroots', 1, 'year');
      expect(g1.price).toBe('$290/year');
      expect(g1.subscribers).toBe(1_000);
      expect(g1.emails).toBe(6_000); // email caps stay monthly regardless of billing interval

      expect(getPlanLimits('movement', 8, 'year').price).toBe('$3990/year');
      expect(getPlanLimits('free', 1, 'year').price).toBe('$0/month');
    });
  });

  it('triggers a storage capacity alert when uploaded files exceed the plan quota', async () => {
    const quota = getPlanLimits('free').storageBytes;
    await db
      .insertInto('files')
      .values({
        tenant_id: tenantId,
        filename: 'huge.zip',
        size_bytes: quota,
        storage_key: `uploads/${tenantId}/huge.zip`,
      })
      .execute();

    await checkTenantUsage(tenantId, db);

    const jobs = await db.selectFrom('background_jobs').selectAll().where('tenant_id', '=', tenantId).execute();
    expect(
      jobs.find((j: any) => {
        const p = typeof j.payload === 'string' ? JSON.parse(j.payload) : j.payload;
        return p.type === 'send-transactional-email' && p.text?.includes('file storage');
      }),
    ).toBeDefined();
  });

  it('should trigger alert at 90% and 100% capacity and reset flag on reduction', async () => {
    // Test via the user-seats resource: the Free plan seat limit is 2. The seed already holds
    // one seat (the admin), so add a second user to reach exactly 2 seats = 100% capacity.
    const secondUserId = String(Math.floor(Math.random() * 100000000) + 1000000);
    await db
      .insertInto('authusers')
      .values({
        id: secondUserId,
        tenant_id: tenantId,
        email: `member-${secondUserId}@example.com`,
        password: 'password',
        first_name: 'Second',
        last_name: 'Member',
        role: 'user',
        verified: true,
        createdby_id: secondUserId,
        updatedby_id: secondUserId,
      })
      .execute();

    await checkTenantUsage(tenantId, db);

    // With 2 seats, we are at 100% of the Free seats limit (limit: 2).
    // Let's verify that a background job to alert is enqueued
    const jobs = await db.selectFrom('background_jobs').selectAll().where('tenant_id', '=', tenantId).execute();

    // Since we are at 100% capacity, we should have enqueued a transactional email job
    expect(jobs.length).toBeGreaterThan(0);
    const emailJob = jobs.find((j: any) => {
      const p = typeof j.payload === 'string' ? JSON.parse(j.payload) : j.payload;
      return p.type === 'send-transactional-email' && p.subject === "You've reached your limit of 2 team members";
    });
    expect(emailJob).toBeDefined();

    // Verify warning status is saved in settings
    const settingsRow = await db
      .selectFrom('settings')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('key', '=', 'billing.limit_alerts_sent')
      .executeTakeFirst();
    expect(settingsRow).toBeDefined();
    const settingsVal = typeof settingsRow.value === 'string' ? JSON.parse(settingsRow.value) : settingsRow.value;
    expect(settingsVal.seats_100).toBe(true);

    // 2. Now let's change plan to grassroots, which has a seats limit of 3.
    // Since 2 seats < 90% of 3 seats (90% of 3 is 2.7), it should reset the flags!
    await db.updateTable('tenants').set({ subscription_plan: 'grassroots' }).where('id', '=', tenantId).execute();

    // Run check again
    await checkTenantUsage(tenantId, db);

    // Verify flags are reset in settings
    const updatedSettingsRow = await db
      .selectFrom('settings')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('key', '=', 'billing.limit_alerts_sent')
      .executeTakeFirst();
    const updatedSettingsVal =
      typeof updatedSettingsRow.value === 'string' ? JSON.parse(updatedSettingsRow.value) : updatedSettingsRow.value;
    expect(updatedSettingsVal.seats_100).toBe(false);
    expect(updatedSettingsVal.seats_90).toBe(false);
  });

  it('should successfully enqueue check job', async () => {
    await queueUsageLimitCheck(tenantId, db);
    const jobs = await db.selectFrom('background_jobs').selectAll().where('tenant_id', '=', tenantId).execute();
    expect(jobs.length).toBe(1);
    const p = typeof jobs[0].payload === 'string' ? JSON.parse(jobs[0].payload) : jobs[0].payload;
    expect(p.type).toBe('check_usage_limits');
  });

  describe('countEmailableSubscribers', () => {
    it('counts persons with a usable, non-suppressed, non-DNC email', async () => {
      await insertEmailablePersons(db, tenantId, userId, householdId, 3);
      const count = await countEmailableSubscribers(tenantId, db);
      expect(count).toBe(3);
    });
  });

  describe('adjust-then-notify bracket sync (purchasable plans only)', () => {
    it('sends a bracket-up email once (dedup) and syncs the Stripe quantity when the list crosses into a higher bracket', async () => {
      await db
        .updateTable('tenants')
        .set({ subscription_plan: 'grassroots', subscription_quantity: 1 })
        .where('id', '=', tenantId)
        .execute();
      // Grassroots bracket 1 tops out at 1,000 — cross it.
      await insertEmailablePersons(db, tenantId, userId, householdId, 1_001);

      await checkTenantUsage(tenantId, db);

      expect(vi.mocked(syncSubscriptionQuantity)).toHaveBeenCalledWith(tenantId, 2);

      const jobsAfterFirst = await db
        .selectFrom('background_jobs')
        .selectAll()
        .where('tenant_id', '=', tenantId)
        .execute();
      const bracketUpEmail = findEmailJob(jobsAfterFirst, (s) => s.includes('price is now'));
      expect(bracketUpEmail).toBeDefined();
      // One email about it: "you've reached your limit" too would be about a limit that was just raised.
      expect(findEmailJob(jobsAfterFirst, (s) => s.includes('reached your limit'))).toBeUndefined();

      // Real (non-mocked-implementation) syncSubscriptionQuantity ran in mock mode and wrote
      // subscription_quantity = 2, so a second check converges (billed === target) and must not
      // resend the email or call sync again.
      await checkTenantUsage(tenantId, db);
      expect(vi.mocked(syncSubscriptionQuantity)).toHaveBeenCalledTimes(1);

      const jobsAfterSecond = await db
        .selectFrom('background_jobs')
        .selectAll()
        .where('tenant_id', '=', tenantId)
        .execute();
      const bracketUpEmailsCount = jobsAfterSecond.filter((j: any) => {
        const p = typeof j.payload === 'string' ? JSON.parse(j.payload) : j.payload;
        return p.type === 'send-transactional-email' && p.subject?.includes('price is now');
      }).length;
      expect(bracketUpEmailsCount).toBe(1);
    });

    // money2-4: the email says the difference has been charged.
    it('sends no bracket email and saves no flag when Stripe has no subscription to change', async () => {
      await db
        .updateTable('tenants')
        .set({ subscription_plan: 'grassroots', subscription_status: 'active', subscription_quantity: 1 })
        .where('id', '=', tenantId)
        .execute();
      vi.mocked(bracketIndexForSubscribers).mockImplementationOnce(() => 2);
      vi.mocked(syncSubscriptionQuantity).mockResolvedValueOnce(false);
      await checkTenantUsage(tenantId, db);
      // The same for a list past the top bracket.
      vi.mocked(bracketIndexForSubscribers).mockImplementationOnce(() => null);
      vi.mocked(syncSubscriptionQuantity).mockResolvedValueOnce(false);
      await checkTenantUsage(tenantId, db);

      expect(vi.mocked(syncSubscriptionQuantity)).toHaveBeenCalledTimes(2);
      const jobs = await db.selectFrom('background_jobs').selectAll().where('tenant_id', '=', tenantId).execute();
      expect(findEmailJob(jobs, (s) => s.includes('price is now') || s.includes('outgrown'))).toBeUndefined();
      const flags = await db
        .selectFrom('settings')
        .select('value')
        .where('tenant_id', '=', tenantId)
        .where('key', '=', 'billing.limit_alerts_sent')
        .executeTakeFirst();
      expect(JSON.stringify(flags?.value ?? {})).not.toContain('bracket_');
    });

    it('still sends the top-bracket notice when the billed quantity is already at the maximum', async () => {
      await db
        .updateTable('tenants')
        .set({ subscription_plan: 'grassroots', subscription_quantity: 10 })
        .where('id', '=', tenantId)
        .execute();
      vi.mocked(bracketIndexForSubscribers).mockImplementationOnce(() => null);

      await checkTenantUsage(tenantId, db);

      expect(vi.mocked(syncSubscriptionQuantity)).not.toHaveBeenCalled();
      const jobs = await db.selectFrom('background_jobs').selectAll().where('tenant_id', '=', tenantId).execute();
      expect(findEmailJob(jobs, (s) => s.includes('outgrown'))).toBeDefined();
    });

    it('does not raise the bracket while the last payment is failing', async () => {
      await db
        .updateTable('tenants')
        .set({ subscription_plan: 'grassroots', subscription_status: 'past_due', subscription_quantity: 1 })
        .where('id', '=', tenantId)
        .execute();
      await insertEmailablePersons(db, tenantId, userId, householdId, 1_001);

      await checkTenantUsage(tenantId, db);

      expect(vi.mocked(syncSubscriptionQuantity)).not.toHaveBeenCalled();
    });

    it('sends an "outgrown this tier" alert and clamps the sync quantity when the list exceeds the tier max', async () => {
      await db
        .updateTable('tenants')
        .set({ subscription_plan: 'grassroots', subscription_quantity: 5 })
        .where('id', '=', tenantId)
        .execute();
      // Simulate "over the tier max" without seeding 100,000+ rows — the count itself is not
      // under test here, `bracketIndexForSubscribers` boundary values are covered in
      // libs/common/src/lib/billing/plans.spec.ts.
      vi.mocked(bracketIndexForSubscribers).mockImplementationOnce(() => null);

      await checkTenantUsage(tenantId, db);

      expect(vi.mocked(syncSubscriptionQuantity)).toHaveBeenCalledWith(tenantId, 10); // maxQuantity('grassroots')
      const jobs = await db.selectFrom('background_jobs').selectAll().where('tenant_id', '=', tenantId).execute();
      const maxEmail = findEmailJob(jobs, (s) => s.includes('outgrown'));
      expect(maxEmail).toBeDefined();

      // Second run — dedup flag suppresses a repeat email; the real sync already clamped
      // subscription_quantity to 10 in mock mode, so a re-clamp doesn't fire again either.
      vi.mocked(bracketIndexForSubscribers).mockImplementationOnce(() => null);
      await checkTenantUsage(tenantId, db);
      expect(vi.mocked(syncSubscriptionQuantity)).toHaveBeenCalledTimes(1);
      const jobsAfterSecond = await db
        .selectFrom('background_jobs')
        .selectAll()
        .where('tenant_id', '=', tenantId)
        .execute();
      const maxEmailsCount = jobsAfterSecond.filter((j: any) => {
        const p = typeof j.payload === 'string' ? JSON.parse(j.payload) : j.payload;
        return p.type === 'send-transactional-email' && p.subject?.includes('outgrown');
      }).length;
      expect(maxEmailsCount).toBe(1);
    });

    it('does not sync mid-cycle when the emailable count drops below the billed bracket', async () => {
      await db
        .updateTable('tenants')
        .set({ subscription_plan: 'grassroots', subscription_quantity: 3 })
        .where('id', '=', tenantId)
        .execute();
      vi.mocked(bracketIndexForSubscribers).mockImplementationOnce(() => 1); // below billed quantity 3

      await checkTenantUsage(tenantId, db);

      expect(vi.mocked(syncSubscriptionQuantity)).not.toHaveBeenCalled();
    });

    it('free tenants over their subscriber cap get the existing soft 90/100% alerts only — no Stripe sync', async () => {
      await insertEmailablePersons(db, tenantId, userId, householdId, 1_001); // Free's cap is 1,000

      await checkTenantUsage(tenantId, db);

      const jobs = await db.selectFrom('background_jobs').selectAll().where('tenant_id', '=', tenantId).execute();
      const subscriberAlert = jobs.find((j: any) => {
        const p = typeof j.payload === 'string' ? JSON.parse(j.payload) : j.payload;
        return p.type === 'send-transactional-email' && p.text?.includes('email subscribers');
      });
      expect(subscriberAlert).toBeDefined();
      expect(vi.mocked(syncSubscriptionQuantity)).not.toHaveBeenCalled();
    });
  });

  describe('who gets the emails, and how often', () => {
    const LIMIT_90 = 'close to your limit';
    const LIMIT_100 = 'reached your limit';
    const BRACKET_UP = 'price is now';
    const BRACKET_TOP = 'outgrown the';

    /** Addresses of the queued emails whose subject contains `subject`. */
    const recipients = async (subject: string): Promise<string[]> => {
      const jobs = await db.selectFrom('background_jobs').selectAll().where('tenant_id', '=', tenantId).execute();
      return jobs
        .map((j: any) => (typeof j.payload === 'string' ? JSON.parse(j.payload) : j.payload))
        .filter((p: any) => p.type === 'send-transactional-email' && p.subject?.includes(subject))
        .map((p: any) => String(p.to))
        .sort();
    };
    const savedFlags = async (): Promise<Record<string, boolean>> => {
      const row = await db
        .selectFrom('settings')
        .select('value')
        .where('tenant_id', '=', tenantId)
        .where('key', '=', 'billing.limit_alerts_sent')
        .executeTakeFirst();
      if (!row) return {};
      return typeof row.value === 'string' ? JSON.parse(row.value) : row.value;
    };
    const addUser = async (role: string, extras: Record<string, unknown> = {}): Promise<string> => {
      const id = String(Math.floor(Math.random() * 100000000) + 1000000);
      const email = `${role}-${id}@example.com`;
      await db
        .insertInto('authusers')
        .values({
          id,
          tenant_id: tenantId,
          email,
          password: 'password',
          first_name: 'Extra',
          last_name: 'User',
          role,
          verified: true,
          createdby_id: userId,
          updatedby_id: userId,
          ...extras,
        })
        .execute();
      return email;
    };
    const setPlan = async (quantity: number): Promise<void> => {
      await db
        .updateTable('tenants')
        .set({ subscription_plan: 'grassroots', subscription_quantity: quantity })
        .where('id', '=', tenantId)
        .execute();
    };
    /** Files that fill the given share of the plan's storage. */
    const fillStorage = async (share: number): Promise<void> => {
      const size = Math.ceil(getPlanLimits('grassroots').storageBytes * share);
      await db
        .insertInto('files')
        .values({
          tenant_id: tenantId,
          filename: 'big.zip',
          size_bytes: size,
          storage_key: `uploads/${tenantId}/big.zip`,
        })
        .execute();
    };

    let ownerEmail: string;
    beforeEach(async () => {
      ownerEmail = `admin-${userId}@example.com`;
      await db.updateTable('authusers').set({ role: 'owner' }).where('id', '=', userId).execute();
    });

    it('emails a workspace that has only an owner at 90% and at 100% of a limit', async () => {
      await setPlan(1);
      await fillStorage(0.95);
      await checkTenantUsage(tenantId, db);
      expect(await recipients(LIMIT_90)).toEqual([ownerEmail]);

      await fillStorage(0.05);
      await checkTenantUsage(tenantId, db);
      expect(await recipients(LIMIT_100)).toEqual([ownerEmail]);
    });

    it('emails the owner when the price bracket goes up, and when the top one is passed', async () => {
      await setPlan(1);
      vi.mocked(bracketIndexForSubscribers).mockImplementationOnce(() => 2);
      await checkTenantUsage(tenantId, db);
      expect(await recipients(BRACKET_UP)).toEqual([ownerEmail]);

      vi.mocked(bracketIndexForSubscribers).mockImplementationOnce(() => null);
      await checkTenantUsage(tenantId, db);
      expect(await recipients(BRACKET_TOP)).toEqual([ownerEmail]);
    });

    it('emails each owner and admin once, and no other role or deactivated owner', async () => {
      const adminEmail = await addUser('admin');
      await addUser('user');
      await addUser('owner', { deactivated_at: new Date() });
      await setPlan(1);
      vi.mocked(bracketIndexForSubscribers).mockImplementationOnce(() => 2);
      await checkTenantUsage(tenantId, db);
      expect(await recipients(BRACKET_UP)).toEqual([adminEmail, ownerEmail].sort());
    });

    it.each([
      ['a higher bracket', BRACKET_UP, 2],
      ['the top bracket', BRACKET_TOP, null],
    ] as const)('%s: says nothing until Stripe accepts the change, then says it once', async (_, subject, target) => {
      await setPlan(1);
      await fillStorage(0.95);
      vi.mocked(bracketIndexForSubscribers).mockImplementationOnce(() => target);
      vi.mocked(syncSubscriptionQuantity).mockRejectedValueOnce(new Error('stripe down'));

      await expect(checkTenantUsage(tenantId, db)).rejects.toThrow('stripe down');
      expect(await recipients(subject)).toEqual([]);
      expect(await recipients(LIMIT_90)).toEqual([ownerEmail]);
      expect(await savedFlags()).toMatchObject({ storage_90: true });

      vi.mocked(bracketIndexForSubscribers).mockImplementationOnce(() => target);
      await checkTenantUsage(tenantId, db);
      expect(await recipients(subject)).toEqual([ownerEmail]);
      expect(await recipients(LIMIT_90)).toEqual([ownerEmail]);
    });
  });
});
