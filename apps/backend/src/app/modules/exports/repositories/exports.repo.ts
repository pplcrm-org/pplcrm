import { ImportsRepo } from '../../imports/repositories/imports.repo';
import { sql, type Transaction } from 'kysely';

import type { QuickBooksExportSettings } from '../../../../../../../libs/common/src';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';

export class ExportsRepo {
  public readonly db = new ImportsRepo().db;

  /** Store a waiting export. Pass the transaction that also queues its job: neither may exist alone. */
  public async create(
    row: {
      tenant_id: string;
      user_id: string;
      entity: string;
      file_name: string;
      columns: string[] | null;
    },
    trx: Transaction<Models>,
  ) {
    return trx
      .insertInto('data_exports')
      .values({
        tenant_id: row.tenant_id,
        user_id: row.user_id,
        entity: row.entity,
        file_name: row.file_name,
        status: 'pending',
        columns: row.columns ? JSON.stringify(row.columns) : null,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  public async createCompleted(row: {
    tenant_id: string;
    user_id: string;
    entity: string;
    file_name: string;
    row_count: number;
  }) {
    return this.db
      .insertInto('data_exports')
      .values({
        tenant_id: row.tenant_id,
        user_id: row.user_id,
        entity: row.entity,
        file_name: row.file_name,
        status: 'completed',
        row_count: row.row_count,
        columns: null,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  /**
   * Set an export's status. Returns whether a row was changed: false when the export was deleted
   * (or never existed), and — for 'completed' — when the row is already 'failed'. The stale recovery
   * in worker.ts fails an export whose job was given up; a job that finishes after that must not turn
   * the row back into a downloadable 'completed' one.
   */
  public async updateStatus(
    id: string,
    tenant_id: string,
    status: 'processing' | 'completed' | 'failed',
    opts?: { rowCount?: number; storageKey?: string; error?: string },
  ): Promise<boolean> {
    let query = this.db
      .updateTable('data_exports')
      .set({
        status,
        row_count: opts?.rowCount ?? null,
        storage_key: opts?.storageKey ?? null,
        error: opts?.error ?? null,
        updated_at: new Date(),
      })
      .where('id', '=', id)
      .where('tenant_id', '=', tenant_id);
    if (status === 'completed') query = query.where('status', '<>', 'failed');
    const result = await query.executeTakeFirst();
    return Number(result.numUpdatedRows) > 0;
  }

  public async list(tenant_id: string) {
    return this.db
      .selectFrom('data_exports')
      .leftJoin('authusers as creator', 'creator.id', 'data_exports.user_id')
      .select([
        'data_exports.id',
        'data_exports.entity',
        'data_exports.file_name',
        'data_exports.status',
        'data_exports.row_count',
        'data_exports.error',
        'data_exports.created_at',
        'data_exports.updated_at',
        'data_exports.user_id',
        'data_exports.storage_key',
        'creator.email as creator_email',
        'creator.first_name as creator_first_name',
        'creator.last_name as creator_last_name',
      ])
      .where('data_exports.tenant_id', '=', tenant_id)
      .orderBy('data_exports.created_at', 'desc')
      .limit(50)
      .execute();
  }

  public async getById(id: string, tenant_id: string) {
    return this.db
      .selectFrom('data_exports')
      .selectAll()
      .where('id', '=', id)
      .where('tenant_id', '=', tenant_id)
      .executeTakeFirst();
  }

  public async delete(id: string, tenant_id: string) {
    return this.db.transaction().execute(async (trx) => {
      // 1. Delete matching pending/processing background job
      await trx
        .deleteFrom('background_jobs')
        .where('tenant_id', '=', tenant_id)
        .where(sql`payload->>'type'`, '=', 'export_csv')
        .where(sql`payload->>'export_id'`, '=', id)
        .execute();

      // 2. Delete export record
      return await trx
        .deleteFrom('data_exports')
        .where('id', '=', id)
        .where('tenant_id', '=', tenant_id)
        .returningAll()
        .executeTakeFirst();
    });
  }

  /** How many of the tenant's exports are waiting or running. */
  public async countPendingOrProcessing(tenant_id: string): Promise<number> {
    const pending = await this.db
      .selectFrom('data_exports')
      .select((eb) => eb.fn.countAll().as('cnt'))
      .where('tenant_id', '=', tenant_id)
      .where('status', 'in', ['pending', 'processing'])
      .executeTakeFirst();
    return Number(pending?.cnt ?? 0);
  }

  /** Queue the job that writes one export to a CSV file. */
  public async enqueueExportCsvJob(
    input: {
      tenant_id: string;
      user_id: string;
      export_id: string;
      entity: string;
      table: string;
      options: unknown;
      columns: string[] | null;
      file_name: string;
      selected_ids: string[] | null;
      quickbooks: QuickBooksExportSettings | null;
    },
    trx: Transaction<Models>,
  ): Promise<void> {
    await trx
      .insertInto('background_jobs')
      .values({
        tenant_id: input.tenant_id,
        queue: 'default',
        status: 'pending',
        payload: JSON.stringify({
          type: 'export_csv',
          export_id: input.export_id,
          tenant_id: input.tenant_id,
          user_id: input.user_id,
          entity: input.entity,
          table: input.table,
          options: input.options,
          columns: input.columns,
          file_name: input.file_name,
          selected_ids: input.selected_ids,
          quickbooks: input.quickbooks,
        }),
        run_at: new Date(),
        max_attempts: 3,
      })
      .execute();
  }
}
