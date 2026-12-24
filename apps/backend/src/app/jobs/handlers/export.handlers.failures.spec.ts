import type { Readable } from 'stream';
import type * as PgModule from 'pg';
import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EXPORT_FAILED_MESSAGE } from '../../lib/failure-text';
import type * as StatementTimeout from '../../lib/statement-timeout';

/**
 * DB-4: an export whose query is cancelled fails like any other job. The error used to be emitted
 * on a stream nobody listened to, which is an uncaught exception and stops the process.
 *
 * Both limits are short here, and the pool holds one connection: if a failed export kept its
 * connection, the queries after it could not run.
 */
const limits = vi.hoisted(() => ({ shortMs: 1_000, exportMs: 1_000 }));

vi.mock('pg', async (importOriginal) => {
  const actual = await importOriginal<typeof PgModule>();
  class SingleConnectionPool extends actual.Pool {
    constructor(config: PgModule.PoolConfig) {
      super({ ...config, max: 1 });
    }
  }
  return { ...actual, default: { ...actual, Pool: SingleConnectionPool }, Pool: SingleConnectionPool };
});
vi.mock('../../lib/statement-timeout', async (importOriginal) => ({
  ...(await importOriginal<typeof StatementTimeout>()),
  DEFAULT_STATEMENT_TIMEOUT_MS: limits.shortMs,
  get WHOLE_WORKSPACE_STATEMENT_TIMEOUT_MS() {
    return limits.exportMs;
  },
}));

import { BaseRepository } from '../../lib/base.repo';
import { StorageService } from '../../lib/storage.service';
import { STATEMENT_TIMEOUT_MESSAGE, errorMessageOf } from '../../lib/statement-timeout';
import { exportFailureHook, handleExportCsv } from './export.handlers';

const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
/** Enough text that the rows do not all fit in the stream buffers. */
const ROWS = 4_000;
const SLOW_UPLOAD_MS = 2_000;

describe('an export that fails while it is streaming', () => {
  let tenantId: string;
  let userId: string;
  let exportId: string;
  const uncaught: unknown[] = [];
  const onUncaught = (err: unknown): void => {
    uncaught.push(err);
  };

  const runExport = (): Promise<void> =>
    handleExportCsv(
      {
        type: 'export_csv',
        export_id: exportId,
        tenant_id: tenantId,
        user_id: userId,
        entity: 'tags',
        table: 'tags',
        options: {},
        columns: ['name', 'description'],
        file_name: 'tags.csv',
      },
      db,
    );
  /** Storage that stops reading for a while after the first rows, then takes the rest. */
  const uploadSlowly = async (_key: string, stream: Readable): Promise<void> => {
    let paused = false;
    for await (const _chunk of stream) {
      if (paused) continue;
      paused = true;
      await new Promise((resolve) => setTimeout(resolve, SLOW_UPLOAD_MS));
    }
  };
  /** Runs the job until it fails, then does what the worker does when no attempt is left. */
  const failAndGiveUp = async (): Promise<unknown> => {
    const err = await runExport().then(
      () => undefined,
      (reason: unknown) => reason,
    );
    // Another attempt follows, so the Exports tab must not say "Failed" yet.
    expect(await savedExport()).toMatchObject({ status: 'processing', error: null });
    await exportFailureHook.onPermanentFailure({
      cause: 'attempts-exhausted',
      db,
      err,
      errorMsg: errorMessageOf(err),
      jobId: '1',
      payload: { type: 'export_csv', export_id: exportId, tenant_id: tenantId },
      rowMarkedFailed: true,
    });
    return err;
  };
  const savedExport = () =>
    db
      .selectFrom('data_exports')
      .select(['status', 'error', 'row_count'])
      .where('id', '=', exportId)
      .executeTakeFirst();

  beforeEach(async () => {
    uncaught.length = 0;
    process.on('uncaughtException', onUncaught);
    limits.exportMs = limits.shortMs;
    tenantId = rand();
    userId = rand();
    vi.spyOn(StorageService.prototype, 'delete').mockResolvedValue(undefined);
    await db.insertInto('tenants').values({ id: tenantId, name: 'Export failures' }).execute();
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
    await sql`
      insert into tags (tenant_id, name, description, createdby_id, updatedby_id)
      select ${tenantId}, 'tag ' || n, repeat('x', 200), ${userId}, ${userId} from generate_series(1, ${ROWS}::int) n
    `.execute(db);
    const row = await db
      .insertInto('data_exports')
      .values({ tenant_id: tenantId, user_id: userId, entity: 'tags', file_name: 'tags.csv', status: 'pending' })
      .returning('id')
      .executeTakeFirstOrThrow();
    exportId = String(row.id);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    process.off('uncaughtException', onUncaught);
    for (const table of ['user_activity', 'notifications', 'background_jobs', 'data_exports', 'tags', 'authusers']) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('fails the job with a plain message when the query is cancelled', async () => {
    vi.spyOn(StorageService.prototype, 'uploadStream').mockImplementation(uploadSlowly);
    expect(await failAndGiveUp()).toMatchObject({ code: '57014' });
    expect(await savedExport()).toMatchObject({ status: 'failed', error: STATEMENT_TIMEOUT_MESSAGE });
    expect(uncaught).toEqual([]);
  });

  it('counts a slow upload against the long limit, not the ordinary one', async () => {
    limits.exportMs = 20_000;
    vi.spyOn(StorageService.prototype, 'uploadStream').mockImplementation(uploadSlowly);
    await runExport();
    expect(await savedExport()).toMatchObject({ status: 'completed', row_count: ROWS });
  });

  it('closes the query when the upload fails', async () => {
    limits.exportMs = 20_000;
    vi.spyOn(StorageService.prototype, 'uploadStream').mockImplementation(async (_key, stream) => {
      await new Promise((resolve) => stream.once('readable', resolve));
      throw new Error('storage is down');
    });
    expect(await failAndGiveUp()).toMatchObject({ message: 'storage is down' });
    expect(await savedExport()).toMatchObject({ status: 'failed', error: EXPORT_FAILED_MESSAGE });
    expect(uncaught).toEqual([]);
  });

  it('completes on the next attempt', async () => {
    limits.exportMs = 20_000;
    const upload = vi.spyOn(StorageService.prototype, 'uploadStream').mockRejectedValue(new Error('storage is down'));
    await expect(runExport()).rejects.toThrow('storage is down');
    expect(await savedExport()).toMatchObject({ status: 'processing', error: null });
    upload.mockImplementation(async (_key, stream) => {
      for await (const _chunk of stream) void _chunk;
    });
    await runExport();
    expect(await savedExport()).toMatchObject({ status: 'completed', row_count: ROWS });
  });
});
