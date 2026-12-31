import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BaseRepository } from '../../lib/base.repo';
import { StorageService } from '../../lib/storage.service';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../../lib/test-utils/exclusive-db-lock';
import type * as StatementTimeout from '../../lib/statement-timeout';
import { executeJob } from '../job-handlers';
import { performScheduledDeletions, TENANT_SCOPED_TABLES } from './deletions.handlers';

useExclusiveDbLock(DB_TEST_LOCKS.SCHEDULED_DELETIONS);

// The Stripe client is replaced so the tests control and observe the cancellation. `vi.hoisted`
// because vi.mock factories run before module-level consts.
const { subscriptionsCancel, subscriptionsList, sessionsList, sessionsExpire, wipeHook } = vi.hoisted(() => ({
  subscriptionsCancel: vi.fn(),
  subscriptionsList: vi.fn(),
  sessionsList: vi.fn(),
  sessionsExpire: vi.fn(),
  /** Runs inside the wipe transaction after the wipe; throwing from it rolls the wipe back. */
  wipeHook: { afterWipe: null as null | ((trx: unknown) => Promise<void>) },
}));

vi.mock('../../lib/stripe-platform-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/stripe-platform-client')>()),
  isMockMode: false,
  getStripe: () => ({
    subscriptions: { cancel: subscriptionsCancel, list: subscriptionsList },
    checkout: { sessions: { list: sessionsList, expire: sessionsExpire } },
  }),
}));

vi.mock('../../lib/statement-timeout', async (importOriginal) => {
  const actual = await importOriginal<typeof StatementTimeout>();
  return {
    ...actual,
    withStatementTimeout: (async (db, ms, fn) =>
      actual.withStatementTimeout(db, ms, async (trx) => {
        const result = await fn(trx);
        if (wipeHook.afterWipe) await wipeHook.afterWipe(trx);
        return result;
      })) as typeof actual.withStatementTimeout,
  };
});

/**
 * Run and remove the clean-up jobs that the wipe of `tenantId` stored (J1:BG-2). Returns the message of
 * each job that failed; the worker would try those again (deletions.queued-cleanup.spec.ts).
 */
async function runCleanupJobs(tenantId: string): Promise<string[]> {
  const db = BaseRepository.dbInstance;
  const jobs = await db
    .deleteFrom('background_jobs')
    .where('tenant_id', 'is', null)
    .where(sql<boolean>`payload->>'wiped_tenant_id' = ${tenantId}`)
    .returning(['id', 'payload'])
    .execute();
  const errors: string[] = [];
  for (const job of jobs) {
    await executeJob(job.payload, db, String(job.id)).catch((err: Error) => errors.push(err.message));
  }
  return errors;
}

/**
 * Guard against the 2026-07-24 regression: a tenant-scoped table left out of the wipe list holds a
 * NO-ACTION FK into a row the wipe deletes, aborting the whole delete transaction (and, before the
 * per-tenant isolation fix, the entire deletion cron) — or, with no FK at all, silently survives the
 * wipe and orphans PII. This test fails the moment a new `tenant_id` table is added without being
 * wired into the wipe — pointing whoever added it at TENANT_SCOPED_TABLES.
 *
 * The table inventory is derived from the FULL migration chain, not just schema.sql: the baseline
 * plus every dated migration's up() in filename (= run) order, honoring DROP TABLE. Parsing only
 * schema.sql is exactly how `newsletter_templates` (created by a dated migration) slipped through
 * and kept aborting tenant wipes.
 *
 * The 2026-07-26 pre-ship re-squash folded every dated migration into schema.sql, so the chain is
 * currently baseline-only and the loop below is a no-op. Keep it: the next dated migration that
 * adds a tenant_id table must be picked up, and that is the exact case this guard exists for.
 */
describe('tenant deletion completeness', () => {
  // Identity tables handled explicitly in the identity block of wipeTenant, plus `tenants` itself.
  const EXPLICITLY_HANDLED = new Set(['authusers', 'profiles', 'sessions', 'passkeys', 'tenants']);

  const MIGRATIONS_DIR = join(__dirname, '../../_migrations');

  const CREATE_TABLE = /CREATE TABLE (?:IF NOT EXISTS )?(?:public\.)?(\w+)\s*\(([\s\S]*?)\n\s*\)/g;
  const DROP_TABLE = /DROP TABLE (?:IF EXISTS )?(?:public\.)?(\w+)/g;

  /** Applies one SQL source's CREATE/DROP TABLE statements to the running inventory. */
  function applySource(source: string, tenantTables: Set<string>): void {
    for (const m of source.matchAll(CREATE_TABLE)) {
      const [, name, body] = m;
      if (/\btenant_id\b/.test(body)) tenantTables.add(name);
    }
    for (const m of source.matchAll(DROP_TABLE)) {
      tenantTables.delete(m[1]);
    }
  }

  /** Every tenant_id table that exists after the full migration chain has run. */
  function liveTenantScopedTables(): Set<string> {
    const tenantTables = new Set<string>();

    // The baseline (0001_baseline.ts executes schema.sql) runs first.
    applySource(readFileSync(join(MIGRATIONS_DIR, 'schema.sql'), 'utf8'), tenantTables);

    // Then each dated migration, in filename order (= Kysely run order). Only the up() section
    // counts — down() bodies contain DROP TABLEs that never run in a forward-only prod history.
    const migrationFiles = readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.ts') && f !== '0001_baseline.ts')
      .sort();
    for (const file of migrationFiles) {
      const content = readFileSync(join(MIGRATIONS_DIR, file), 'utf8');
      const upSection = content.split(/export\s+async\s+function\s+down\b/)[0];
      applySource(upSection, tenantTables);
    }

    return tenantTables;
  }

  const live = liveTenantScopedTables();

  it('derives a sane inventory (sanity check that the parser is not silently broken)', () => {
    // A parser regression that stops matching CREATE TABLE would empty the inventory and turn the
    // completeness assertion into a vacuous pass — pin a few tables that can never leave.
    expect(live.has('persons')).toBe(true); // long-standing baseline table
    expect(live.has('bug_reports')).toBe(true); // added by a dated migration, now folded into the baseline
    expect(live.has('newsletter_templates')).toBe(true); // the table the old parser missed
    expect(live.has('newsletter_schedules')).toBe(false); // created then dropped pre-squash — must not reappear
  });

  it('honors DROP TABLE when walking dated migrations on top of the baseline', () => {
    // The re-squash left no dated migrations, so the create-then-drop path above no longer
    // exercises anything. Pin the parser behaviour directly instead — a table a future migration
    // drops must leave the inventory, or a stale entry fails the TENANT_SCOPED_TABLES check.
    const tables = new Set<string>();
    applySource('CREATE TABLE public.temp_thing (\n  tenant_id bigint NOT NULL\n)', tables);
    expect(tables.has('temp_thing')).toBe(true);
    applySource('DROP TABLE IF EXISTS public.temp_thing', tables);
    expect(tables.has('temp_thing')).toBe(false);
  });

  it('covers every live tenant_id table (minus the explicitly-handled identity tables)', () => {
    const covered = new Set<string>([...TENANT_SCOPED_TABLES, ...EXPLICITLY_HANDLED]);
    const missing = [...live].filter((t) => !covered.has(t)).sort();
    expect(missing, `tenant-scoped tables not wiped on tenant deletion: ${missing.join(', ')}`).toEqual([]);
  });

  it('lists no table that does not exist or is an identity table', () => {
    const stray = TENANT_SCOPED_TABLES.filter((t) => !live.has(t) || EXPLICITLY_HANDLED.has(t)).sort();
    expect(stray, `stale/incorrect entries in TENANT_SCOPED_TABLES: ${stray.join(', ')}`).toEqual([]);
  });

  it('has no duplicate entries', () => {
    expect(TENANT_SCOPED_TABLES.length).toBe(new Set(TENANT_SCOPED_TABLES).size);
  });
});

describe('scheduled user deletion (tombstone)', () => {
  const db = BaseRepository.dbInstance;
  const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

  let tenantId: string;
  let userId: string;

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    await db.insertInto('tenants').values({ id: tenantId, name: 'Tombstone Test' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `tomb-${userId}@example.com`,
        password: 'hash',
        first_name: 'Trish',
        last_name: 'Leaving',
        role: 'user',
        verified: true,
        two_factor_enabled: true,
        two_factor_code: '123456',
        deletion_scheduled_at: new Date(Date.now() - 1000),
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await db.insertInto('profiles').values({ id: rand(), tenant_id: tenantId, auth_id: userId }).execute();
    await db
      .insertInto('sessions')
      .values({ id: rand(), session_id: `sess-${userId}`, user_id: userId, tenant_id: tenantId, ip_address: '::1' })
      .execute();
    await db
      .insertInto('passkeys')
      .values({
        user_id: userId,
        tenant_id: tenantId,
        credential_id: `cred-${userId}`,
        public_key: 'pk',
        device_type: 'singleDevice',
      })
      .execute();
    // Authored content — the NO ACTION FK that made the old hard delete 23503 forever.
    await db
      .insertInto('tags')
      .values({ tenant_id: tenantId, name: `authored-${userId}`, createdby_id: userId, updatedby_id: userId })
      .execute();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.deleteFrom('tags').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('passkeys').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('sessions').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('profiles').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('tombstones an expired user who authored content, and a re-run is a no-op', async () => {
    await performScheduledDeletions(db);

    const row = await db.selectFrom('authusers').selectAll().where('id', '=', userId).executeTakeFirstOrThrow();
    expect(row.deleted_at).not.toBeNull();
    expect(row.email).toBe(`deleted-${userId}@deleted.invalid`);
    expect(row.first_name).toBe('Deleted user');
    expect(row.last_name).toBe('');
    expect(row.password).toBe('');
    expect(row.verified).toBe(false);
    expect(row.two_factor_enabled).toBe(false);
    expect(row.two_factor_code).toBeNull();
    // Cleared so the daily cron never re-selects this user (the old infinite-retry loop).
    expect(row.deletion_scheduled_at).toBeNull();
    expect(row.deactivated_at).not.toBeNull();

    // Personal satellites are gone; authored content stays with the tenant.
    for (const [table, column] of [
      ['profiles', 'auth_id'],
      ['sessions', 'user_id'],
      ['passkeys', 'user_id'],
    ] as const) {
      const rows = await db.selectFrom(table).select('id').where(column, '=', userId).execute();
      expect(rows, `${table} not cleared`).toHaveLength(0);
    }
    const tags = await db.selectFrom('tags').select('createdby_id').where('tenant_id', '=', tenantId).execute();
    expect(tags).toHaveLength(1);
    expect(String(tags[0]?.createdby_id)).toBe(userId);

    // Second run: nothing left to select (deletion_scheduled_at null + deleted_at set), no throw.
    const before = row.updated_at;
    await performScheduledDeletions(db);
    const after = await db.selectFrom('authusers').select('updated_at').where('id', '=', userId).executeTakeFirst();
    expect(after?.updated_at).toEqual(before);
  });

  it('rethrows per-user failures so the job can go failed and reach the ops digest', async () => {
    // Force the per-user transaction to blow up — the loop must swallow it per-user (other
    // deletions continue) but the run as a whole must FAIL, not complete silently.
    vi.spyOn(db, 'transaction').mockImplementationOnce(() => {
      throw new Error('boom');
    });

    await expect(performScheduledDeletions(db)).rejects.toThrow(`Scheduled deletions failed for: user ${userId}`);

    // The user was not tombstoned and is still scheduled — the next (retried) run picks them up.
    const row = await db.selectFrom('authusers').selectAll().where('id', '=', userId).executeTakeFirstOrThrow();
    expect(row.deleted_at).toBeNull();
    expect(row.deletion_scheduled_at).not.toBeNull();
  });
});

describe('scheduled tenant deletion — Stripe cancellation ordering', () => {
  const db = BaseRepository.dbInstance;
  const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
  const subscriptionId = 'sub_ordering_test';

  let tenantId: string;

  beforeEach(async () => {
    tenantId = rand();
    await db
      .insertInto('tenants')
      .values({
        id: tenantId,
        name: 'Stripe Ordering Test',
        stripe_subscription_id: subscriptionId,
        deletion_scheduled_at: new Date(Date.now() - 1000),
      })
      .execute();
    subscriptionsCancel.mockReset().mockResolvedValue({});
  });

  afterEach(async () => {
    wipeHook.afterWipe = null;
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('cancels the Stripe subscription only after the wipe has committed, using the id read before it', async () => {
    let tenantExistedAtCancelTime: boolean | undefined;
    subscriptionsCancel.mockImplementation(async (id: string) => {
      if (id !== subscriptionId) return {};
      const row = await db.selectFrom('tenants').select('id').where('id', '=', tenantId).executeTakeFirst();
      tenantExistedAtCancelTime = row !== undefined;
      return {};
    });

    await performScheduledDeletions(db);
    expect(await runCleanupJobs(tenantId)).toEqual([]);

    expect(subscriptionsCancel).toHaveBeenCalledWith(subscriptionId);
    expect(tenantExistedAtCancelTime).toBe(false);
  });

  it('keeps the subscription when the wipe rolls back, so the surviving workspace is still billed normally', async () => {
    wipeHook.afterWipe = async (trx) => {
      const stillThere = await (trx as typeof db)
        .selectFrom('tenants')
        .select('id')
        .where('id', '=', tenantId)
        .executeTakeFirst();
      // Only this test's tenant is rolled back; other spec files' scheduled tenants are untouched.
      if (stillThere === undefined) throw new Error('forced wipe rollback');
    };

    await expect(performScheduledDeletions(db)).rejects.toThrow(`tenant ${tenantId}`);

    const row = await db.selectFrom('tenants').select('id').where('id', '=', tenantId).executeTakeFirst();
    expect(row).toBeDefined();
    await runCleanupJobs(tenantId);
    expect(subscriptionsCancel).not.toHaveBeenCalledWith(subscriptionId);
  });

  it('reports a failed cancellation with both ids, after the wipe went ahead', async () => {
    subscriptionsCancel.mockImplementation(async (id: string) => {
      if (id === subscriptionId) throw new Error('Stripe outage');
      return {};
    });

    await performScheduledDeletions(db);

    const after = await db.selectFrom('tenants').select('id').where('id', '=', tenantId).executeTakeFirst();
    expect(after).toBeUndefined();
    const errors = await runCleanupJobs(tenantId);
    expect(errors).toHaveLength(1);
    for (const id of [tenantId, subscriptionId]) expect(errors[0]).toContain(id);
  });
});

// Bug sweep mail2-1: the wipe removed the pledges but left their Stripe subscriptions charging donors.
describe("scheduled tenant deletion — donors' monthly gifts", () => {
  const db = BaseRepository.dbInstance;
  const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
  const onAccount = { stripeAccount: 'acct_wiped' };

  /** Stripe's list calls return an object that is iterated across every page. */
  async function* pages<T>(...items: T[]): AsyncGenerator<T> {
    for (const item of items) yield await Promise.resolve(item);
  }

  let tenantId: string;
  let ids: { active: string; pastDue: string; cancelled: string; mock: string };
  const cancelledIds = (): unknown[] => subscriptionsCancel.mock.calls.map(([id]) => id);

  beforeEach(async () => {
    tenantId = rand();
    const userId = rand();
    const campaignId = rand();
    ids = {
      active: `sub_active_${tenantId}`,
      pastDue: `sub_past_due_${tenantId}`,
      cancelled: `sub_cancelled_${tenantId}`,
      mock: `sub_mock_${tenantId}`,
    };
    await db
      .insertInto('tenants')
      .values({ id: tenantId, name: 'Monthly Gift Wipe', deletion_scheduled_at: new Date(Date.now() - 1000) })
      .execute();
    const audit = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
    await db
      .insertInto('authusers')
      .values({
        ...audit,
        id: userId,
        email: `gift-wipe-${userId}@example.com`,
        password: 'x',
        first_name: 'Gift',
        last_name: 'Editor',
        role: 'user',
        verified: true,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ ...audit, id: campaignId, admin_id: userId, name: 'Office' })
      .execute();
    await db
      .insertInto('settings')
      .values({ ...audit, key: 'donations.stripe_account_id', value: JSON.stringify(onAccount.stripeAccount) })
      .execute();
    await db
      .insertInto('donation_pledges')
      .values(
        [
          { status: 'active', stripe_subscription_id: ids.active },
          { status: 'past_due', stripe_subscription_id: ids.pastDue },
          { status: 'cancelled', stripe_subscription_id: ids.cancelled },
          { status: 'active', stripe_subscription_id: ids.mock },
        ].map((pledge) => ({ ...audit, ...pledge, campaign_id: campaignId, monthly_amount: 1000 })),
      )
      .execute();

    subscriptionsCancel.mockReset().mockResolvedValue({});
    subscriptionsList.mockReset().mockImplementation(() => pages());
    sessionsList.mockReset().mockImplementation(() => pages());
    sessionsExpire.mockReset().mockResolvedValue({});
  });

  afterEach(async () => {
    wipeHook.afterWipe = null;
    await db.deleteFrom('donation_pledges').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('settings').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('cancels every gift Stripe can still charge, on the connected account, after the wipe', async () => {
    const tenantExistedAtCancel: boolean[] = [];
    subscriptionsCancel.mockImplementation(async () => {
      const row = await db.selectFrom('tenants').select('id').where('id', '=', tenantId).executeTakeFirst();
      tenantExistedAtCancel.push(row !== undefined);
      return {};
    });

    await performScheduledDeletions(db);
    expect(await runCleanupJobs(tenantId)).toEqual([]);

    expect(subscriptionsCancel).toHaveBeenCalledWith(ids.active, {}, onAccount);
    expect(subscriptionsCancel).toHaveBeenCalledWith(ids.pastDue, {}, onAccount);
    expect(cancelledIds()).toHaveLength(2);
    expect(tenantExistedAtCancel).toEqual([false, false]);
  });

  it('closes open monthly checkouts and cancels gifts that only Stripe knows about', async () => {
    sessionsList.mockImplementation(() =>
      pages({ id: 'cs_monthly', mode: 'subscription' }, { id: 'cs_once', mode: 'payment' }),
    );
    subscriptionsList.mockImplementation(() =>
      pages(
        { id: 'sub_just_started', status: 'active', metadata: { tenantId } },
        { id: ids.active, status: 'active', metadata: { tenantId } },
        { id: 'sub_expired', status: 'incomplete_expired', metadata: { tenantId } },
        { id: 'sub_not_ours', status: 'active', metadata: {} },
      ),
    );

    await performScheduledDeletions(db);
    expect(await runCleanupJobs(tenantId)).toEqual([]);

    expect(sessionsExpire.mock.calls).toEqual([['cs_monthly', {}, onAccount]]);
    expect([...new Set(cancelledIds())].sort()).toEqual([ids.active, ids.pastDue, 'sub_just_started'].sort());
  });

  it('reports a failed cancellation and still cancels the others; an already cancelled gift is no failure', async () => {
    subscriptionsList.mockImplementation(() => pages({ id: 'sub_gone', status: 'active', metadata: { tenantId } }));
    subscriptionsCancel.mockImplementation((id: string) => {
      if (id === ids.active) return Promise.reject(new Error('Stripe outage'));
      if (id === 'sub_gone') return Promise.reject(new Error('No such subscription: sub_gone'));
      return Promise.resolve({});
    });

    await performScheduledDeletions(db);
    const errors = await runCleanupJobs(tenantId);

    expect(cancelledIds()).toEqual(expect.arrayContaining([ids.active, ids.pastDue, 'sub_gone']));
    expect(errors).toHaveLength(1);
    for (const id of [tenantId, 'acct_wiped', ids.active]) expect(errors[0]).toContain(id);
  });

  it('still cancels the stored gifts when Stripe cannot list, and reports the failed check', async () => {
    subscriptionsList.mockImplementation(() => {
      throw new Error('Stripe outage');
    });

    await performScheduledDeletions(db);
    const errors = await runCleanupJobs(tenantId);

    expect(cancelledIds().sort()).toEqual([ids.active, ids.pastDue].sort());
    expect(errors).toHaveLength(1);
    for (const id of [tenantId, 'acct_wiped']) expect(errors[0]).toContain(id);
  });

  it('cancels nothing when the wipe rolls back', async () => {
    wipeHook.afterWipe = () => Promise.reject(new Error('forced wipe rollback'));

    await expect(performScheduledDeletions(db)).rejects.toThrow(`tenant ${tenantId}`);
    await runCleanupJobs(tenantId);

    expect(subscriptionsCancel).not.toHaveBeenCalled();
    expect(sessionsExpire).not.toHaveBeenCalled();
  });
});

describe('scheduled tenant deletion — every blob the workspace owns', () => {
  const db = BaseRepository.dbInstance;
  const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

  it('deletes uploads, avatars, receipts, email bodies and attachments, exports and imports, and skips keys it does not own', async () => {
    const tenantId = rand();
    const otherTenantId = rand();
    const userId = rand();
    const campaignId = rand();
    await db
      .insertInto('tenants')
      .values({ id: tenantId, name: 'Blob Wipe Test', deletion_scheduled_at: new Date(Date.now() - 1000) })
      .execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `blob-${userId}@example.com`,
        password: 'x',
        first_name: 'Blob',
        last_name: 'Owner',
        role: 'user',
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
        name: 'Office',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();

    const owned = {
      upload: `uploads/${tenantId}/${rand()}_doc.pdf`,
      avatar: `avatars/${tenantId}/${userId}/${rand()}.png`,
      receipt: `receipts/${tenantId}/${rand()}.pdf`,
      attachment: `emails/attachments/${rand()}_invoice.pdf`,
      body: `emails/bodies/${rand()}.html`,
      exportCsv: `exports/${tenantId}/${rand()}.csv`,
      importSource: `imports/source/${tenantId}/${rand()}.csv`,
      importPayload: `imports/payloads/${tenantId}/${rand()}.json`,
    };
    const notOwned = [`uploads/${otherTenantId}/${rand()}_stray.png`, `catalog/boundaries/${rand()}.geojson`];

    for (const key of [owned.upload, owned.avatar, owned.receipt, owned.attachment, ...notOwned]) {
      await db
        .insertInto('files')
        .values({
          tenant_id: tenantId,
          filename: 'f',
          mime_type: 'application/octet-stream',
          size_bytes: 1,
          storage_key: key,
        })
        .execute();
    }
    const email = await db
      .insertInto('emails')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        folder_id: '11',
        from_email: 'voter@example.com',
        to_email: `blob-${userId}@example.com`,
        subject: 'Hello',
        status: 'open',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .insertInto('email_bodies')
      .values({
        tenant_id: tenantId,
        email_id: email.id,
        storage_key: owned.body,
        body_text: 'hello',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await db
      .insertInto('data_exports')
      .values({
        tenant_id: tenantId,
        user_id: userId,
        entity: 'tags',
        file_name: 'tags.csv',
        status: 'completed',
        storage_key: owned.exportCsv,
      })
      .execute();
    await db
      .insertInto('data_imports')
      .values({
        tenant_id: tenantId,
        file_name: 'people.csv',
        source_file_key: owned.importSource,
        metadata: JSON.stringify({ storage_key: owned.importPayload }),
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();

    const deleteBlob = vi.spyOn(StorageService.prototype, 'delete').mockResolvedValue(undefined);
    vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined);

    try {
      await performScheduledDeletions(db);
      expect(await runCleanupJobs(tenantId)).toEqual([]);

      const deleted = deleteBlob.mock.calls.map(([key]) => key);
      for (const key of Object.values(owned)) expect(deleted).toContain(key);
      for (const key of notOwned) expect(deleted).not.toContain(key);
      const tenantRow = await db.selectFrom('tenants').select('id').where('id', '=', tenantId).executeTakeFirst();
      expect(tenantRow).toBeUndefined();
    } finally {
      vi.restoreAllMocks();
      await db.updateTable('tenants').set({ admin_id: null, createdby_id: null }).where('id', '=', tenantId).execute();
      for (const table of [
        'data_imports',
        'data_exports',
        'email_bodies',
        'emails',
        'files',
        'campaigns',
        'authusers',
      ] as const) {
        await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
      }
      await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
    }
  });
});

// F-6. The teams module refuses such a lead; a row that has one must still not stop the deletion.
describe('scheduled tenant deletion — a team of another workspace led by one of its users', () => {
  const db = BaseRepository.dbInstance;
  const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
  const due = { tenantId: rand(), userId: rand() };
  const other = { tenantId: rand(), userId: rand() };

  afterEach(async () => {
    for (const { tenantId } of [other, due]) {
      await db.deleteFrom('teams').where('tenant_id', '=', tenantId).execute();
      await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
      await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
    }
  });

  it('deletes the workspace, and only takes the lead from that team', async () => {
    for (const { tenantId, userId } of [due, other]) {
      await db
        .insertInto('tenants')
        .values({
          id: tenantId,
          name: 'Team lead test',
          deletion_scheduled_at: tenantId === due.tenantId ? new Date(Date.now() - 1000) : null,
        })
        .execute();
      await db
        .insertInto('authusers')
        .values({
          id: userId,
          tenant_id: tenantId,
          email: `${userId}@example.com`,
          password: 'x',
          first_name: 'L',
          createdby_id: userId,
          updatedby_id: userId,
        })
        .execute();
    }
    const by = { tenant_id: other.tenantId, createdby_id: other.userId, updatedby_id: other.userId };
    await db
      .insertInto('teams')
      .values([
        { ...by, name: 'Led from outside', team_lead_user_id: due.userId },
        { ...by, name: 'Led from inside', team_lead_user_id: other.userId },
      ])
      .execute();

    await performScheduledDeletions(db);
    await runCleanupJobs(due.tenantId);

    expect(await db.selectFrom('tenants').select('id').where('id', '=', due.tenantId).execute()).toEqual([]);
    const teams = await db
      .selectFrom('teams')
      .select(['name', 'team_lead_user_id'])
      .where('tenant_id', '=', other.tenantId)
      .orderBy('name')
      .execute();
    expect(teams.map((team) => [team.name, team.team_lead_user_id && String(team.team_lead_user_id)])).toEqual([
      ['Led from inside', other.userId],
      ['Led from outside', null],
    ]);
  });
});

describe('scheduled tenant deletion — newsletter image blobs', () => {
  const db = BaseRepository.dbInstance;
  const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

  it('deletes the image rows and their blobs, so "delete means deleted" holds for public images', async () => {
    const tenantId = rand();
    await db
      .insertInto('tenants')
      .values({ id: tenantId, name: 'Image Wipe Test', deletion_scheduled_at: new Date(Date.now() - 1000) })
      .execute();
    const storageKey = `uploads/${tenantId}/${rand()}_img.png`;
    const file = await db
      .insertInto('files')
      .values({
        tenant_id: tenantId,
        filename: 'img.png',
        mime_type: 'image/png',
        size_bytes: 10,
        storage_key: storageKey,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .insertInto('newsletter_images')
      .values({
        tenant_id: tenantId,
        public_id: `${rand()}${rand()}abcdef`.slice(0, 22),
        file_id: file.id,
        content_type: 'image/png',
        size_bytes: 10,
        first_sent_at: new Date(),
      })
      .execute();
    const deleteBlob = vi.spyOn(StorageService.prototype, 'delete').mockResolvedValue(undefined);

    try {
      await performScheduledDeletions(db);
      expect(await runCleanupJobs(tenantId)).toEqual([]);

      expect(deleteBlob).toHaveBeenCalledWith(storageKey);
      const rows = await db.selectFrom('newsletter_images').select('id').where('tenant_id', '=', tenantId).execute();
      expect(rows).toHaveLength(0);
    } finally {
      deleteBlob.mockRestore();
      await db.deleteFrom('newsletter_images').where('tenant_id', '=', tenantId).execute();
      await db.deleteFrom('files').where('tenant_id', '=', tenantId).execute();
      await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
    }
  });
});
