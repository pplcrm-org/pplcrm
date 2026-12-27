import { TRPCError } from '@trpc/server';
import { BaseController } from '../../lib/base.controller';
import { LONG_STATEMENT_TIMEOUT_MS, withStatementTimeout } from '../../lib/statement-timeout';
import { UserActivityRepo } from '../../lib/user-activity.repo';
import { logger } from '../../logger';
import type {
  ExportCsvInputType,
  ExportCsvResponseType,
  getAllOptionsType,
  IAuthKeyPayload,
  InteractionType,
} from '../../../../../../libs/common/src';
import { ExportsRepo } from '../exports/repositories/exports.repo';
import { assertMayReadHistory } from './activity-access';
import { ActivityRelatedRecordsRepo, type SurveyRef } from './repositories/activity-related-records.repo';
import { ActivityRepo } from './repositories/activity.repo';

/** The phone result behind a log entry about a door survey; undefined for every other entry. */
function surveyRef(metadata: unknown): SurveyRef | undefined {
  if (typeof metadata !== 'object' || metadata === null) return undefined;
  if (!('op_id' in metadata) || typeof metadata.op_id !== 'string') return undefined;
  if (!('turf_id' in metadata) || typeof metadata.turf_id !== 'string') return undefined;
  return { op_id: metadata.op_id, turf_id: metadata.turf_id };
}

export class ActivityController extends BaseController<'user_activity', UserActivityRepo> {
  private readonly activityRepo = new ActivityRepo();
  private readonly relatedRecords = new ActivityRelatedRecordsRepo();

  constructor() {
    super(new UserActivityRepo());
  }

  public async getFeed(auth: IAuthKeyPayload, options?: getAllOptionsType) {
    return this.getRepo().getAllWithUser(auth.tenant_id, options || {});
  }

  public async getActivities(
    tenant_id: string,
    entity: string,
    entityId: string,
    options?: { startRow?: number; endRow?: number },
  ) {
    await assertMayReadHistory(this.getRepo().db, { tenant_id, entity, entityId });
    const page = await this.getRepo().getForEntity(tenant_id, entity, entityId, options);

    // A door survey's note and issues stay on the knock, not in the log: people and households are
    // shared between campaigns, and the read below leaves out what another campaign's volunteers wrote.
    const answers = await this.relatedRecords.getSurveyAnswersByOp({
      tenant_id,
      surveys: page.rows.flatMap((row) => surveyRef(row.metadata) ?? []),
    });
    const rows = page.rows.map((row) => ({
      ...row,
      door_survey: answers.get(surveyRef(row.metadata)?.op_id ?? '') ?? null,
    }));
    return { ...page, rows };
  }

  /**
   * Record a human-authored interaction (call / door knock / note / meeting)
   * against a record. Writes a single `user_activity` row attributed to the
   * signed-in user; the free-text note + occurrence time ride in `metadata`.
   */
  public async logInteraction(
    auth: IAuthKeyPayload,
    input: { entity: string; entityId: string; type: InteractionType; note?: string; occurredAt?: Date },
  ): Promise<void> {
    await assertMayReadHistory(this.getRepo().db, {
      tenant_id: auth.tenant_id,
      entity: input.entity,
      entityId: input.entityId,
    });
    await this.getRepo().log({
      tenant_id: auth.tenant_id,
      user_id: auth.user_id,
      activity: input.type,
      entity: input.entity,
      entity_id: input.entityId,
      metadata: {
        note: input.note?.trim() || null,
        occurred_at: (input.occurredAt ?? new Date()).toISOString(),
      },
    });
  }

  // The Activity log page promises "the last 90 days" to every user, so retention is a
  // flat 90 days for all tenants (was 7 free / 28 paid) to keep that copy honest.
  public static readonly ACTIVITY_RETENTION_DAYS = 90;

  /**
   * One workspace's failure does not stop the others: it is logged and the run carries on. Once every
   * workspace has been tried, this throws if any failed, so the job is retried and, once the attempts
   * are used up, marked failed for the ops watchdog to report. A retry is safe: a workspace that was
   * cleaned has nothing old left.
   */
  public async deleteOldActivities(): Promise<void> {
    const tenants = await this.activityRepo.findAllTenantIds();

    const thresholdDate = new Date(Date.now() - ActivityController.ACTIVITY_RETENTION_DAYS * 24 * 60 * 60 * 1000);

    const failedTenantIds: string[] = [];
    for (const tenant of tenants) {
      const tenantId = String(tenant.id);
      try {
        await withStatementTimeout(this.getRepo().db, LONG_STATEMENT_TIMEOUT_MS, (trx) =>
          this.activityRepo.deleteCreatedBefore({ tenant_id: tenant.id, before: thresholdDate }, trx),
        );
      } catch (err) {
        logger.error({ err, tenantId }, 'Deleting old activity failed for one workspace; continuing');
        failedTenantIds.push(tenantId);
      }
    }
    if (failedTenantIds.length > 0) {
      throw new Error(
        `Deleting old activity failed for ${failedTenantIds.length} workspace(s): ${failedTenantIds.join(', ')}`,
      );
    }
  }

  public override async exportCsv(
    input: ExportCsvInputType & { tenant_id: string },
    auth?: IAuthKeyPayload,
  ): Promise<ExportCsvResponseType> {
    if (!auth) {
      throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Authentication required' });
    }

    const options: NonNullable<getAllOptionsType> = input?.options ?? {};
    // Remove pagination options to export all matching records
    const { startRow: _startRow, endRow: _endRow, ...restOptions } = options;

    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const ts = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
    const fileName = input?.fileName?.trim() || `activity-feed-export-${ts}.csv`;
    const columns = input?.columns || [
      'id',
      'created_at',
      'user',
      'email',
      'activity',
      'entity',
      'entity_id',
      'quantity',
      'metadata',
    ];

    const exportsRepo = new ExportsRepo();
    const owner = { tenant_id: auth.tenant_id, user_id: auth.user_id, file_name: fileName, columns };
    await exportsRepo.db.transaction().execute(async (trx) => {
      const record = await exportsRepo.create({ ...owner, entity: 'user_activity' }, trx);
      await this.activityRepo.enqueueActivityExportJob(
        { ...owner, export_id: String(record.id), options: restOptions },
        trx,
      );
    });

    return {
      status: 'processing',
    };
  }
}
