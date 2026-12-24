import type { Selectable, Transaction } from 'kysely';

import { fileOpenableBy, type FileReader } from '../../../lib/file-access';
import { BaseRepository } from '../../../lib/base.repo';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';

/** The id and content type of an uploaded screenshot. */
export type ScreenshotFileRow = Pick<Selectable<Models['files']>, 'id' | 'mime_type'>;

export class BugReportsRepo extends BaseRepository<'bug_reports'> {
  constructor() {
    super('bug_reports');
  }

  /** The id and content type of one uploaded file in the tenant. */
  public findScreenshotFile(input: {
    tenant_id: string;
    file_id: string;
    reader: FileReader;
  }): Promise<ScreenshotFileRow | undefined> {
    return this.db
      .selectFrom('files')
      .select(['id', 'mime_type'])
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.file_id)
      .where((eb) => fileOpenableBy(eb, input.reader))
      .executeTakeFirst();
  }

  /**
   * Mark an uploaded file as belonging to a bug report, inside the report's transaction. A file that
   * already belongs to a record keeps its owner: an upload with the same contents as a stored file is
   * answered with that file, and a newsletter finds its attachments by the owner on the row. The report
   * itself finds the screenshot through `bug_reports.screenshot_file_id`.
   */
  public async attachScreenshotToReport(
    input: { tenant_id: string; file_id: string; bug_report_id: string },
    trx: Transaction<Models>,
  ): Promise<void> {
    await trx
      .updateTable('files')
      .set({ entity_type: 'bug_report', entity_id: input.bug_report_id })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.file_id)
      .where('entity_type', 'is', null)
      .execute();
  }

  /** Queue the email that tells operations about a bug report, inside the report's transaction. */
  public async enqueueReportEmailJob(
    input: { tenant_id: string; bug_report_id: string },
    trx: Transaction<Models>,
  ): Promise<void> {
    await trx
      .insertInto('background_jobs')
      .values({
        tenant_id: input.tenant_id,
        queue: 'default',
        status: 'pending',
        payload: JSON.stringify({
          type: 'send-bug-report-email',
          bugReportId: input.bug_report_id,
          tenant_id: input.tenant_id,
        }),
        run_at: new Date(),
        max_attempts: 5,
      })
      .execute();
  }
}
