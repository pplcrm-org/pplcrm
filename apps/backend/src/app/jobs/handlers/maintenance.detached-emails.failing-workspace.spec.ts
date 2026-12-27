import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { purgeUnreferencedFiles } from '../../lib/file-references';
import { scheduleNextRun } from '../../lib/jobs/reschedule';
import { withStatementTimeout } from '../../lib/statement-timeout';
import { StorageService } from '../../lib/storage.service';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../../lib/test-utils/exclusive-db-lock';
import { handlePruneRetention, pruneDetachedEmails } from './maintenance.handlers';

vi.mock('../../lib/jobs/reschedule', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scheduleNextRun: vi.fn(),
}));
vi.mock('../../lib/statement-timeout', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/statement-timeout')>();
  return { ...actual, withStatementTimeout: vi.fn(actual.withStatementTimeout) };
});
vi.mock('../../lib/file-references', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/file-references')>();
  return { ...actual, purgeUnreferencedFiles: vi.fn(actual.purgeUnreferencedFiles) };
});

/**
 * The nightly sweep of detached messages visits every workspace that has some. A workspace whose deletion
 * fails must not keep the workspaces after it from being swept, in this run and in every later one.
 */

// The sweep reads and deletes `emails` rows of the whole table (see maintenance.detached-emails.spec.ts).
useExclusiveDbLock(DB_TEST_LOCKS.BACKGROUND_JOB_QUEUE);

const db = BaseRepository.dbInstance;
// Untyped like the sibling specs: the fixtures set only the columns that the tests are about.
const fixtures: any = db;
const rand = (): string => String(Math.floor(Math.random() * 900_000_000) + 100_000_000);
const LONG_AGO = new Date(Date.now() - 120 * 24 * 60 * 60 * 1000);
/** The number of messages the sweep reads at a time (RETENTION_BATCH). */
const ONE_BATCH = 5000;
const INSERT_CHUNK = 1000;

describe('pruneDetachedEmails when one workspace fails', () => {
  let tenantIds: string[];

  /** A workspace with `count` detached messages that are old enough to be deleted. */
  const addWorkspace = async (count: number): Promise<string> => {
    const tenant_id = rand();
    const userId = rand();
    const by = { tenant_id, createdby_id: userId, updatedby_id: userId };
    await fixtures.insertInto('tenants').values({ id: tenant_id, name: 'Detached' }).execute();
    tenantIds.push(tenant_id);
    await fixtures
      .insertInto('authusers')
      .values({ ...by, id: userId, email: `detached-${userId}@example.com`, password: 'x', first_name: 'Sam' })
      .execute();
    const campaign = await fixtures
      .insertInto('campaigns')
      .values({ ...by, admin_id: userId, name: 'Office', kind: 'office' })
      .returning('id')
      .executeTakeFirstOrThrow();
    for (let start = 0; start < count; start += INSERT_CHUNK) {
      const rows = Array.from({ length: Math.min(INSERT_CHUNK, count - start) }, (_unused, i) => ({
        ...by,
        campaign_id: campaign.id,
        folder_id: '11',
        from_email: 'sender@example.com',
        to_email: 'member@example.com',
        subject: 'Synced message',
        provider_message_id: `ms:${tenant_id}:${start + i}`,
        status: 'open',
        detached_at: LONG_AGO,
      }));
      await fixtures.insertInto('emails').values(rows).execute();
    }
    return tenant_id;
  };

  const messagesLeft = async (tenantId: string): Promise<number> => {
    const row = await db
      .selectFrom('emails')
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .where('tenant_id', '=', tenantId)
      .executeTakeFirstOrThrow();
    return Number(row.count);
  };

  beforeEach(() => {
    tenantIds = [];
    vi.mocked(scheduleNextRun).mockClear();
    vi.spyOn(StorageService.prototype, 'delete').mockResolvedValue(undefined);
  });

  afterEach(async () => {
    const timeouts = await vi.importActual<typeof import('../../lib/statement-timeout')>('../../lib/statement-timeout');
    vi.mocked(withStatementTimeout).mockImplementation(timeouts.withStatementTimeout);
    const files = await vi.importActual<typeof import('../../lib/file-references')>('../../lib/file-references');
    vi.mocked(purgeUnreferencedFiles).mockImplementation(files.purgeUnreferencedFiles);
    vi.restoreAllMocks();
    for (const table of ['emails', 'campaigns', 'authusers'] as const) {
      await db.deleteFrom(table).where('tenant_id', 'in', tenantIds).execute();
    }
    await db.deleteFrom('tenants').where('id', 'in', tenantIds).execute();
  });

  it('sweeps the workspace after one whose deletion failed, also when the failed one fills a whole batch', async () => {
    // Created first, so its messages have the lower ids and fill the first batch on their own.
    const failing = await addWorkspace(ONE_BATCH);
    const other = await addWorkspace(1);

    // The sweep's statements under a time limit are, in order: the reading of a batch, then the deletion
    // for each workspace in it. The second one is therefore the deletion for the first workspace.
    const { withStatementTimeout: actual } =
      await vi.importActual<typeof import('../../lib/statement-timeout')>('../../lib/statement-timeout');
    let calls = 0;
    vi.mocked(withStatementTimeout).mockImplementation((database, timeoutMs, fn) =>
      ++calls === 2 ? Promise.reject(new Error('statement timeout')) : actual(database, timeoutMs, fn),
    );

    const result = await pruneDetachedEmails(db);

    expect(result.failedTenantIds).toEqual([failing]);
    expect(await messagesLeft(other)).toBe(0);
    expect(await messagesLeft(failing)).toBe(ONE_BATCH);
  });

  it('plans the next run and fails the job, naming the workspace, when a workspace failed', async () => {
    const failing = await addWorkspace(1);
    const other = await addWorkspace(1);
    const { purgeUnreferencedFiles: actual } =
      await vi.importActual<typeof import('../../lib/file-references')>('../../lib/file-references');
    vi.mocked(purgeUnreferencedFiles).mockImplementation((database, storage, tenantId, fileIds) =>
      tenantId === failing
        ? Promise.reject(new Error('storage is down'))
        : actual(database, storage, tenantId, fileIds),
    );

    await expect(handlePruneRetention(db)).rejects.toThrow(
      `Pruning detached emails failed for 1 workspace(s): ${failing}`,
    );

    expect(await messagesLeft(other)).toBe(0);
    expect(scheduleNextRun).toHaveBeenCalledTimes(1);
  });
});
