import type { Selectable, Transaction } from 'kysely';
import { sql } from 'kysely';

import type { Models, OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';
import type { FullScanBatch } from '../../../lib/paging';
import { isBlankAddress, isIncompleteAddress } from '../../../lib/address-normalize';
import type { QueryParams } from '../../../lib/base.repo';
import { BaseRepository } from '../../../lib/base.repo';
import { notDismissed } from '../../../lib/duplicate-queue';
import { loadBoundarySets, matchPointToLoadedSets, requiredSetIdsForTenant } from '../../../lib/gis/boundary-match';
import { enqueueGeocodeJobs } from '../../../lib/gis/geocode-queue';
import { runAgainAfterCollision } from '../../../lib/run-again';
import {
  getHouseholdAreas,
  resolveSeatSetId,
  upsertHouseholdAreas,
  type HouseholdAreaListing,
  type HouseholdAreaRow,
} from '../electoral-areas';
import { logger } from '../../../logger';
import { HouseholdsGridQueryRepo } from './households-grid-query.repo';
import { HouseholdsMergeRepo } from './households-merge.repo';

export class HouseholdRepo extends BaseRepository<'households'> {
  private readonly gridQuery = new HouseholdsGridQueryRepo();
  private readonly mergeQuery = new HouseholdsMergeRepo();

  constructor() {
    super('households');
  }

  public override async addMany(
    input: { rows: OperationDataType<'households', 'insert'>[] },
    trx?: Transaction<Models>,
  ) {
    const processedRows = input.rows.map((row) => {
      const isBlank = isBlankAddress(row);
      const isIncomplete = isIncompleteAddress(row);
      const hasCoordinates = row.lat && row.lng && Number(row.lat) !== 0 && Number(row.lng) !== 0;
      // Coordinates already on the row (address autocomplete, demo seed, a file that carried them)
      // mean there is nothing to look up and nothing to bill.
      const geocoding_status = hasCoordinates ? 'success' : isBlank || isIncomplete ? 'failed' : 'pending';
      return { ...row, geocoding_status };
    });

    const createdRows = await super.addMany({ rows: processedRows }, trx);
    const db = trx || this.db;

    // Boundary matching for every row that arrived with coordinates. This is deciding which
    // polygons contain a point: pure processor work, no external call, nothing billed. So it runs
    // inline the moment coordinates exist, unlike geocoding below, which is billed per address and
    // therefore only ever queued.
    //
    // The rows are written here rather than through `applyHouseholdMatches` because that function
    // opens its own transaction, and Kysely implements a nested transaction as a second BEGIN and
    // COMMIT on the same connection rather than as a savepoint — inside the CSV import's
    // transaction it would commit the import early. See `upsertHouseholdAreas`.
    const locatedByTenant = new Map<string, { id: string; lat: number; lng: number }[]>();
    const pendingByTenant = new Map<string, string[]>();
    for (const row of createdRows) {
      if (!row || !row.id) continue;
      if (row.geocoding_status === 'pending') {
        const list = pendingByTenant.get(row.tenant_id) ?? [];
        list.push(String(row.id));
        pendingByTenant.set(row.tenant_id, list);
      }
      const lat = Number(row.lat);
      const lng = Number(row.lng);
      if (Number.isFinite(lat) && Number.isFinite(lng) && lat !== 0 && lng !== 0) {
        const list = locatedByTenant.get(row.tenant_id) ?? [];
        list.push({ id: String(row.id), lat, lng });
        locatedByTenant.set(row.tenant_id, list);
      }
    }

    for (const [tenantId, located] of locatedByTenant) {
      try {
        const setIds = await requiredSetIdsForTenant(db, tenantId);
        if (setIds.length === 0) continue;
        // Load every layer once for the whole batch and then match each point in memory. Matching
        // per point through `matchPointToSets` would re-query and re-parse the same layers for
        // every row of an import, which its own doc comment warns against.
        //
        // The loaded list can be shorter than the required one when a published layer's file could
        // not be read. That costs nothing here beyond the missed match — this path writes through
        // `upsertHouseholdAreas`, which never deletes — but it is the same list the other callers
        // scope to, so it is used here too.
        const sets = await loadBoundarySets(db, tenantId, setIds);
        if (sets.length === 0) continue;
        const areaRows: HouseholdAreaRow[] = [];
        for (const item of located) {
          const matches = matchPointToLoadedSets(item.lat, item.lng, sets);
          for (const match of matches) {
            areaRows.push({ household_id: item.id, set_id: match.set_id, name: match.name, code: match.code });
          }
        }
        await upsertHouseholdAreas(db, tenantId, areaRows);
      } catch (err) {
        logger.error({ err, tenantId }, 'Failed to match new households to boundary sets during insert');
      }
    }

    // Enqueue geocoding for the newly-pending households, grouped by tenant so the plan gate and
    // the workspace's daily limit apply (see lib/gis/geocode-queue.ts).
    for (const [tenantId, ids] of pendingByTenant) {
      await enqueueGeocodeJobs(db, tenantId, ids);
    }

    return createdRows;
  }

  public async getIdsByFileId(
    input: { tenant_id: string; file_id: string; onlyEmpty?: boolean },
    trx?: Transaction<Models>,
  ): Promise<string[]> {
    if (!input.file_id) return [];
    let query = this.getSelect(trx)
      .select('id')
      .where('tenant_id', '=', input.tenant_id)
      .where('file_id', '=', input.file_id);

    if (input.onlyEmpty) {
      query = query.where((eb) =>
        eb.not(
          eb.exists(
            eb.selectFrom('persons').select('id').whereRef('persons.household_id', '=', 'households.id').limit(1),
          ),
        ),
      );
    }

    const rows = await query.execute();
    return rows.map((row) => (row.id != null ? String(row.id) : '')).filter((id) => id.length > 0);
  }

  public async clearFileIdForImport(
    input: { tenant_id: string; import_id: string; user_id: string },
    trx?: Transaction<Models>,
  ) {
    await this.getUpdate(trx)
      .set({
        file_id: null,
        updated_at: sql<Date>`now()`,
      } as unknown as OperationDataType<'households', 'update'>)
      .where('tenant_id', '=', input.tenant_id)
      .where('file_id', '=', input.import_id)
      .executeTakeFirst();
  }

  public async getBlankHousehold(input: { tenant_id: string }, trx?: Transaction<Models>) {
    return this.getSelect(trx)
      .where('tenant_id', '=', input.tenant_id)
      .where('home_phone', 'is', null)
      .where('apt', 'is', null)
      .where('street_num', 'is', null)
      .where('street1', 'is', null)
      .where('street2', 'is', null)
      .where('city', 'is', null)
      .where('state', 'is', null)
      .where('zip', 'is', null)
      .where('country', 'is', null)
      .where('file_id', 'is', null)
      .where('notes', 'is', null)
      .selectAll()
      .limit(1)
      .executeTakeFirst();
  }

  /** The household at exactly this address, unit and city included. The street line alone is not a match. */
  public async findByFingerprint(input: { tenant_id: string; fp_full: string }, trx?: Transaction<Models>) {
    return (
      this.getSelect(trx)
        .where('tenant_id', '=', input.tenant_id)
        .where('address_fp_full', '=', input.fp_full)
        .selectAll()
        // The oldest when an address has two, so that everyone who gives it joins the same one.
        .orderBy('id')
        .limit(1)
        .executeTakeFirst()
    );
  }

  /**
   * The households grid's read, and the query a household smart list's rules resolve through.
   *
   * Two shapes, and which one you get depends on `input.fullScan`:
   *
   * - Without it (every client request, because the tRPC router only ever fills `options`), the
   *   result is one page, capped at `MAX_PAGE_SIZE`, and `count` is the total number of matching
   *   households.
   * - With it (backend callers only — see `FullScanBatch`), the result is one batch of at most
   *   `FULL_SCAN_BATCH_SIZE` rows ordered by `households.id`, starting after `fullScan.afterId`,
   *   and `count` is the size of that batch rather than the total. The caller loops until a short
   *   batch comes back. This is how list membership reads every matching household instead of the
   *   first 5000.
   */
  public async getAllWithPeopleCount(
    input: {
      tenant_id: string;
      options?: QueryParams<'households' | 'tags' | 'map_households_tags' | 'persons'> & { issues?: string[] };
      tags?: string[];
      issues?: string[];
      /** Backend-only. Absent on every client-originated call; see `FullScanBatch`. */
      fullScan?: FullScanBatch;
      /**
       * Backend-only (set by `getMatchingIds`, never by client input — `getAllOptions` strips
       * unknown keys). Return only `households.id` rows, in the caller's grid sort order, up to
       * `limit`; `count` stays the true matched total so a capped answer is tellable from a
       * complete one. The placeholder household is already excluded by the shared predicate, so
       * an ids answer can never hand the caller the one household bulk actions must not touch.
       */
      idsOnly?: { limit: number };
    },
    trx?: Transaction<Models>,
  ): Promise<{ rows: Record<string, unknown>[]; count: number }> {
    return this.gridQuery.getAllWithPeopleCount(input, trx);
  }

  public async getPlaceholderIds(tenant_id: string, candidates: string[]): Promise<Set<string>> {
    if (!candidates.length) return new Set();
    const result = await this.getSelect()
      .leftJoin('tenants', 'tenants.id', 'households.tenant_id')
      .where('households.tenant_id', '=', tenant_id)
      .where('households.id', 'in', candidates)
      .whereRef('tenants.placeholder_household_id', '=', 'households.id')
      .select('households.id')
      .execute();
    return new Set(result.map((r) => String(r.id)));
  }

  /**
   * Deletes households and reassigns their members to the tenant's placeholder
   * household. persons.household_id is NOT NULL, so members are *moved* rather
   * than cascade-deleted along with the household. Runs in a single transaction
   * so persons are never orphaned. Callers must exclude the placeholder household
   * itself from `ids` (see getPlaceholderIds).
   */
  public async deleteManyReassigningPersons(input: {
    tenant_id: string;
    ids: string[];
    user_id: string;
  }): Promise<boolean> {
    if (!input.ids.length) return false;

    return this.transaction().execute(async (trx) => {
      const tenant = await trx
        .selectFrom('tenants')
        .select('placeholder_household_id')
        .where('id', '=', input.tenant_id)
        .executeTakeFirst();

      const placeholderId = tenant?.placeholder_household_id;

      if (placeholderId != null) {
        await trx
          .updateTable('persons')
          .set({ household_id: placeholderId, updated_at: sql<Date>`now()`, updatedby_id: input.user_id })
          .where('tenant_id', '=', input.tenant_id)
          .where('household_id', 'in', input.ids)
          .execute();
      }

      return this.deleteMany({ tenant_id: input.tenant_id, ids: input.ids }, trx);
    });
  }

  public async getPeopleCount(input: { tenant_id: string; id: string }) {
    const result = await this.getSelect()
      .leftJoin('persons', 'persons.household_id', 'households.id')
      .where('households.id', '=', input.id)
      .where('households.tenant_id', '=', input.tenant_id)
      .select(({ fn }) => [fn.count<number>('persons.id').as('count')])
      .executeTakeFirst();

    return Number((result as { count?: number } | undefined)?.count ?? 0);
  }

  /** Same shape as web-forms slugExists — used by the shared uniqueSlug helper (lib/slug.ts). */
  public async slugExists(tenant_id: string, slug: string, excludeId?: string): Promise<boolean> {
    let query = this.getSelect().select('id').where('tenant_id', '=', tenant_id).where('slug', '=', slug);
    if (excludeId) {
      query = query.where('id', '!=', excludeId);
    }
    const row = await query.limit(1).executeTakeFirst();
    return !!row;
  }

  /** Tenant-scoped slug resolution for /households/:slug URLs (spec §1). */
  public getOneBySlug(input: { tenant_id: string; slug: string }) {
    return this.getSelect()
      .selectAll()
      .where('tenant_id', '=', input.tenant_id)
      .where('slug', '=', input.slug)
      .executeTakeFirst();
  }

  /**
   * Real households the tenant has, excluding the permanent placeholder household
   * (the one on `tenants.placeholder_household_id`, which just holds people with
   * no address and is hidden from the grid). Mirrors the exclusion `getAll` uses,
   * so the grain-tab count and count sentence match the visible rows.
   */
  public async countExcludingPlaceholder(tenant_id: string): Promise<number> {
    const result = await this.getSelect()
      .leftJoin('tenants', 'tenants.id', 'households.tenant_id')
      .where('households.tenant_id', '=', tenant_id)
      .where((eb) =>
        eb.or([
          eb('tenants.placeholder_household_id', 'is', null),
          eb('tenants.placeholder_household_id', '!=', eb.ref('households.id')),
        ]),
      )
      .select(({ fn }) => [fn.count<number>('households.id').as('count')])
      .executeTakeFirst();
    return Number(result?.count ?? 0);
  }

  /**
   * People who live in the tenant's placeholder household — i.e. have no matchable address.
   * Returns the count plus the placeholder household id so the grid footer can link to them.
   */
  public async getUnhoused(tenant_id: string): Promise<{ count: number; household_id: string | null }> {
    const result = await this.db
      .selectFrom('tenants')
      .leftJoin('persons', (join) =>
        join
          .onRef('persons.household_id', '=', 'tenants.placeholder_household_id')
          .on('persons.tenant_id', '=', tenant_id),
      )
      .where('tenants.id', '=', tenant_id)
      .select((eb) => [
        'tenants.placeholder_household_id as household_id',
        eb.fn.count<number>('persons.id').as('count'),
      ])
      .groupBy('tenants.placeholder_household_id')
      .executeTakeFirst();
    return {
      count: Number(result?.count ?? 0),
      household_id: result?.household_id != null ? String(result.household_id) : null,
    };
  }

  /**
   * How many distinct electoral areas the workspace's households fall into — the "{n} households
   * across {m} ridings" grain sentence. The word is the campaign's; the number is this.
   *
   * Counted inside ONE boundary set (see `resolveSeatSetId`), because a household is in a riding
   * AND a ward AND a precinct at once and counting across sets would add a riding count to a
   * precinct count. Zero when the workspace has no map yet, which is the honest answer.
   *
   * `campaignId` picks the campaign whose seat set the count reads — the same resolution the grid
   * columns use, so the number and the word in "{n} households across {m} ridings" agree.
   */
  public async countDistinctWards(tenant_id: string, campaignId?: string | null): Promise<number> {
    const setId = await resolveSeatSetId(this.db, tenant_id, campaignId ?? null);
    if (setId == null) return 0;
    const result = await this.db
      .selectFrom('household_districts')
      .select(({ fn }) => [fn.count<number>(sql`DISTINCT name`).as('count')])
      .where('tenant_id', '=', tenant_id)
      .where('set_id', '=', setId)
      .where('name', '!=', '')
      .executeTakeFirst();
    return Number(result?.count ?? 0);
  }

  /**
   * Every boundary one household falls inside — a riding AND a ward AND a precinct can all be
   * true at once — each named with the map it came from, in the order the detail page shows them.
   *
   * One query, whatever the number of boundaries. See `listHouseholdAreas`.
   */
  public getElectoralAreas(tenant_id: string, household_id: string): Promise<HouseholdAreaListing[]> {
    return getHouseholdAreas(this.db, tenant_id, household_id);
  }

  public getTags(id: string, tenant_id: string, type?: 'tag' | 'issue') {
    let q = this.getSelect()
      .innerJoin('map_households_tags', 'map_households_tags.household_id', 'households.id')
      .innerJoin('tags', 'tags.id', 'map_households_tags.tag_id')
      .where('households.id', '=', id)
      .where('households.tenant_id', '=', tenant_id);
    if (type) {
      q = q.where('tags.type', '=', type);
    }
    return q.select('tags.name').execute();
  }

  public async getDuplicateCount(tenant_id: string): Promise<number> {
    // NOTE: unscoped by design — outer selectFrom wraps a pre-scoped subquery; lint cannot infer table name from the callback form
    // eslint-disable-next-line local/no-unscoped-db-query
    const countResult = await this.db
      .selectFrom((qb) =>
        qb
          .selectFrom('potential_duplicates')
          .innerJoin('households', 'potential_duplicates.household_id', 'households.id')
          .select('potential_duplicates.group_key')
          .where('potential_duplicates.tenant_id', '=', tenant_id)
          .where(notDismissed())
          .groupBy('potential_duplicates.group_key')
          .having(sql`count(potential_duplicates.id)`, '>', 1)
          .as('sub'),
      )
      .select([sql<number>`count(group_key)`.as('total')])
      .executeTakeFirst();
    return Number(countResult?.total ?? 0);
  }

  public async getPotentialDuplicates(
    tenant_id: string,
    options?: { page?: number; pageSize?: number },
  ): Promise<{ groups: unknown[]; total: number }> {
    const page = options?.page ?? 1;
    const pageSize = options?.pageSize ?? 20;

    // NOTE: unscoped by design — outer selectFrom wraps a pre-scoped subquery; lint cannot infer table name from the callback form
    // eslint-disable-next-line local/no-unscoped-db-query
    const countResult = await this.db
      .selectFrom((qb) =>
        qb
          .selectFrom('potential_duplicates')
          .innerJoin('households', 'potential_duplicates.household_id', 'households.id')
          .select('potential_duplicates.group_key')
          .where('potential_duplicates.tenant_id', '=', tenant_id)
          .where(notDismissed())
          .groupBy('potential_duplicates.group_key')
          .having(sql`count(potential_duplicates.id)`, '>', 1)
          .as('sub'),
      )
      .select([sql<number>`count(group_key)`.as('total')])
      .executeTakeFirst();
    const total = Number(countResult?.total ?? 0);

    if (total === 0) {
      return { groups: [], total: 0 };
    }

    const keysRows = await this.db
      .selectFrom('potential_duplicates')
      .innerJoin('households', 'potential_duplicates.household_id', 'households.id')
      .select('potential_duplicates.group_key')
      .where('potential_duplicates.tenant_id', '=', tenant_id)
      .where(notDismissed())
      .groupBy('potential_duplicates.group_key')
      .having(sql`count(potential_duplicates.id)`, '>', 1)
      .orderBy(sql`min(potential_duplicates.id)`)
      .limit(pageSize)
      .offset((page - 1) * pageSize)
      .execute();

    const groupKeys = keysRows.map((r) => r.group_key);

    if (groupKeys.length === 0) {
      return { groups: [], total };
    }

    const rows = await this.db
      .selectFrom('potential_duplicates')
      .innerJoin('households', 'potential_duplicates.household_id', 'households.id')
      .select([
        'potential_duplicates.group_key',
        'potential_duplicates.reason',
        'households.id',
        'households.street_num',
        'households.street1',
        'households.street2',
        'households.city',
        'households.state',
        'households.zip',
        'households.country',
        'households.apt',
        'households.home_phone',
        'households.notes',
        'households.created_at',
      ])
      .where('potential_duplicates.tenant_id', '=', tenant_id)
      .where('potential_duplicates.group_key', 'in', groupKeys)
      .execute();

    const hhIds = rows.map((r) => String(r.id));
    if (hhIds.length === 0) {
      return { groups: [], total };
    }

    const persons = await this.db
      .selectFrom('persons')
      .select(['id', 'first_name', 'last_name', 'email', 'household_id'])
      .where('tenant_id', '=', tenant_id)
      .where('household_id', 'in', hhIds)
      .execute();

    const hhToPersons = new Map<
      string,
      Array<{
        id: unknown;
        first_name: string | null;
        last_name: string | null;
        email: string | null;
        household_id: unknown;
      }>
    >();
    for (const p of persons) {
      const hhId = String(p.household_id);
      if (!hhToPersons.has(hhId)) {
        hhToPersons.set(hhId, []);
      }
      hhToPersons.get(hhId)?.push(p);
    }

    const groupsMap = new Map<string, { reason: string; households: Record<string, unknown>[] }>();
    for (const row of rows) {
      const groupKey = row.group_key;
      if (!groupsMap.has(groupKey)) {
        groupsMap.set(groupKey, {
          reason: row.reason,
          households: [],
        });
      }
      groupsMap.get(groupKey)?.households.push({
        ...row,
        id: String(row.id),
        persons: hhToPersons.get(String(row.id)) || [],
      });
    }

    const sortedGroups = groupKeys
      .map((key) => {
        const group = groupsMap.get(key);
        return group ? { ...group, group_key: key } : undefined;
      })
      .filter((g): g is NonNullable<typeof g> => !!(g && g.households.length > 1));

    return { groups: sortedGroups, total };
  }

  /** Run again when the database cancels it: a merge of the residents locks the same rows in another order. */
  public async mergeHouseholds(input: {
    tenant_id: string;
    target_id: string;
    source_id: string;
    user_id: string;
  }): Promise<{ success: boolean }> {
    return runAgainAfterCollision(() => this.mergeQuery.mergeHouseholds(input));
  }

  /**
   * Set one household whose address lookup failed back to waiting, and return its address.
   * Returns nothing when the household's lookup is not in the failed state.
   */
  public async markFailedGeocodePending(
    trx: Transaction<Models>,
    tenantId: string,
    id: string,
  ): Promise<
    | Pick<
        Selectable<Models['households']>,
        'home_phone' | 'street_num' | 'street1' | 'street2' | 'apt' | 'city' | 'state' | 'zip' | 'country'
      >
    | undefined
  > {
    return trx
      .updateTable('households')
      .set({ geocoding_status: 'pending', updated_at: new Date() })
      .where('tenant_id', '=', tenantId)
      .where('id', '=', id)
      .where('geocoding_status', '=', 'failed')
      .returning(['home_phone', 'street_num', 'street1', 'street2', 'apt', 'city', 'state', 'zip', 'country'])
      .executeTakeFirst();
  }

  /**
   * Remove the do-not-contact mark of one household, with its time and name. Returns the id, or nothing
   * when the household carries no mark. The people who live there keep their own marks.
   */
  public async clearDoNotContact(
    trx: Transaction<Models>,
    input: { tenant_id: string; id: string; user_id: string },
  ): Promise<Pick<Selectable<Models['households']>, 'id'> | undefined> {
    return trx
      .updateTable('households')
      .set({
        do_not_contact: false,
        do_not_contact_at: null,
        do_not_contact_by: null,
        updatedby_id: input.user_id,
        updated_at: new Date(),
      })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .where('do_not_contact', '=', true)
      .returning('id')
      .executeTakeFirst();
  }

  /** The address lookup status of one household. */
  public async findGeocodingStatus(
    trx: Transaction<Models>,
    tenantId: string,
    id: string,
  ): Promise<Pick<Selectable<Models['households']>, 'geocoding_status'> | undefined> {
    return trx
      .selectFrom('households')
      .select('geocoding_status')
      .where('tenant_id', '=', tenantId)
      .where('id', '=', id)
      .executeTakeFirst();
  }

  /** Which of these full-address fingerprints the workspace already has a household for. */
  public async findExistingFullFingerprints(
    trx: Transaction<Models>,
    tenantId: string,
    fingerprints: string[],
  ): Promise<Pick<Selectable<Models['households']>, 'address_fp_full'>[]> {
    return trx
      .selectFrom('households')
      .select(['address_fp_full'])
      .where('tenant_id', '=', tenantId)
      .where('address_fp_full', 'in', fingerprints)
      .execute();
  }
}
