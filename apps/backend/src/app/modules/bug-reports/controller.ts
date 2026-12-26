import type { IAuthKeyPayload, AddBugReportType } from '../../../../../../libs/common/src';

import { BaseController } from '../../lib/base.controller';
import { BadRequestError, ForbiddenError } from '../../errors/app-errors';
import { currentFileReader } from '../../lib/file-access';
import { checkRateLimit } from '../../lib/rate-limiter';
import { BugReportsRepo } from './repositories/bug-reports.repo';

const REPORTS_PER_HOUR = 5;
const RATE_WINDOW_MS = 60 * 60 * 1000;

export class BugReportsController extends BaseController<'bug_reports', BugReportsRepo> {
  constructor() {
    super(new BugReportsRepo());
  }

  /**
   * Store the report and enqueue the ops email in one transaction (transactional outbox) —
   * the email job carries only the report id; the handler composes the message and pulls the
   * screenshot from storage. Fire-and-forget: the caller only gets the reference id back.
   */
  public async report(auth: IAuthKeyPayload, input: AddBugReportType): Promise<{ id: string }> {
    checkRateLimit(`bug-report:${auth.tenant_id}:${auth.user_id}`, REPORTS_PER_HOUR, RATE_WINDOW_MS);

    if (input.screenshot_file_id) {
      // Attaching gives a workspace file an owner, and a Viewer may not change the workspace's records.
      if (auth.role === 'viewer') {
        throw new ForbiddenError('Viewers cannot attach a screenshot. Remove it and try again.');
      }
      const file = await this.getRepo().findScreenshotFile({
        tenant_id: auth.tenant_id,
        file_id: input.screenshot_file_id,
        reader: currentFileReader(auth),
      });
      if (!file) {
        throw new BadRequestError('We couldn’t find the screenshot. Remove it and try again.');
      }
      if (!file.mime_type?.startsWith('image/')) {
        throw new BadRequestError('The screenshot must be an image.');
      }
    }

    const report = await this.getRepo()
      .transaction()
      .execute(async (trx) => {
        const row = await this.getRepo().add(
          {
            row: {
              tenant_id: auth.tenant_id,
              created_by: auth.user_id,
              description: input.description,
              page_url: input.page_url ?? null,
              user_agent: input.user_agent ?? null,
              viewport: input.viewport ?? null,
              screenshot_file_id: input.screenshot_file_id ?? null,
            },
          },
          trx,
        );

        if (input.screenshot_file_id) {
          await this.getRepo().attachScreenshotToReport(
            { tenant_id: auth.tenant_id, file_id: input.screenshot_file_id, bug_report_id: String(row.id) },
            trx,
          );
        }

        await this.getRepo().enqueueReportEmailJob({ tenant_id: auth.tenant_id, bug_report_id: String(row.id) }, trx);

        return row;
      });

    return { id: String(report.id) };
  }
}
