import type { ExpressionBuilder, JoinBuilder, RawBuilder, ReferenceExpression, SqlBool, Transaction } from 'kysely';
import type { AnyQB } from '../../../lib/base.repo';
import { sql } from 'kysely';

import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import type { SortModelType } from '../../../../../../../libs/common/src';
import type { FullScanBatch } from '../../../lib/paging';
import { FULL_SCAN_BATCH_SIZE, resolvePageWindow } from '../../../lib/paging';
import type { JoinedQueryParams, QueryParams } from '../../../lib/base.repo';
import { BaseRepository } from '../../../lib/base.repo';
import {
  areaSetLateralSelects,
  areaSetOuterSelects,
  areaSetRefs,
  electoralAreaSelects,
  listAreaSetColumns,
  referencesElectoralAreas,
  resolveSeatContext,
  seatStatusSelect,
} from '../electoral-areas';
import {
  HOUSEHOLD_STATS_RULE_FIELDS,
  householdStatsLateral,
  householdStatsMapping,
  referencesStatsFields,
} from '../../../lib/engagement-stats';

/**
 * The households a quick search finds. Addresses and tags are searched separately and only the ids
 * are combined, so a match on one tag does not drop the household's other tags from the answer.
 *
 * No index serves the ILIKEs: row-level security stops Postgres from using one for them.
 */
function matchesHouseholdSearch(tenantId: string, pattern: string): RawBuilder<SqlBool> {
  return sql<SqlBool>`households.id IN (
    SELECT h.id FROM households h
    WHERE h.tenant_id = ${tenantId} AND (
      h.city ILIKE ${pattern} OR
      (COALESCE(h.street_num, '') || ' ' || COALESCE(h.street1, '')) ILIKE ${pattern} OR
      h.street2 ILIKE ${pattern} OR
      h.zip ILIKE ${pattern} OR
      h.notes ILIKE ${pattern}
    )
    UNION
    SELECT mht.household_id FROM map_households_tags mht
    JOIN tags t ON t.id = mht.tag_id AND t.tenant_id = mht.tenant_id
    WHERE mht.tenant_id = ${tenantId} AND t.name ILIKE ${pattern}
  )`;
}

/** households columns the grid may sort on — prefixed `households.` in ORDER BY. */
const SORTABLE_HOUSEHOLD_COLUMNS: readonly string[] = [
  'id',
  'campaign_id',
  'createdby_id',
  'file_id',
  'home_phone',
  'notes',
  'address_fp_street',
  'address_fp_full',
  'geocoding_status',
  'do_not_contact',
  'tenant_id',
  'updatedby_id',
  'created_at',
  'updated_at',
  'country',
  'zip',
  'state',
  'city',
  'street1',
  'street2',
  'street_num',
  'apt',
];

/**
 * Output aliases the data query selects, which Postgres resolves bare in ORDER BY. The two
 * electoral columns belong to the lateral `hd_areas` relation, not to `households`, so prefixing
 * them would fail; `is_placeholder`, `persons_count`, `members`, `tags` and `issues` are computed
 * selections with no backing column at all.
 */
const SORTABLE_HOUSEHOLD_ALIASES: readonly string[] = [
  'electoral_area',
  'any_electoral_area',
  'is_placeholder',
  'persons_count',
  'members',
  'tags',
  'issues',
];

/**
 * The Household column's text ("12 Elm St"), as `households-grid.ts` builds it. Never NULL: a
 * household without a street address gives an empty string.
 */
const HOUSEHOLD_ADDRESS_SQL = `concat_ws(' ', nullif(btrim(households.street_num), ''), nullif(btrim(households.street1), ''))`;

/** Grid column → the database column its filter compares. */
const HOUSEHOLD_TEXT_FILTER_COLUMNS: Readonly<Record<string, string>> = {
  city: 'households.city',
  state: 'households.state',
  street_num: 'households.street_num',
  street1: 'households.street1',
  street2: 'households.street2',
  zip: 'households.zip',
  home_phone: 'households.home_phone',
};

/** The Household column shows "12 Elm St". A sort on it goes by street, then by number. */
function expandHouseholdSort(sortModel: SortModelType[] | undefined): SortModelType[] {
  return (sortModel ?? []).flatMap((term) =>
    term.colId === 'household'
      ? [
          { colId: 'street1', sort: term.sort },
          { colId: 'street_num', sort: term.sort },
        ]
      : [term],
  );
}

/**
 * Resolve a grid sortModel colId to an ORDER BY target, or null for anything unknown. A saved sort
 * from a dropped column (the old `ward`/`district`/`precinct` text columns), a mistyped id or a
 * dotted reference must be SKIPPED, not passed through: an unknown identifier makes Postgres
 * reject the whole query and the grid never loads.
 *
 * `areaSetFields` is the set of per-boundary-map aliases this particular query selected — checked
 * by membership for the same reason, since a map can be deleted after a sort on it was saved.
 */
function resolveHouseholdSortColumn(colId: unknown, areaSetFields: ReadonlySet<string>): string | null {
  if (typeof colId !== 'string') return null;
  if (SORTABLE_HOUSEHOLD_COLUMNS.includes(colId)) return `households.${colId}`;
  if (SORTABLE_HOUSEHOLD_ALIASES.includes(colId)) return colId;
  if (areaSetFields.has(colId)) return colId;
  return null;
}

/**
 * Re-resolve one data-query sort target for the ids-only query, which selects nothing but
 * `households.id` — an OUTPUT alias (how the data query sorts on `electoral_area`, `tags`,
 * `persons_count`, …) resolves against nothing there and would make Postgres reject the query.
 * The two electoral aliases map back to their lateral columns; the computed ones (aggregates and
 * the placeholder CASE) return null and the term is skipped — those rare sorts leave the ids in
 * the remaining terms' order plus the id tiebreak, a documented divergence, not a failed request.
 */
function idsOnlySortRef(resolved: string, areaSetFields: ReadonlySet<string>): string | null {
  if (resolved.includes('.')) return resolved; // already a households.* column
  switch (resolved) {
    case 'electoral_area':
      return 'hd_areas.electoral_area';
    case 'any_electoral_area':
      return 'hd_areas.any_electoral_area';
    default:
      return areaSetFields.has(resolved) ? `hd_areas.${resolved}` : null;
  }
}

export class HouseholdsGridQueryRepo extends BaseRepository<'households'> {
  constructor() {
    super('households');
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
    const options: JoinedQueryParams & { issues?: string[]; listId?: string; campaignId?: string } =
      input.options || {};
    const tenantId = input.tenant_id;
    // Which boundary set the single-valued `electoral_area` column reads. Resolved once per request
    // rather than per row; null when the workspace has no map yet, and the column is then NULL.
    // The seat set, the seat the campaign contests, and when the map was added — the last of which
    // is what stops a household checked before the map existed from reading as "outside" it.
    const seat = await resolveSeatContext(trx ?? this.db, tenantId, options.campaignId ?? null);
    const seatSetId = seat.setId;
    const searchStr = this.normalizeSearch(options.searchStr);
    const tags = input.tags?.map((t) => t.trim().toLowerCase()).filter(Boolean);
    const issues = (input.issues || options.issues)?.map((i) => i.trim().toLowerCase()).filter(Boolean);
    const filterModel = ((options as JoinedQueryParams & { issues?: string[] })?.filterModel ?? {}) as Record<
      string,
      { op?: string; value?: unknown } | undefined
    >;
    const advModel =
      options.advancedFilterModel || (options.filterModel?.['tags_expression'] as typeof options.advancedFilterModel);
    // One column per boundary map, so a ward map the campaign does not contest still gets a column
    // of its own. A full scan never returns these columns, so it reads the maps only when a filter
    // or rule may name one: without its map that filter would be dropped and match every household.
    const areaSetColumns =
      input.fullScan != null && !referencesElectoralAreas(filterModel, advModel)
        ? []
        : await listAreaSetColumns(trx ?? this.db, tenantId, options.campaignId ?? null, seatSetId);
    const areaSetFields = new Set(areaSetColumns.map((column) => column.field));
    // A backend full scan reads fixed-size batches walked by primary key; everything else — which
    // is every request that arrived over tRPC — is clamped to one page as before.
    const isFullScan = input.fullScan != null;
    const page = isFullScan ? { offset: 0, limit: FULL_SCAN_BATCH_SIZE } : resolvePageWindow(options);
    // The keyset cursor, flattened to a plain string so the guarded `.where` below needs neither a
    // cast nor a non-null assertion. An id is never the empty string, so '' means "no cursor".
    const scanCursorId = input.fullScan?.afterId ?? '';
    // Knock recency (engagement-stats.ts): campaign-scoped like the person-side facts — '0'
    // matches no rows. The data query of a normal page always carries the lateral (the column is
    // selected for the preview); a full scan and the count attach it only when a rule reads it.
    const campaignId = options.campaignId ?? '0';
    const needsStats = referencesStatsFields(filterModel, advModel, HOUSEHOLD_STATS_RULE_FIELDS);
    const dataIncludesStats = !isFullScan || needsStats;

    // Shared where clause builder (for both queries). `includeLateral` controls the electoral
    // lateral join: the data query always carries it (the columns are selected), the count query
    // only when a filter actually reads them — see the count below.
    const applyFilters = <QB extends AnyQB>(qb: QB, includeLateral: boolean, includeStats: boolean) => {
      let q = qb
        .leftJoin('map_households_tags', 'map_households_tags.household_id', 'households.id')
        .leftJoin('tags', 'tags.id', 'map_households_tags.tag_id')
        .leftJoin('tenants', 'tenants.id', 'households.tenant_id')
        // Knock recency (engagement-stats.ts) — a correlated scalar subquery, so like hd_areas
        // below it returns exactly one row per household and never multiplies the array_agg.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- dynamic Kysely lateral (pplcrm-any-exceptions)
        .$if(includeStats, (qb2: any) =>
          qb2.leftJoinLateral(
            (eb: any) => householdStatsLateral(eb, campaignId),
            (join: any) => join.onTrue(),
          ),
        )
        // Electoral geography. A household is in several boundaries at once, so this is a lateral
        // aggregate rather than a plain join: a plain join would multiply the household row by its
        // number of boundaries, and the tag/issue `array_agg` below would then repeat every tag
        // once per boundary. The subquery aggregates with no GROUP BY, so it yields exactly one
        // row per household even when the household matches no boundary at all.
        .$if(includeLateral, (qb2) =>
          qb2.leftJoinLateral(
            (eb: ExpressionBuilder<Models, 'households'>) =>
              eb
                .selectFrom('household_districts as hd')
                .whereRef('hd.household_id', '=', 'households.id')
                .whereRef('hd.tenant_id', '=', 'households.tenant_id')
                .select([...electoralAreaSelects(seatSetId), ...areaSetLateralSelects(areaSetColumns)])
                .as('hd_areas'),
            (join: JoinBuilder<Models, 'households'>) => join.onTrue(),
          ),
        )
        .$if(!!tags?.length, (q) => q.where('tags.name', 'in', tags ?? []).where('tags.type', '=', 'tag'))
        .$if(!!issues?.length, (q) => q.where('tags.name', 'in', issues ?? []).where('tags.type', '=', 'issue'))
        .$if(!!options.listId, (qb) =>
          qb.where('households.id', 'in', (eb: any) =>
            eb
              .selectFrom('map_lists_households')
              .select('household_id')
              .where('list_id', '=', options.listId ?? '')
              .where('tenant_id', '=', tenantId),
          ),
        )
        .where('households.tenant_id', '=', tenantId)
        .where((eb) =>
          eb.or([
            eb('tenants.placeholder_household_id', 'is', null),
            eb('tenants.placeholder_household_id', '!=', eb.ref('households.id')),
          ]),
        )
        .$if(!!searchStr, (qb) => qb.where(matchesHouseholdSearch(tenantId, searchStr ?? '')));

      // Apply dynamic, operator-aware column filters
      for (const [field, column] of Object.entries(HOUSEHOLD_TEXT_FILTER_COLUMNS)) {
        q = this.applyColumnFilter(q, column, filterModel[field], { keepBlanks: true });
      }
      q = this.applyCastColumnFilter(q, sql.raw(HOUSEHOLD_ADDRESS_SQL), filterModel['household'], { keepBlanks: true });
      if (includeLateral) {
        // The grid's "+ Add filter" on the two electoral columns lands here. Outer-query
        // references to a lateral alias are valid Postgres, so the operator-aware helper works
        // against `hd_areas` directly. Guarded because without the lateral the aliases don't exist.
        q = this.applyColumnFilter(q, 'hd_areas.electoral_area', filterModel['electoral_area'], {
          keepBlanks: true,
        });
        q = this.applyColumnFilter(q, 'hd_areas.any_electoral_area', filterModel['any_electoral_area'], {
          keepBlanks: true,
        });
        // The same, once per boundary map, so a filter can name one map exactly.
        for (const column of areaSetColumns) {
          q = this.applyColumnFilter(q, `hd_areas.${column.field}`, filterModel[column.field], {
            keepBlanks: true,
          });
        }
      }
      if (filterModel['tags']?.value && filterModel['issues']?.value) {
        // One joined row is either a tag or an issue, never both, so two filters need a lookup each.
        for (const [field, type] of [
          ['tags', 'tag'],
          ['issues', 'issue'],
        ] as const) {
          q = q.where('households.id', 'in', (eb: ExpressionBuilder<Models, 'households'>) =>
            this.applyColumnFilter(
              eb
                .selectFrom('map_households_tags as named')
                .innerJoin('tags as name', 'name.id', 'named.tag_id')
                .select('named.household_id')
                .where('named.tenant_id', '=', tenantId)
                .where('name.type', '=', type),
              'name.name',
              filterModel[field],
            ),
          );
        }
      } else if (filterModel['tags']?.value) {
        q = q.where('tags.type', '=', 'tag');
        q = this.applyColumnFilter(q, 'tags.name', filterModel['tags']);
      } else if (filterModel['issues']?.value) {
        q = q.where('tags.type', '=', 'issue');
        q = this.applyColumnFilter(q, 'tags.name', filterModel['issues']);
      }

      // Apply advanced query builder filters if present
      const tagLookup = {
        mapTable: 'map_households_tags',
        ownerColumn: 'household_id',
        recordRef: 'households.id',
        tenantId,
      } as const;
      const columnMapping = {
        household: { col: HOUSEHOLD_ADDRESS_SQL, isCast: true },
        city: { col: 'households.city' },
        state: { col: 'households.state' },
        street1: { col: 'households.street1' },
        street2: { col: 'households.street2' },
        street_num: { col: 'households.street_num::text', isCast: true },
        zip: { col: 'households.zip' },
        country: { col: 'households.country' },
        home_phone: { col: 'households.home_phone' },
        tag: { tagLookup: { ...tagLookup, type: 'tag' as const } },
        tags: { tagLookup: { ...tagLookup, type: 'tag' as const } },
        issues: { tagLookup: { ...tagLookup, type: 'issue' as const } },
        // Electoral geography (§8 rule builder). Two fields, because they answer two different
        // questions and one cannot do both:
        //  - `electoral_area` is the household's area in the campaign's own seat set, a single
        //    value, so "Riding is Ottawa Centre" compares exactly.
        //  - `any_electoral_area` is every area the household is in, joined together, so
        //    "everyone in precinct 12" works even when precincts are not the seat set. It is a
        //    concatenation, so it answers `contains` honestly and `equals` only when the household
        //    is in exactly one area — the frontend field list must offer contains / does not
        //    contain / is set / is not set for it, not equals.
        //
        // Mapped only while the lateral join is present: without it a rule on these fields is
        // dropped by buildGroupExpression instead of producing a query naming a missing alias.
        ...(includeLateral
          ? {
              electoral_area: { col: 'hd_areas.electoral_area' },
              any_electoral_area: { col: 'hd_areas.any_electoral_area' },
              // And one field per boundary map, so a rule can name a single map exactly.
              ...Object.fromEntries(
                areaSetColumns.map((column) => [column.field, { col: `hd_areas.${column.field}` }]),
              ),
            }
          : {}),
        // Days since the household's door was last knocked in this campaign — mapped only while
        // the hstats lateral is present, same rule as above.
        ...(includeStats ? householdStatsMapping() : {}),
      };
      q = this.applyAdvancedFilters(q, advModel, columnMapping);

      return q;
    };

    // Count query. It never reads the electoral columns, and the lateral aggregate over
    // household_districts is per-row work Postgres cannot eliminate — so the join rides along
    // only when an active filter or rule actually references those fields, which keeps the
    // count's predicate identical to the data query's.
    const countNeedsElectoral = referencesElectoralAreas(filterModel, advModel);
    const countMatchingHouseholds = async (): Promise<number> => {
      const countResult = await applyFilters(this.getSelect(trx), countNeedsElectoral, needsStats)
        .select(({ fn }) => [fn.count(sql`DISTINCT households.id`).as('total')])
        .execute();
      return Number(countResult[0]?.['total'] || 0);
    };

    // A full scan calls this method once per batch and reads only `rows`. Running the DISTINCT
    // count on every batch would re-execute the whole predicate for a number the caller does not
    // use, so it is skipped and the batch's own size is reported instead (see the doc comment).
    const totalCount = isFullScan ? null : await countMatchingHouseholds();

    // Ids-only answer: the same predicate, selecting nothing beyond households.id. The grid sort
    // still applies (the ids feed record navigation, whose J/K order must match the grid), each
    // term re-resolved to a relation column — see idsOnlySortRef — and every ORDER BY column
    // repeated in GROUP BY, since grouping by households.id alone only covers households' own
    // columns. The laterals ride along only when a filter or a kept sort term reads them.
    if (input.idsOnly) {
      const sortTerms: { ref: string; dir: 'asc' | 'desc' }[] = [];
      for (const term of expandHouseholdSort(options.sortModel)) {
        const resolved = resolveHouseholdSortColumn(term.colId, areaSetFields);
        if (resolved == null) continue;
        const ref = idsOnlySortRef(resolved, areaSetFields);
        if (ref != null) sortTerms.push({ ref, dir: term.sort });
      }
      const sortNeedsElectoral = sortTerms.some((t) => t.ref.startsWith('hd_areas.'));
      let idsQuery = applyFilters(this.getSelect(trx), countNeedsElectoral || sortNeedsElectoral, needsStats)
        .select('households.id')
        .groupBy(['households.id', ...sortTerms.map((t) => t.ref)]);
      for (const t of sortTerms) idsQuery = idsQuery.orderBy(t.ref, t.dir);
      const idRows = await idsQuery
        // Deterministic tiebreak so equal sort keys cannot reshuffle between requests.
        .orderBy('households.id')
        .limit(input.idsOnly.limit)
        .execute();
      return { count: totalCount ?? idRows.length, rows: idRows };
    }

    // Data query
    const rows = await applyFilters(this.getSelect(trx), true, dataIncludesStats)
      .select([
        'households.id',
        'households.country',
        'households.zip',
        'households.state',
        'households.home_phone',
        'households.city',
        'households.apt',
        'households.street1',
        'households.street2',
        'households.street_num',
        'households.notes',
        // Replaces the three fixed text columns (district, precinct, ward). Both are selected, not
        // just filtered on, because the list builder's live preview evaluates the same rules
        // client-side against the returned rows — a field filtered server-side but not selected
        // previews wrong. See the pplcrm-lists skill.
        'hd_areas.electoral_area',
        'hd_areas.any_electoral_area',
        'households.geocoding_status',
        'households.do_not_contact',
        'households.updated_at',
      ])
      // Selected for the same preview-parity reason as the electoral columns above.
      .$if(dataIncludesStats, (qb) => qb.select(['hstats.last_knock_days']))
      // One more column per boundary map, so a workspace holding both a riding map and a ward map
      // gets a column for each instead of the two names joined into one string.
      .select(areaSetOuterSelects(areaSetColumns))
      .select(seatStatusSelect(seatSetId, seat.seatAreaNames, seat.setStampedAt, seat.setHasPolygons))
      .select((eb) => [
        eb
          .selectFrom('persons')
          .whereRef('persons.household_id', '=', 'households.id')
          .select(({ fn }) => [fn.count<number>('persons.id').as('persons_count')])
          .as('persons_count'),
        // Members for the grid's Members column — {id, name} so each name can link to
        // its person card. Ordered, empties dropped, one truncated one-liner on the client.
        eb
          .selectFrom('persons')
          .whereRef('persons.household_id', '=', 'households.id')
          .select(
            sql<{ id: string; name: string }[]>`coalesce(
              jsonb_agg(
                jsonb_build_object('id', persons.id, 'name', trim(concat_ws(' ', persons.first_name, persons.last_name)))
                order by persons.first_name, persons.last_name
              ) filter (where nullif(trim(concat_ws(' ', persons.first_name, persons.last_name)), '') is not null),
              '[]'::jsonb
            )`.as('members'),
          )
          .as('members'),
        // is_placeholder: true only for the one household stored on the tenant row
        eb
          .case()
          .when('tenants.placeholder_household_id', '=', eb.ref('households.id'))
          .then(true)
          .else(false)
          .end()
          .as('is_placeholder'),
      ])
      .select(() => [
        sql<string[]>`coalesce(array_remove(array_agg(CASE WHEN tags.type = 'tag' THEN tags.name END), null), '{}')`.as(
          'tags',
        ),
        sql<
          string[]
        >`coalesce(array_remove(array_agg(CASE WHEN tags.type = 'issue' THEN tags.name END), null), '{}')`.as('issues'),
      ])
      .groupBy([
        'households.id',
        'households.country',
        'households.zip',
        'households.state',
        'households.home_phone',
        'households.city',
        'households.apt',
        'households.street1',
        'households.street2',
        'households.street_num',
        'households.notes',
        'hd_areas.electoral_area',
        'hd_areas.any_electoral_area',
        ...areaSetRefs(areaSetColumns),
        ...(dataIncludesStats ? ['hstats.last_knock_days'] : []),
        'households.geocoding_status',
        'households.do_not_contact',
        'households.created_at',
        'households.updated_at',
        'households.campaign_id',
        'households.createdby_id',
        'households.boundary_checked_at',
        'households.updatedby_id',
        'households.file_id',
        'households.address_fp_street',
        'households.address_fp_full',
        'households.tenant_id',
        'tenants.placeholder_household_id',
      ])
      // The caller's sort is skipped during a full scan: the scan's own primary-key order is what
      // makes the keyset cursor below correct, and a second ORDER BY term ahead of it would let
      // batches repeat and skip rows. Nothing reads the row order of a membership scan.
      .$if(!isFullScan && !!options.sortModel?.length, (qb) =>
        expandHouseholdSort(options.sortModel).reduce((acc, sort) => {
          const col = resolveHouseholdSortColumn(sort.colId, areaSetFields);
          if (col == null) return acc;
          return acc.orderBy(col as ReferenceExpression<Models, 'households'>, sort.sort);
        }, qb),
      )
      // Last sort column on every path: the full scan's cursor needs it, and an ordinary page boundary
      // among rows with equal sort values would otherwise repeat or skip one.
      .orderBy('households.id')
      .$if(scanCursorId !== '', (qb) => qb.where('households.id', '>', scanCursorId))
      // Always bounded. This row carries two correlated subqueries and a jsonb_agg of members,
      // so an unpaged request (the old behaviour when startRow/endRow were absent) built that
      // for every household in the tenant. A full scan is still bounded; it just repeats the
      // batch, so that per-row work never happens for more than FULL_SCAN_BATCH_SIZE rows at once.
      .offset(page.offset)
      .limit(page.limit)
      .execute();

    return {
      rows,
      count: totalCount ?? rows.length,
    };
  }
}
