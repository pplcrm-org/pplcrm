import type {
  ExportCsvInputType,
  ExportCsvResponseType,
  IAuthKeyPayload,
  SortModelType,
  UpdateHouseholdsType,
  getAllOptionsType,
} from '../../../../../../libs/common/src';
import { MAX_SELECT_ALL_IDS } from '../../../../../../libs/common/src';

import type { QueryParams } from '../../lib/base.repo';
import { fingerprintGeocodeRequest, isBlankAddress, isIncompleteAddress } from '../../lib/address-normalize';
import { forgetFailedGeocode } from '../../lib/gis/geocode-cache';
import {
  enqueueGeocodeJobs,
  enqueueOpenedHousehold,
  hasWaitingGeocodeJob,
  isWaitingForGeocodeLimit,
} from '../../lib/gis/geocode-queue';
import { FULL_SCAN_BATCH_SIZE } from '../../lib/paging';
import { StorageService } from '../../lib/storage.service';
import { HouseholdRelatedRecordsRepo } from './repositories/household-related-records.repo';
import { HouseholdRepo } from './repositories/households.repo';
import { HouseholdsService } from './services/households.service';
import { HouseholdDuplicatesService } from './services/household-duplicates.service';
import { HouseholdTagsService } from './services/household-tags.service';
import { HouseholdsImportService } from './services/households-import.service';
import { MapHouseholdsTagsRepo } from './repositories/map-households-tags.repo';
import { ImportsRepo } from '../imports/repositories/imports.repo';
import { TagsRepo } from '../tags/repositories/tags.repo';
import { seatStatusForHousehold } from '../../lib/gis/electoral-areas';
import { BaseController, MAX_INLINE_EXPORT_ROWS } from '../../lib/base.controller';
import { BadRequestError, ForbiddenError, NotFoundError } from '../../errors/app-errors';
import { CurrentCampaignService } from '../settings/services/current-campaign.service';
import type { OperationDataType } from '../../../../../../libs/common/src/lib/kysely.models';
import { logger } from '../../logger';

// The full-scan export loop below stops fetching once it has passed this many rows so an
// oversized tenant is not scanned to completion in memory before `buildCsvResponse` makes the
// authoritative call — its internal `assertInlineExportWithinCap` is what actually refuses the
// export. Same constant, so the two caps cannot drift.
const EXPORT_SCAN_CAP = MAX_INLINE_EXPORT_ROWS;

/** Order accumulated export rows by the grid's requested sort, in memory (the full scan below reads
 * rows ordered by primary key, not the caller's sort). Absent a sort, the scan order is kept as-is. */
function sortExportRows(
  rows: Record<string, unknown>[],
  sortModel: SortModelType[] | undefined,
): Record<string, unknown>[] {
  if (!sortModel?.length) return rows;
  const compare = (a: unknown, b: unknown): number => {
    if (a == null && b == null) return 0;
    if (a == null) return -1;
    if (b == null) return 1;
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    if (a instanceof Date && b instanceof Date) return a.getTime() - b.getTime();
    return String(a).localeCompare(String(b));
  };
  return rows.toSorted((a, b) => {
    for (const { colId, sort } of sortModel) {
      const cmp = compare(a[colId], b[colId]);
      if (cmp !== 0) return sort === 'desc' ? -cmp : cmp;
    }
    return 0;
  });
}

export class HouseholdsController extends BaseController<'households', HouseholdRepo> {
  private importsRepo = new ImportsRepo();
  private mapHouseholdsTagRepo = new MapHouseholdsTagsRepo();
  private relatedRepo = new HouseholdRelatedRecordsRepo();
  private currentCampaign = new CurrentCampaignService();
  private storageService = new StorageService();
  private tagsRepo = new TagsRepo();

  // The operations other modules call live in the service; it shares this controller's repositories.
  private readonly householdsService: HouseholdsService;
  private readonly tags: HouseholdTagsService;
  private readonly duplicates: HouseholdDuplicatesService;
  private readonly imports: HouseholdsImportService;

  constructor() {
    super(new HouseholdRepo());

    this.householdsService = new HouseholdsService({
      repo: this.getRepo(),
      relatedRepo: this.relatedRepo,
      // The settings lookup stays here, so the service does not construct the settings controller.
      getCurrentCampaignId: (auth) => this.currentCampaign.getCurrentCampaignId(auth),
      // Through this controller's own member, so that replacing it on the controller (specs do)
      // also replaces what the service's `update` calls.
      getOneById: (input) => this.getOneById(input),
    });

    const deps = {
      repo: this.getRepo(),
      importsRepo: this.importsRepo,
      mapHouseholdsTagRepo: this.mapHouseholdsTagRepo,
      relatedRepo: this.relatedRepo,
      currentCampaign: this.currentCampaign,
      storageService: this.storageService,
      tagsRepo: this.tagsRepo,
      userActivity: this.userActivity,
    };
    this.tags = new HouseholdTagsService(deps);
    this.duplicates = new HouseholdDuplicatesService(deps);
    this.imports = new HouseholdsImportService(deps);
  }

  /**
   * Household count for the grain tabs + count sentence — excludes the tenant's
   * permanent placeholder household so the number matches the rows the grid shows.
   */
  public override getCount(tenant_id: string): Promise<number> {
    return this.getRepo().countExcludingPlaceholder(tenant_id);
  }

  public async deleteManyForTenant(auth: IAuthKeyPayload, idsToDelete: string[]) {
    // Filter out any placeholder households — they are permanent and undeletable
    const placeholders = await this.getRepo().getPlaceholderIds(auth.tenant_id, idsToDelete);
    const safeIds = idsToDelete.filter((id) => !placeholders.has(id));

    if (safeIds.length === 0) return false;
    // Members move to the tenant's placeholder household (persons.household_id is
    // NOT NULL) rather than being cascade-deleted along with the household.
    const deleted = await this.getRepo().deleteManyReassigningPersons({
      tenant_id: auth.tenant_id,
      ids: safeIds,
      user_id: auth.user_id,
    });
    if (deleted) await this.logBulkDelete(auth.tenant_id, auth.user_id, new Set(safeIds).size);
    return deleted;
  }

  /**
   * Deleting a single household. The generic CRUD delete cannot be used here for two reasons,
   * so the households router routes its `delete` procedure through this method instead:
   *
   * 1. persons.household_id is NOT NULL and its foreign key has no ON DELETE action, so deleting
   *    a household that still has members raises a raw foreign-key error. Members must move to
   *    the tenant's placeholder household first, which is what deleteManyReassigningPersons does.
   * 2. The placeholder household itself is permanent. Its pointer
   *    (tenants.placeholder_household_id) is ON DELETE SET NULL, so deleting it silently clears
   *    the pointer, nothing recreates it, and every later household delete with members fails.
   */
  public async deleteOneForTenant(auth: IAuthKeyPayload, id: string): Promise<boolean> {
    const placeholders = await this.getRepo().getPlaceholderIds(auth.tenant_id, [id]);
    if (placeholders.has(id)) {
      throw new BadRequestError(
        'The placeholder household is permanent and cannot be deleted. It holds people who have no address yet.',
      );
    }

    const deleted = await this.getRepo().deleteManyReassigningPersons({
      tenant_id: auth.tenant_id,
      ids: [id],
      user_id: auth.user_id,
    });

    try {
      await this.userActivity.log({
        tenant_id: auth.tenant_id,
        user_id: auth.user_id,
        activity: 'delete',
        entity: 'households',
        entity_id: id,
        quantity: 1,
        metadata: { id },
      });
    } catch (e) {
      logger.error({ err: e }, 'Failed to log household delete activity');
    }

    return deleted;
  }

  public async addHousehold(payload: UpdateHouseholdsType, auth: IAuthKeyPayload) {
    // The declared result stays untyped, as it was before the code moved to the service.
    return this.householdsService.addHousehold(payload, auth);
  }

  public override async getOneById(input: { tenant_id: string; id: string }) {
    // The declared result stays untyped, as it was before the code moved to the service.
    return this.householdsService.getOneById(input);
  }

  /**
   * "Try again" on an address whose lookup failed. Queues the same job an address edit queues, so
   * the plan, the daily limits and the order of waiting jobs apply as usual.
   *
   * Only the request that changes the status from `failed` to `pending` queues a job. A second
   * request at the same time waits for that row, finds it no longer failed, and just reports the
   * current status.
   */
  public async retryGeocoding(
    id: string,
    auth: IAuthKeyPayload,
  ): Promise<{ geocoding_status: string | null; geocoding_over_limit: boolean }> {
    const tenant_id = auth.tenant_id;
    const placeholders = await this.getRepo().getPlaceholderIds(tenant_id, [id]);
    if (placeholders.has(id)) throw new ForbiddenError('The placeholder household has no address to look up.');

    const status = await this.getRepo()
      .transaction()
      .execute(async (trx) => {
        await this.getRepo().assertWithinPin({ tenant_id, ids: [id] }, trx);
        const household = await this.getRepo().markFailedGeocodePending(trx, tenant_id, id);

        if (household) {
          // The same address would fail again without being sent anywhere. Throwing undoes the change above.
          if (isBlankAddress(household) || isIncompleteAddress(household)) {
            throw new BadRequestError(
              'This address is incomplete. Edit the household to add a street and a city or postal code.',
            );
          }
          const addressFp = fingerprintGeocodeRequest(household);
          if (addressFp) await forgetFailedGeocode(trx, tenant_id, addressFp);
          if (!(await hasWaitingGeocodeJob(trx, tenant_id, id))) {
            await enqueueGeocodeJobs(trx, tenant_id, [id], { opened: true });
          }
        }

        const current = await this.getRepo().findGeocodingStatus(trx, tenant_id, id);
        if (!current) throw new NotFoundError('We couldn’t find that household. It may have been deleted or merged.');
        return current.geocoding_status;
      });

    return {
      geocoding_status: status,
      geocoding_over_limit: status === 'pending' && (await isWaitingForGeocodeLimit(this.getRepo().db, tenant_id)),
    };
  }

  /**
   * Somebody opened this household's page. On Movement without the Campaign add-on that is what starts
   * the lookup of its address; everywhere else nothing changes. Returns the status it has now.
   */
  public async lookUpOpened(
    id: string,
    auth: IAuthKeyPayload,
  ): Promise<{ geocoding_status: string | null; geocoding_over_limit: boolean }> {
    const tenant_id = auth.tenant_id;
    const placeholders = await this.getRepo().getPlaceholderIds(tenant_id, [id]);

    const status = await this.getRepo()
      .transaction()
      .execute(async (trx) => {
        await this.getRepo().assertWithinPin({ tenant_id, ids: [id] }, trx);
        if (!placeholders.has(id)) await enqueueOpenedHousehold(trx, tenant_id, id);
        const current = await this.getRepo().findGeocodingStatus(trx, tenant_id, id);
        if (!current) throw new NotFoundError('We couldn’t find that household. It may have been deleted or merged.');
        return current.geocoding_status;
      });

    return {
      geocoding_status: status,
      geocoding_over_limit: status === 'pending' && (await isWaitingForGeocodeLimit(this.getRepo().db, tenant_id)),
    };
  }

  /**
   * The household wants to hear from the campaign again: remove the mark a canvasser set at the door.
   * The people who live there keep their own marks, because each of them decides about letters, emails
   * and calls. Removing a mark that is gone already changes nothing and is not an error.
   */
  public async clearDoNotContact(id: string, auth: IAuthKeyPayload): Promise<{ cleared: boolean }> {
    const tenant_id = auth.tenant_id;
    return this.getRepo()
      .transaction()
      .execute(async (trx) => {
        await this.getRepo().assertWithinPin({ tenant_id, ids: [id] }, trx);
        const cleared = await this.getRepo().clearDoNotContact(trx, { tenant_id, id, user_id: auth.user_id });
        if (!cleared) return { cleared: false };
        const message = 'Do-not-contact mark removed from the household';
        await this.userActivity.log(
          {
            tenant_id,
            user_id: auth.user_id,
            activity: 'update',
            entity: 'households',
            entity_id: id,
            quantity: 1,
            metadata: { id, action: 'clear_do_not_contact', message, entity_label: message },
          },
          trx,
        );
        return { cleared: true };
      });
  }

  public override async update(input: {
    tenant_id: string;
    id: string;
    row: OperationDataType<'households', 'update'>;
  }) {
    return this.householdsService.update(input);
  }

  public async attachTag(household_id: string, name: string, type: 'tag' | 'issue' = 'tag', auth: IAuthKeyPayload) {
    return this.tags.attachTag(household_id, name, type, auth);
  }

  public async attachTagToMany(
    household_ids: string[],
    name: string,
    type: 'tag' | 'issue' = 'tag',
    auth: IAuthKeyPayload,
  ): Promise<{ tagged: number }> {
    return this.tags.attachTagToMany(household_ids, name, type, auth);
  }

  public async detachTagFromMany(
    household_ids: string[],
    name: string,
    type: 'tag' | 'issue' = 'tag',
    auth: IAuthKeyPayload,
  ): Promise<{ removed: number }> {
    return this.tags.detachTagFromMany(household_ids, name, type, auth);
  }

  public async detachTag(
    tenant_id: string,
    household_id: string,
    tag_name: string,
    type: 'tag' | 'issue' = 'tag',
    userId?: string,
  ) {
    return this.tags.detachTag(tenant_id, household_id, tag_name, type, userId);
  }

  public getAllWithPeopleCount(auth: IAuthKeyPayload, options?: getAllOptionsType) {
    return this.householdsService.getAllWithPeopleCount(auth, options);
  }

  /**
   * The ids of every household matching the same filters `getAllWithPeopleCount` serves, in the
   * same sort order, up to MAX_SELECT_ALL_IDS — what "select all matching" and record navigation
   * hold. `count` is the true matched total, so `capped` tells the caller whether it has the
   * whole answer or the first window of one. The placeholder household is excluded by the shared
   * predicate, so the ids are always safe to feed bulk actions.
   */
  public async getMatchingIds(
    auth: IAuthKeyPayload,
    options?: getAllOptionsType,
  ): Promise<{ ids: string[]; count: number; capped: boolean }> {
    const { tags, ...queryParams } = options || {};
    const { rows, count } = await this.getRepo().getAllWithPeopleCount({
      tenant_id: auth.tenant_id,
      options: queryParams as QueryParams<'households' | 'tags' | 'map_households_tags' | 'persons'>,
      tags,
      idsOnly: { limit: MAX_SELECT_ALL_IDS },
    });
    const ids = rows.map((r) => String(r['id']));
    return { ids, count, capped: count > ids.length };
  }

  public getPeopleCount(id: string, auth: IAuthKeyPayload) {
    return this.getRepo().getPeopleCount({ tenant_id: auth.tenant_id, id });
  }

  /**
   * Most recent canvass at this household's door — powers the "Canvassed <date>"
   * segment of the household header subtitle. Returns null when the household has
   * no knock on record (the subtitle then honestly drops the segment).
   */
  public async getLastCanvass(
    id: string,
    auth: IAuthKeyPayload,
  ): Promise<{ knocked_at: Date; canvasser_name: string | null; outcome: string } | null> {
    const row = await this.relatedRepo.findLastKnock(auth.tenant_id, id);
    if (!row) return null;
    return {
      knocked_at: new Date(row.knocked_at as unknown as string),
      canvasser_name: row.canvasser_name ?? null,
      outcome: row.outcome,
    };
  }

  /**
   * Whether one address is in the campaign's own territory, for a record page.
   *
   * Takes the campaign explicitly, as the list screens do. It cannot be read from the request's
   * pinned campaign: that pin is only set for non-admin users, so an owner or admin — most of the
   * people who open a record — would silently get no answer at all.
   *
   * Answered by the same function behind the households list column, so a record page and the list
   * cannot disagree about one address.
   */
  public seatStatus(auth: IAuthKeyPayload, input: { householdId: string; campaignId?: string | null }) {
    return seatStatusForHousehold(this.getRepo().db, auth.tenant_id, input.householdId, input.campaignId ?? null);
  }

  /** `campaignId` = the campaign whose seat map the count reads (grain sentence, §5). */
  public countDistinctWards(auth: IAuthKeyPayload, campaignId?: string) {
    return this.getRepo().countDistinctWards(auth.tenant_id, campaignId ?? null);
  }

  public getUnhoused(auth: IAuthKeyPayload) {
    return this.getRepo().getUnhoused(auth.tenant_id);
  }

  public getOneBySlug(slug: string, auth: IAuthKeyPayload) {
    return this.getRepo().getOneBySlug({ tenant_id: auth.tenant_id, slug });
  }

  public getTags(id: string, auth: IAuthKeyPayload, type?: 'tag' | 'issue') {
    return this.tags.getTags(id, auth, type);
  }

  /**
   * Every household row the current filters/tags match, read in fixed-size batches ordered by
   * primary key (the `fullScan` mode `getAllWithPeopleCount` supports) rather than a single page.
   * Without this, `exportCsv` silently truncated at whatever page size the repo clamps an ordinary
   * request to.
   *
   * Stops once it has passed `EXPORT_SCAN_CAP` rows — the caller's `buildCsvResponse` refuses an
   * export over the real cap anyway, so there is no point pulling an unbounded table into memory
   * first. The caller's requested sort is applied afterwards, in memory: `fullScan` ignores it
   * (it always orders by id to make the keyset walk possible), and re-sorting a bounded ~50k-row
   * accumulation in memory is cheaper than plumbing sort into the keyset scan.
   */
  private async scanAllWithPeopleCount(
    auth: IAuthKeyPayload,
    options?: getAllOptionsType,
  ): Promise<Record<string, unknown>[]> {
    const { tags, ...queryParams } = options || {};
    const queryOptions = queryParams as QueryParams<'households' | 'tags' | 'map_households_tags' | 'persons'>;
    const rows: Record<string, unknown>[] = [];
    let afterId: string | null = null;

    for (;;) {
      const batch = await this.getRepo().getAllWithPeopleCount({
        tenant_id: auth.tenant_id,
        options: queryOptions,
        tags,
        fullScan: { afterId },
      });
      for (const row of batch.rows) rows.push(row);
      if (batch.rows.length < FULL_SCAN_BATCH_SIZE || rows.length > EXPORT_SCAN_CAP) break;
      const lastRow = batch.rows.at(-1);
      const lastId = lastRow ? String(lastRow['id']) : '';
      // The cursor has to move or the next batch repeats this one for ever. It always does move —
      // the scan orders by id and asks for ids strictly greater than the cursor — so this is a
      // termination guarantee, not a case that happens.
      if (lastId === '' || lastId === afterId) break;
      afterId = lastId;
    }

    return sortExportRows(rows, options?.sortModel);
  }

  public override async exportCsv(
    input: ExportCsvInputType & { tenant_id: string },
    auth?: IAuthKeyPayload,
  ): Promise<ExportCsvResponseType> {
    if (auth) {
      const rows = await this.scanAllWithPeopleCount(auth, input?.options);
      const response = this.buildCsvResponse(rows, input) as {
        csv: string;
        fileName: string;
        columns: string[];
        rowCount: number;
      };
      await this.userActivity.log({
        tenant_id: auth.tenant_id,
        user_id: auth.user_id,
        activity: 'export',
        entity: 'households',
        quantity: response.rowCount,
        metadata: {
          requested_columns: Array.isArray(input.columns) ? input.columns.slice(0, 12) : [],
          returned_columns: response.columns.slice(0, 12),
          file_name: response.fileName,
        },
      });
      return response;
    }
    return super.exportCsv(input, auth);
  }

  public async getPotentialDuplicates(auth: IAuthKeyPayload, options?: { page?: number; pageSize?: number }) {
    return this.duplicates.getPotentialDuplicates(auth, options);
  }

  public async mergeHouseholds(target_id: string, source_id: string, auth: IAuthKeyPayload) {
    const result = await this.duplicates.mergeHouseholds(target_id, source_id, auth);
    await this.logMerge(auth, target_id, source_id);
    return result;
  }

  public async getLastFingerprintRecomputation(tenantId: string): Promise<{ lastRunAt: string | null }> {
    return this.duplicates.getLastFingerprintRecomputation(tenantId);
  }

  public async recomputeAddressFingerprints(tenantId: string): Promise<void> {
    return this.duplicates.recomputeAddressFingerprints(tenantId);
  }

  public async importRows(
    input: {
      /** Upload-based intake: the CSV is already in blob storage (imports.getUploadUrl). */
      upload_handle: string;
      /** Stringified 0-based CSV column index → import field key (HouseholdsImportMappingObj). */
      mapping: Record<string, string>;
      tags?: string[];
      file_name?: string | null;
      /** The campaign the import is for; the caller's own, or the office context, when absent (Campaigns §15). */
      campaign_id?: string;
    },
    auth: IAuthKeyPayload,
  ) {
    return this.imports.importRows(input, auth);
  }

  public async processImportRows(
    import_id: string,
    tenant_id: string,
    user_id: string,
    campaign_id: string,
    tags: string[],
    skipped: number,
    rows: Iterable<Record<string, string>> | AsyncIterable<Record<string, string>>,
  ) {
    return this.imports.processImportRows(import_id, tenant_id, user_id, campaign_id, tags, skipped, rows);
  }
}
