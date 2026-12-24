import type { Transaction } from 'kysely';

import { BaseRepository } from '../../../lib/base.repo';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';

/** The queries the activity controller runs itself. The activity log's own reads and writes are in lib/user-activity.repo. */
export class ActivityRepo extends BaseRepository<'user_activity'> {
  constructor() {
    super('user_activity');
  }

  /** The id of every workspace. */
  public findAllTenantIds(): Promise<{ id: string }[]> {
    return this.db.selectFrom('tenants').select(['id']).execute();
  }

  /** Delete one workspace's activity rows created before `before`, inside the caller's transaction. */
  public async deleteCreatedBefore(
    input: { tenant_id: string; before: Date },
    trx: Transaction<Models>,
  ): Promise<void> {
    await trx
      .deleteFrom('user_activity')
      .where('tenant_id', '=', input.tenant_id)
      .where('created_at', '<', input.before)
      .execute();
  }

  /** Queue the job that writes the activity log to a CSV file. */
  public async enqueueActivityExportJob(
    input: {
      tenant_id: string;
      user_id: string;
      export_id: string;
      options: unknown;
      columns: string[];
      file_name: string;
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
          entity: 'user_activity',
          table: 'user_activity',
          options: input.options,
          columns: input.columns,
          file_name: input.file_name,
        }),
        run_at: new Date(),
        max_attempts: 3,
      })
      .execute();
  }
}
