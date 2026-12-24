import type { Selectable, Transaction } from 'kysely';
import { sql } from 'kysely';

import { BaseRepository } from '../../../lib/base.repo';
import { knockNotUndone } from '../../../lib/undone-knock';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { turfInCallersCampaign } from '../../canvassing/lib/turf-pin';

type DataImportRow = Selectable<Models['data_imports']>;

/**
 * The households module's reads and writes on tables it does not own (tenants, turf_knocks,
 * background_jobs, data_imports, campaigns). They live here, and not in the owning modules'
 * repositories, so that the households controller builds no query itself. The methods
 * inherited from BaseRepository are not used.
 */
export class HouseholdRelatedRecordsRepo extends BaseRepository<'background_jobs'> {
  constructor() {
    super('background_jobs');
  }

  /** The workspace's placeholder household (the one with no real address). */
  public async findPlaceholderHousehold(
    tenantId: string,
  ): Promise<Pick<Selectable<Models['tenants']>, 'placeholder_household_id'> | undefined> {
    return this.db
      .selectFrom('tenants')
      .select('placeholder_household_id')
      .where('id', '=', tenantId)
      .executeTakeFirst();
  }

  /** The most recent canvass visit to one household, within the caller's campaign. An undone result is no visit. */
  public async findLastKnock(
    tenantId: string,
    householdId: string,
  ): Promise<Pick<Selectable<Models['turf_knocks']>, 'knocked_at' | 'canvasser_name' | 'outcome'> | undefined> {
    return (
      this.db
        .selectFrom('turf_knocks')
        .select(['knocked_at', 'canvasser_name', 'outcome'])
        .where('tenant_id', '=', tenantId)
        .where('household_id', '=', householdId)
        // The household is shared by every campaign, but the visit belongs to one (§15).
        .where(turfInCallersCampaign(tenantId, 'turf_id'))
        .where(knockNotUndone('turf_knocks'))
        .orderBy('knocked_at', 'desc')
        .limit(1)
        .executeTakeFirst()
    );
  }

  /** The newest "recompute address fingerprints" job of the workspace. */
  public async findLatestFingerprintJob(
    tenantId: string,
  ): Promise<Pick<Selectable<Models['background_jobs']>, 'created_at'> | undefined> {
    return this.db
      .selectFrom('background_jobs')
      .select(['created_at'])
      .where('tenant_id', '=', tenantId)
      .where(sql`payload->>'type'`, '=', 'recompute_address_fingerprints')
      .orderBy('created_at', 'desc')
      .executeTakeFirst();
  }

  /** A "recompute address fingerprints" job of the workspace created after `since`. */
  public async findFingerprintJobSince(
    tenantId: string,
    since: Date,
  ): Promise<Pick<Selectable<Models['background_jobs']>, 'created_at'> | undefined> {
    return this.db
      .selectFrom('background_jobs')
      .select(['created_at'])
      .where('tenant_id', '=', tenantId)
      .where(sql`payload->>'type'`, '=', 'recompute_address_fingerprints')
      .where('created_at', '>', since)
      .executeTakeFirst();
  }

  /** Queue the background job that recomputes the workspace's address fingerprints. */
  public async queueFingerprintRecomputeJob(tenantId: string): Promise<void> {
    await this.db
      .insertInto('background_jobs')
      .values({
        tenant_id: tenantId,
        queue: 'default',
        status: 'pending',
        payload: JSON.stringify({
          type: 'recompute_address_fingerprints',
          tenant_id: tenantId,
        }),
        run_at: new Date(),
        max_attempts: 3,
      })
      .execute();
  }

  /** What an import has durably recorded so far: its resume offset, counters and reasons. */
  public async findImportProgress(
    tenantId: string,
    importId: string,
  ): Promise<
    | Pick<
        DataImportRow,
        'processed_row_offset' | 'inserted_count' | 'error_count' | 'skipped_count' | 'skip_reasons' | 'error_message'
      >
    | undefined
  > {
    return this.db
      .selectFrom('data_imports')
      .select([
        'processed_row_offset',
        'inserted_count',
        'error_count',
        'skipped_count',
        'skip_reasons',
        'error_message',
      ])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', importId)
      .executeTakeFirst();
  }

  /** The jurisdiction of one campaign. */
  public async findCampaignJurisdiction(
    tenantId: string,
    campaignId: string,
  ): Promise<Pick<Selectable<Models['campaigns']>, 'jurisdiction'> | undefined> {
    return this.db
      .selectFrom('campaigns')
      .select('jurisdiction')
      .where('tenant_id', '=', tenantId)
      .where('id', '=', campaignId)
      .executeTakeFirst();
  }

  /** Whether one campaign is active or archived. */
  public async findCampaignStatus(
    tenantId: string,
    campaignId: string,
  ): Promise<Pick<Selectable<Models['campaigns']>, 'status'> | undefined> {
    return this.db
      .selectFrom('campaigns')
      .select('status')
      .where('tenant_id', '=', tenantId)
      .where('id', '=', campaignId)
      .executeTakeFirst();
  }

  /**
   * Move an import's resume offset from `from` to `to`, only while the stored offset is still
   * `from`. Returns how many rows changed: 0 means another run moved it first.
   */
  public async advanceImportOffset(
    trx: Transaction<Models>,
    input: { tenant_id: string; import_id: string; from: number; to: number },
  ): Promise<number> {
    const advanced = await trx
      .updateTable('data_imports')
      .set({ processed_row_offset: input.to })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.import_id)
      .where('processed_row_offset', '=', input.from)
      .executeTakeFirst();
    return Number(advanced?.numUpdatedRows ?? 0);
  }

  /**
   * Record the counters, reasons and resume offset of a chunk that committed no rows, only
   * while the stored offset is still `from`. Returns how many rows changed: 0 means another
   * run moved the offset first.
   */
  public async recordUncommittedChunk(input: {
    tenant_id: string;
    import_id: string;
    from: number;
    to: number;
    inserted_count: number;
    error_count: number;
    skipped_count: number;
    skip_reasons: string;
    user_id: string;
  }): Promise<number> {
    const advanced = await this.db
      .updateTable('data_imports')
      .set({
        inserted_count: input.inserted_count,
        error_count: input.error_count,
        skipped_count: input.skipped_count,
        households_created: input.inserted_count,
        skip_reasons: input.skip_reasons,
        processed_row_offset: input.to,
        updatedby_id: input.user_id,
        updated_at: new Date(),
      })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.import_id)
      .where('processed_row_offset', '=', input.from)
      .executeTakeFirst();
    return Number(advanced?.numUpdatedRows ?? 0);
  }
}
