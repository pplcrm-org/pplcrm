import type * as PgModule from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * DB-4: the operations that may need more than the default minute ask for it. Before every
 * statement the driver reports the limit that statement will really run under, so each test checks
 * the statement itself and not only that a helper was called.
 */
const driver = vi.hoisted(() => ({ recording: false, ran: [] as { text: string; limit: string }[] }));

vi.mock('pg', async (importOriginal) => {
  const actual = await importOriginal<typeof PgModule>();
  const patched = new WeakSet<object>();
  class ObservedPool extends actual.Pool {
    constructor(config?: PgModule.PoolConfig) {
      super(config);
      const connect = this.connect.bind(this) as () => Promise<PgModule.PoolClient>;
      (this as any).connect = async (): Promise<PgModule.PoolClient> => {
        const client = await connect();
        if (patched.has(client)) return client;
        patched.add(client);
        const query = client.query.bind(client) as (...args: any[]) => any;
        (client as any).query = (...args: any[]): unknown => {
          if (driver.recording) {
            // A plain string, or the cursor object a streamed query uses.
            const text = typeof args[0] === 'string' ? args[0] : String(args[0]?.text);
            // Queued on the same client, so it answers just before the statement itself runs.
            void query('show statement_timeout').then(
              (res: { rows: { statement_timeout: string }[] }) =>
                driver.ran.push({ text, limit: String(res.rows[0]?.statement_timeout) }),
              () => undefined, // the transaction is already aborted
            );
          }
          return query(...args);
        };
        return client;
      };
    }
  }
  return { ...actual, default: { ...actual, Pool: ObservedPool }, Pool: ObservedPool };
});

import type { IAuthKeyPayload } from '@common';
import { BoundariesController } from '../modules/boundaries/controller';
import { CampaignsController } from '../modules/campaigns/controller';
import { computeDashboardSnapshot } from '../modules/dashboard/dashboard-stats.service';
import { EmailIngesterService } from '../modules/emails/services/email-ingester.service';
import { ImportsController } from '../modules/imports/controller';
import { ListsController } from '../modules/lists/controller';
import { DuplicateMaintenanceService } from '../modules/persons/services/duplicate-maintenance.service';
import { BaseRepository } from './base.repo';
import { performScheduledDeletions } from '../jobs/handlers/deletions.handlers';
import { handleExportCsv } from '../jobs/handlers/export.handlers';
import { handlePruneRetention } from '../jobs/handlers/maintenance.handlers';
import { TransactionalEmailService } from './mail/transactional-mail.service';
import { StorageService } from './storage.service';
import { DB_TEST_LOCKS, useExclusiveDbLock } from './test-utils/exclusive-db-lock';

// The retention sweep deletes from the whole job queue by age.
useExclusiveDbLock(DB_TEST_LOCKS.BACKGROUND_JOB_QUEUE);
useExclusiveDbLock(DB_TEST_LOCKS.SCHEDULED_DELETIONS);

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
const DEFAULT = '1min';
const LONG = '10min';
const WHOLE_WORKSPACE = '50min';

describe('operations with a longer statement limit (DB-4)', () => {
  const db = (BaseRepository as any)._db;
  let tenantId: string;
  let userId: string;
  let campaignId: string;
  let auth: IAuthKeyPayload;
  let by: { createdby_id: string; updatedby_id: string };

  /** The limits the recorded statements matching `match` ran under, without repeats. */
  const limitsOf = (match: (text: string) => boolean): string[] => [
    ...new Set(driver.ran.filter((s) => match(s.text.trim())).map((s) => s.limit)),
  ];
  /** Records while `work` runs; the result looks statements up by how they start. */
  const recordLimits = async (work: () => Promise<unknown>): Promise<(prefix: string) => string[]> => {
    driver.ran = [];
    driver.recording = true;
    try {
      await work();
    } finally {
      driver.recording = false;
    }
    return (prefix) => limitsOf((text) => text.startsWith(prefix));
  };

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    campaignId = rand();
    by = { createdby_id: userId, updatedby_id: userId };
    auth = { tenant_id: tenantId, user_id: userId, name: 'T U', session_id: 'sess', role: 'owner' };
    vi.spyOn(StorageService.prototype, 'delete').mockResolvedValue(undefined);
    vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined);
    vi.spyOn(StorageService.prototype, 'uploadStream').mockImplementation(async (_key, stream) => {
      for await (const _chunk of stream) void _chunk;
    });
    await db.insertInto('tenants').values({ id: tenantId, name: 'Limits' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `t-${userId}@example.com`,
        password: 'x',
        first_name: 'T',
        last_name: 'U',
        role: 'owner',
        verified: true,
        ...by,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ id: campaignId, tenant_id: tenantId, admin_id: userId, name: 'C', kind: 'office', ...by })
      .execute();
  });

  afterEach(async () => {
    driver.recording = false;
    vi.restoreAllMocks();
    for (const table of [
      'background_jobs',
      'notifications',
      'user_activity',
      'data_exports',
      'data_imports',
      'boundary_sets',
      'lists',
      'campaigns',
      'authusers',
    ]) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('rebuilds duplicates', async () => {
    const limits = await recordLimits(() => new DuplicateMaintenanceService().recomputeAllDuplicates(tenantId));
    expect(limits('select "email" as "email_lower"')).toEqual([LONG]);
    expect(limits('delete from "potential_duplicates"')).toEqual([LONG]);
  });

  const exportCsv = async (table: string, options: object): Promise<(prefix: string) => string[]> => {
    const row = await db
      .insertInto('data_exports')
      .values({ tenant_id: tenantId, user_id: userId, entity: table, file_name: 'x.csv', status: 'pending' })
      .returning('id')
      .executeTakeFirstOrThrow();
    return recordLimits(() =>
      handleExportCsv(
        {
          type: 'export_csv',
          export_id: String(row.id),
          tenant_id: tenantId,
          user_id: userId,
          entity: table,
          table,
          options,
          columns: null,
          file_name: 'x.csv',
        },
        db,
      ),
    );
  };

  it('streams an unfiltered export', async () => {
    const limits = await exportCsv('tags', {});
    expect(limitsOf((text) => text.includes('from "tags"'))).toEqual([WHOLE_WORKSPACE]);
    expect(limits('update "data_exports"')).toEqual([DEFAULT]);
  });

  it('reads a filtered export in batches', async () => {
    for (const table of ['persons', 'households', 'companies', 'tags', 'tasks', 'lists', 'teams', 'authusers']) {
      await exportCsv(table, { searchStr: 'zzz' });
      // The first read of the table is the grid query that picks the matching rows.
      const first = driver.ran.find((s) => s.text.includes(`from "${table}"`));
      expect({ table, limit: first?.limit }).toEqual({ table, limit: LONG });
    }
  });

  it('refreshes a smart list', async () => {
    for (const [object, table] of [
      ['people', 'persons'],
      ['households', 'households'],
    ] as const) {
      const list = await db
        .insertInto('lists')
        .values({
          tenant_id: tenantId,
          campaign_id: campaignId,
          name: `Smart ${object}`,
          object,
          is_dynamic: true,
          definition: JSON.stringify({ searchStr: 'zzz' }),
          ...by,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const limits = await recordLimits(() =>
        new ListsController().executeListRefresh(tenantId, String(list.id), userId),
      );
      expect(limitsOf((text) => text.includes(`from "${table}"`) && /like/i.test(text))).toEqual([LONG]);
      expect(limits(`delete from "map_lists_${table}"`)).toEqual([LONG]);
    }
  });

  it('undoes an import', async () => {
    const row = await db
      .insertInto('data_imports')
      .values({ tenant_id: tenantId, file_name: 'x.csv', source: 'persons', status: 'completed', ...by })
      .returning('id')
      .executeTakeFirstOrThrow();
    const limits = await recordLimits(() =>
      new ImportsController().deleteImport({ id: String(row.id), deletePeople: true, deleteHouseholds: true }, auth),
    );
    expect(limits('delete from "persons"')).toEqual([LONG]);
    expect(limits('delete from "data_imports"')).toEqual([LONG]);
  });

  it('deletes a whole workspace', async () => {
    await db
      .updateTable('tenants')
      .set({ deletion_scheduled_at: new Date(Date.now() - 1000) })
      .where('id', '=', tenantId)
      .execute();
    const limits = await recordLimits(() => performScheduledDeletions(db));
    expect(limits('delete from "persons"')).toEqual([WHOLE_WORKSPACE]);
    expect(limits('delete from "tenants"')).toEqual([WHOLE_WORKSPACE]);
  });

  it('prunes old rows', async () => {
    const limits = await recordLimits(() => handlePruneRetention(db));
    expect(limits('DELETE FROM')).toEqual([LONG]);
    expect(limits('SELECT e.id, e.tenant_id')).toEqual([LONG]);
  });

  it('computes dashboard statistics, carries a campaign over, deletes a map and purges an inbox', async () => {
    const stats = await recordLimits(() => computeDashboardSnapshot(db, tenantId));
    expect(stats('SELECT')).toEqual([LONG]);
    expect(stats('WITH arrived')).toEqual([LONG]);

    const target = await db
      .insertInto('campaigns')
      .values({ tenant_id: tenantId, admin_id: userId, name: 'E', kind: 'election', ...by })
      .returning('id')
      .executeTakeFirstOrThrow();
    const carried = await recordLimits(() =>
      new CampaignsController().carryOver(
        {
          source_campaign_id: campaignId,
          target_campaign_id: String(target.id),
          copy_support: true,
          copy_subscriptions: true,
        },
        auth,
      ),
    );
    expect(carried('INSERT INTO campaign_person_facts')).toEqual([LONG]);

    const set = await db
      .insertInto('boundary_sets')
      .values({
        tenant_id: tenantId,
        slug: 'wards',
        label: 'Wards',
        jurisdiction: 'ca_municipal',
        role: 'seat_area',
        source: 'drawn',
        createdby_id: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const removed = await recordLimits(() => new BoundariesController().deleteSet(auth, String(set.id)));
    expect(removed('delete from "boundary_sets"')).toEqual([LONG]);

    await db
      .insertInto('emails')
      .values({ tenant_id: tenantId, campaign_id: campaignId, folder_id: '11', provider_message_id: 'ms:1', ...by })
      .execute();
    const purged = await recordLimits(() =>
      new EmailIngesterService(db, 'ms').removeAllLocalEmails(tenantId, campaignId),
    );
    expect(purged('delete from "emails"')).toEqual([LONG]);
  });
});
