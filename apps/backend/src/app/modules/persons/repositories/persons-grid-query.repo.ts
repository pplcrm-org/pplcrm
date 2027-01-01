import type { ExpressionBuilder, JoinBuilder, RawBuilder, Transaction } from 'kysely';
import type { AnyEB, AnyQB } from '../../../lib/base.repo';
import { sql } from 'kysely';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import type { CustomField, SortModelType } from '../../../../../../../libs/common/src';
import { CUSTOM_FIELD_KEY_PREFIX, customFieldKey, readCustomFieldValues } from '../../../../../../../libs/common/src';
import type { ColumnMapping, JoinedQueryParams, QueryParams } from '../../../lib/base.repo';
import { BaseRepository } from '../../../lib/base.repo';
import type { FullScanBatch } from '../../../lib/paging';
import { FULL_SCAN_BATCH_SIZE, resolvePageWindow } from '../../../lib/paging';
import {
  areaSetLateralSelects,
  areaSetOuterSelects,
  areaSetRefs,
  electoralAreaSelects,
  listAreaSetColumns,
  resolveSeatContext,
  seatStatusExpression,
  seatStatusSelect,
  referencesElectoralAreas,
} from '../../households/electoral-areas';
import { CustomFieldsRepo } from '../../../lib/custom-fields.repo';
import { PERSON_OPTED_OUT_SQL } from '../../../lib/email-opt-outs.repo';
import { listMemberIds } from '../../../lib/list-campaign';
import { surveyIssueAnswers } from '../../../lib/survey-issues';
import {
  PERSON_STATS_RULE_FIELDS,
  personStatsLateral,
  personStatsMapping,
  referencesStatsFields,
} from '../../../lib/engagement-stats';

/** persons columns the grid may sort on — prefixed `persons.` in ORDER BY. */
const SORTABLE_PERSON_COLUMNS: readonly string[] = [
  'id',
  'first_name',
  'last_name',
  'email',
  'mobile',
  'home_phone',
  'notes',
  'household_id',
  'company_id',
  'created_at',
  'updated_at',
  'tenant_id',
  'createdby_id',
  'updatedby_id',
  'volunteer_status',
  'staff_status',
  'do_not_contact',
  'deceased_at',
  'senior',
];

/** households columns reachable through the join — prefixed `households.` in ORDER BY. */
const SORTABLE_PERSON_HOUSEHOLD_COLUMNS: readonly string[] = [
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
 * electoral columns belong to the lateral `hd_areas` relation; the fact/consent columns come off
 * the `cpf`/`csub` joins; the rest are computed selections with no bare `persons.` column.
 */
const SORTABLE_PERSON_ALIASES: readonly string[] = [
  'electoral_area',
  'any_electoral_area',
  'seat_status',
  'support_level',
  'voting_status',
  'subscription_status',
  'household_is_placeholder',
  'tags',
  'issues',
];

/**
 * The Name column's text, as `persons-grid.ts` builds it. Never NULL: a person without a name gives
 * an empty string.
 */
export const PERSON_NAME_SQL = `concat_ws(' ', nullif(btrim(persons.first_name), ''), nullif(btrim(persons.last_name), ''))`;

/** The Address column's text ("Apt 4 12 Elm St, Ottawa"), as `persons-grid.ts` builds it. Never NULL. */
export const PERSON_ADDRESS_SQL = `concat_ws(', ',
  nullif(concat_ws(' ',
    'Apt ' || nullif(btrim(households.apt), ''),
    nullif(btrim(households.street_num), ''),
    nullif(btrim(households.street1), ''),
    nullif(btrim(households.street2), '')
  ), ''),
  nullif(btrim(households.city), ''))`;

/**
 * The subscription status in the query's campaign. A person who unsubscribed from all email of the
 * organization is 'unsubscribed' in every campaign, also in one that has no row for them. NULL means
 * that the campaign never had their consent.
 */
const PERSON_SUBSCRIPTION_STATUS_SQL = `CASE WHEN ${PERSON_OPTED_OUT_SQL} THEN 'unsubscribed' ELSE csub.status END`;

/** Grid column → the database column its filter compares. */
const PERSON_TEXT_FILTER_COLUMNS: Readonly<Record<string, string>> = {
  first_name: 'persons.first_name',
  last_name: 'persons.last_name',
  email: 'persons.email',
  mobile: 'persons.mobile',
  company_name: 'companies.name',
  street_num: 'households.street_num',
  street1: 'households.street1',
  city: 'households.city',
  state: 'households.state',
  zip: 'households.zip',
};

/** Grid column → the SQL text its filter compares. Constants only: they are inserted as raw SQL. */
const PERSON_COMPUTED_FILTER_COLUMNS: Readonly<Record<string, string>> = {
  name: PERSON_NAME_SQL,
  address: PERSON_ADDRESS_SQL,
};

/** The activity-history columns, as the people queries select them from the stats lateral. */
const PERSON_STATS_REFS = PERSON_STATS_RULE_FIELDS.map((field) => `pstats.${field}` as const);

type CustomFieldColumns = Readonly<Record<string, ColumnMapping & { isText: boolean }>>;

/** How filters, rules and sorts read each custom field. The id comes from the database, never from the request. */
export function customFieldColumns(fields: readonly CustomField[]): CustomFieldColumns {
  return Object.fromEntries(
    fields.map(({ id, field_type }) => {
      const value = `(persons.custom_fields->>'${BigInt(id)}')`;
      const column = {
        // YYYY-MM-DD text sorts as dates do. The C collation keeps that true in every database.
        col: field_type === 'number' ? `${value}::numeric` : field_type === 'date' ? `${value} COLLATE "C"` : value,
        isCast: true,
        numeric: field_type === 'number',
        date: field_type === 'date',
        isText: field_type === 'text',
      };
      return [customFieldKey(id), column];
    }),
  );
}

/** The rows with a `custom_field_<id>` key for each custom field, and without the JSON column they came from. */
function spreadCustomFields(
  rows: Record<string, unknown>[],
  fields: readonly CustomField[],
): Record<string, unknown>[] {
  return rows.map(({ custom_fields, ...row }) => {
    const values = readCustomFieldValues(custom_fields);
    return { ...row, ...Object.fromEntries(fields.map(({ id }) => [customFieldKey(id), values[id] ?? null])) };
  });
}

/** The Name column shows first and last name together, so a sort on it is a sort on both. */
function expandPersonSort(sortModel: SortModelType[] | undefined): SortModelType[] {
  return (sortModel ?? []).flatMap((term) =>
    term.colId === 'name'
      ? [
          { colId: 'first_name', sort: term.sort },
          { colId: 'last_name', sort: term.sort },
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
 * `areaSetFields` is the set of per-boundary-map aliases this particular query selected. It is
 * checked by membership rather than by name shape for exactly the reason above: a sort saved
 * against a boundary map that has since been deleted names an alias the query no longer has.
 */
function resolvePersonSortColumn(colId: unknown, areaSetFields: ReadonlySet<string>): string | null {
  if (typeof colId !== 'string') return null;
  if (SORTABLE_PERSON_COLUMNS.includes(colId)) return `persons.${colId}`;
  if (SORTABLE_PERSON_HOUSEHOLD_COLUMNS.includes(colId)) return `households.${colId}`;
  if (colId === 'company_name') return 'companies.name';
  if (colId === 'address') return 'households.street1';
  if (SORTABLE_PERSON_ALIASES.includes(colId)) return colId;
  if (areaSetFields.has(colId)) return colId;
  return null;
}

/**
 * Re-resolve one data-query sort target for the ids-only query, which selects nothing but
 * `persons.id` — so an OUTPUT alias (how the data query sorts on `support_level`, `tags`,
 * `electoral_area`, …) resolves against nothing there and would make Postgres reject the query.
 * Aliases that name a plain joined column are mapped back to that column; the genuinely computed
 * ones (`tags`/`issues` are array_aggs, `household_is_placeholder` is a CASE) return null and the
 * term is skipped — for those rare sorts the ids come back in the remaining terms' order plus the
 * id tiebreak, a documented divergence rather than a failed request.
 */
function idsOnlySortRef(resolved: string, areaSetFields: ReadonlySet<string>): string | null {
  if (resolved.includes('.')) return resolved; // already a relation column (persons./households./companies.)
  switch (resolved) {
    case 'support_level':
      return 'cpf.support_level';
    case 'voting_status':
      return 'cpf.voting_status';
    case 'electoral_area':
      return 'hd_areas.electoral_area';
    case 'any_electoral_area':
      return 'hd_areas.any_electoral_area';
    default:
      return areaSetFields.has(resolved) ? `hd_areas.${resolved}` : null;
  }
}

export class PersonsGridQueryRepo extends BaseRepository<'persons'> {
  private readonly customFieldsRepo = new CustomFieldsRepo();

  constructor() {
    super('persons');
  }

  /**
   * The people grid's read, and the query a smart list's rules resolve through.
   *
   * Two shapes, and which one you get depends on `input.fullScan`:
   *
   * - Without it (every client request, because the tRPC router only ever fills `options`), the
   *   result is one page, capped at `MAX_PAGE_SIZE`, and `count` is the total number of matching
   *   people.
   * - With it (backend callers only — see `FullScanBatch`), the result is one batch of at most
   *   `FULL_SCAN_BATCH_SIZE` rows ordered by `persons.id`, starting after `fullScan.afterId`, and
   *   `count` is the size of that batch rather than the total. The caller loops until a short
   *   batch comes back. This is how list membership reads every matching person instead of the
   *   first 5000.
   */
  public async getAllWithAddress(
    input: {
      tenant_id: string;
      options?: QueryParams<'persons' | 'households' | 'tags' | 'map_peoples_tags'> & { issues?: string[] };
      tags?: string[];
      issues?: string[];
      /** Backend-only. Absent on every client-originated call; see `FullScanBatch`. */
      fullScan?: FullScanBatch;
      /**
       * Backend-only (set by `getMatchingIds`, never by client input — `getAllOptions` strips
       * unknown keys). Return only `persons.id` rows, in the caller's grid sort order, up to
       * `limit` — the ids-only answer "select all matching" and record navigation hold, where a
       * full row per match would be kilobytes each. `count` is still the true matched total, so
       * the caller can tell a capped answer from a complete one.
       */
      idsOnly?: { limit: number };
      /** Backend-only. Look at these people alone: whether they meet the conditions of an automation. */
      personIds?: readonly string[];
    },
    trx?: Transaction<Models>,
  ): Promise<{ rows: Record<string, unknown>[]; count: number }> {
    const options: JoinedQueryParams & {
      issues?: string[];
      listId?: string;
      campaignId?: string;
      volunteerStatus?: string[];
    } = input.options || {};
    const tenantId = input.tenant_id;
    const volunteerStatus = options.volunteerStatus?.map((s) => s.trim()).filter(Boolean);
    // Campaign-scoped facts join (§15): '0' matches no rows, so without an active
    // campaign the support/voting columns are simply NULL ("Unknown").
    const campaignId = options.campaignId ?? '0';
    // Which boundary set the single-valued `electoral_area` column reads — the campaign's own seat
    // set where it has one. Resolved once per request; null when the workspace has no map yet.
    // Also carries the areas the campaign represents and when its map was added, so the row can say
    // whether the person's household is inside that territory. See resolveSeatContext.
    const seat = await resolveSeatContext(trx ?? this.db, tenantId, options.campaignId ?? null);
    const seatSetId = seat.setId;
    const searchStr = this.normalizeSearch(options.searchStr);
    const tags = input.tags?.map((t) => t.trim().toLowerCase()).filter(Boolean);
    const issues = (input.issues || options.issues)?.map((i) => i.trim().toLowerCase()).filter(Boolean);
    const filterModel = (options.filterModel ?? {}) as Record<string, { op?: string; value?: unknown } | undefined>;
    const advModel =
      options.advancedFilterModel || (options.filterModel?.['tags_expression'] as typeof options.advancedFilterModel);
    // One column per boundary map the workspace holds, so a workspace with both a riding map and a
    // ward map gets a ward column of its own instead of both names crammed into `any_electoral_area`.
    // A full scan never returns these columns, so it reads the maps only when a filter or rule may
    // name one: without its map that filter would be dropped and the scan would match everyone.
    const areaSetColumns =
      input.fullScan != null && !referencesElectoralAreas(filterModel, advModel)
        ? []
        : await listAreaSetColumns(trx ?? this.db, tenantId, options.campaignId ?? null, seatSetId);
    const areaSetFields = new Set(areaSetColumns.map((column) => column.field));
    // A backend full scan reads fixed-size batches walked by primary key; everything else — which
    // is every request that arrived over tRPC — is clamped to one page as before.
    const isFullScan = input.fullScan != null;
    // A full scan returns no custom fields either, so it reads them only when a filter or rule names one.
    const customFields =
      isFullScan && !JSON.stringify([filterModel, advModel ?? null]).includes(CUSTOM_FIELD_KEY_PREFIX)
        ? []
        : await this.customFieldsRepo.list(tenantId, trx);
    const customColumns = customFieldColumns(customFields);
    // The activity-history rule fields (engagement-stats.ts). Every query here attaches their
    // lateral only when a filter or rule reads one, because Postgres then computes it for every
    // matching person, before the sort and LIMIT. A normal page still returns the columns (the list
    // builder's preview reads them): withPersonStats adds them for the people on the page.
    const needsStats = referencesStatsFields(filterModel, advModel, PERSON_STATS_RULE_FIELDS);
    const page = isFullScan ? { offset: 0, limit: FULL_SCAN_BATCH_SIZE } : resolvePageWindow(options);
    // The keyset cursor, flattened to a plain string so the guarded `.where` below needs neither a
    // cast nor a non-null assertion. An id is never the empty string, so '' means "no cursor".
    const scanCursorId = input.fullScan?.afterId ?? '';

    // Shared where clause builder. `includeLateral` controls the electoral lateral join: the data
    // query always carries it (the columns are selected), the count query only when a filter
    // actually reads them — see the count below. `includeStats` does the same for the
    // activity-history lateral (`pstats`).
    const applyFilters = <QB extends AnyQB>(qb: QB, includeLateral: boolean, includeStats: boolean) => {
      let q = qb
        .leftJoin('households', 'persons.household_id', 'households.id')
        .leftJoin('map_peoples_tags', 'map_peoples_tags.person_id', 'persons.id')
        .leftJoin('tags', 'tags.id', 'map_peoples_tags.tag_id')
        .leftJoin('companies', 'persons.company_id', 'companies.id')
        .leftJoin('tenants', 'tenants.id', 'persons.tenant_id')
        // The person's household's electoral geography. Lateral rather than a plain join because a
        // household is in several boundaries at once and a plain join would multiply the person row
        // by that number, which would make the tag/issue `array_agg` below repeat every tag. The
        // subquery aggregates with no GROUP BY, so it always returns exactly one row.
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
        // The activity-history stats (engagement-stats.ts) — all correlated scalar subqueries,
        // so like hd_areas it returns exactly one row per person and never multiplies the
        // tag/issue array_agg below.
        .$if(includeStats, (qb2) =>
          qb2.leftJoinLateral(
            (eb) => personStatsLateral(eb, campaignId),
            (join) => join.onTrue(),
          ),
        )
        .leftJoin('campaign_person_facts as cpf', (join) =>
          join
            .onRef('cpf.person_id', '=', 'persons.id')
            .on('cpf.tenant_id', '=', tenantId)
            .on('cpf.campaign_id', '=', campaignId),
        )
        // Email consent for this context (§15). At most one row per person
        // (uq_csub_campaign_person), so this adds no duplication. NULL = never
        // subscribed, which is how a "Subscriber status is subscribed" rule
        // correctly excludes people who never opted in.
        .leftJoin('campaign_subscriptions as csub', (join) =>
          join
            .onRef('csub.person_id', '=', 'persons.id')
            .on('csub.tenant_id', '=', tenantId)
            .on('csub.campaign_id', '=', campaignId),
        )
        .where('households.tenant_id', '=', tenantId)
        .$if(input.personIds != null, (q) => q.where('persons.id', 'in', [...(input.personIds ?? [])]))
        .$if(!!volunteerStatus?.length, (q) => q.where('persons.volunteer_status', 'in', volunteerStatus ?? []))
        .$if(!!options.listId, (qb) =>
          qb.where('persons.id', 'in', (eb: AnyEB) =>
            listMemberIds(eb, 'people', { tenant_id: tenantId, list_id: options.listId ?? '' }),
          ),
        )
        .$if(!!searchStr, (qb) => {
          const text = searchStr;
          // No index serves these: row-level security stops Postgres from using one for ILIKE.
          // Searching each table separately and combining the ids was slower at 100,000 people.
          return qb.where(
            sql<boolean>`(
            persons.first_name ILIKE ${text} OR
            persons.last_name ILIKE ${text} OR
            ${sql.raw(PERSON_NAME_SQL)} ILIKE ${text} OR
            persons.email ILIKE ${text} OR
            persons.mobile ILIKE ${text} OR
            households.city ILIKE ${text} OR
            (COALESCE(households.street_num, '') || ' ' || COALESCE(households.street1, '')) ILIKE ${text} OR
            companies.name ILIKE ${text} OR
            tags.name ILIKE ${text}
          )`,
          );
        });

      // Apply dynamic, operator-aware column filters
      for (const [field, column] of Object.entries(PERSON_TEXT_FILTER_COLUMNS)) {
        q = this.applyColumnFilter(q, column, filterModel[field], { keepBlanks: true });
      }
      for (const [field, expression] of Object.entries(PERSON_COMPUTED_FILTER_COLUMNS)) {
        q = this.applyCastColumnFilter(q, sql.raw(expression), filterModel[field], { keepBlanks: true });
      }
      q = this.applyCustomFieldFilters(q, customColumns, filterModel);
      // No `keepBlanks`: the menu's words are "is set, but not", the same rows a smart list matches.
      q = this.applyColumnFilter(q, 'cpf.support_level', filterModel['support_level']);
      q = this.applyColumnFilter(q, 'cpf.voting_status', filterModel['voting_status']);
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
        // The same, once per boundary map: "Ward is Ward 4" filters on the ward column alone
        // instead of a substring match against every area name joined together.
        for (const column of areaSetColumns) {
          q = this.applyColumnFilter(q, `hd_areas.${column.field}`, filterModel[column.field], {
            keepBlanks: true,
          });
        }
      }
      const tagLookup = {
        mapTable: 'map_peoples_tags',
        ownerColumn: 'person_id',
        recordRef: 'persons.id',
        tenantId,
      } as const;
      q = this.applyTagConditions(q, { tag: tags, issue: issues }, filterModel, tagLookup);

      // Apply advanced query builder filters if present
      const columnMapping = {
        first_name: { col: 'persons.first_name' },
        last_name: { col: 'persons.last_name' },
        name: { col: PERSON_NAME_SQL, isCast: true },
        address: { col: PERSON_ADDRESS_SQL, isCast: true },
        email: { col: 'persons.email' },
        mobile: { col: 'persons.mobile' },
        city: { col: 'households.city' },
        state: { col: 'households.state' },
        street1: { col: 'households.street1' },
        street_num: { col: 'households.street_num::text', isCast: true },
        zip: { col: 'households.zip' },
        tag: { tagLookup: { ...tagLookup, type: 'tag' as const } },
        tags: { tagLookup: { ...tagLookup, type: 'tag' as const } },
        issues: { tagLookup: { ...tagLookup, type: 'issue' as const } },
        survey_issues: { answerLookup: surveyIssueAnswers(campaignId) },
        company_name: { col: 'companies.name' },
        notes: { col: 'persons.notes' },
        preferred_contact: { col: 'persons.preferred_contact' },
        country: { col: 'households.country' },
        // Structured person status (§15) — the first-class replacements for the
        // retired `volunteer` / `staff` tags. NULL means "not one", which the
        // isEmpty / isNotEmpty operators read correctly.
        volunteer_status: { col: 'persons.volunteer_status' },
        staff_status: { col: 'persons.staff_status' },
        // Recorded at the door (§13), and compared as text like do_not_contact below.
        // `senior` is genuinely tri-state (NULL = nobody has asked), so its own cast is
        // enough. `deceased_at` is a DATE, and a rule asking "is deceased" wants a yes/no
        // — so the presence of the date is what gets cast, not the date itself.
        senior: { col: 'persons.senior::text', isCast: true },
        deceased: { col: '(persons.deceased_at IS NOT NULL)::text', isCast: true },
        // Campaign-scoped facts — resolved against options.campaignId above, so
        // a rule on these means "in the context this query is running in".
        subscription_status: { col: PERSON_SUBSCRIPTION_STATUS_SQL, isCast: true },
        support_level: { col: 'cpf.support_level' },
        voting_status: { col: 'cpf.voting_status' },
        // Booleans have to go through a text cast for the ILIKE-based operators;
        // the values a rule compares against are 'true' / 'false'.
        do_not_contact: { col: 'persons.do_not_contact::text', isCast: true },
        // Where the person lives, electorally. Two fields, because they answer two different
        // questions: `electoral_area` is the household's area in the campaign's own seat set, a
        // single value that compares exactly; `any_electoral_area` is every area the household is
        // in, joined together, which is what makes "everyone in precinct 12" expressible when
        // precincts are not the seat set. The second is a concatenation, so it answers `contains`
        // honestly and `equals` only for a household in exactly one area.
        //
        // Mapped only while the lateral join is present: without it a rule on these fields is
        // dropped by buildGroupExpression instead of producing a query naming a missing alias.
        ...(includeLateral
          ? {
              electoral_area: { col: 'hd_areas.electoral_area' },
              any_electoral_area: { col: 'hd_areas.any_electoral_area' },
              // And one field per boundary map, so a rule can name a single map exactly:
              // "Wards is Ward 4" rather than "all boundaries contains Ward 4", which would also
              // match a precinct that happens to be called Ward 4.
              ...Object.fromEntries(
                areaSetColumns.map((column) => [column.field, { col: `hd_areas.${column.field}` }]),
              ),
            }
          : {}),
        // Activity history (days since last gift/knock/open/event/shift, dollars this year,
        // active pledge). Mapped only while the pstats lateral is present, same rule as above.
        ...(includeStats ? personStatsMapping() : {}),
        ...customColumns,
      };
      q = this.applyAdvancedFilters(q, advModel, columnMapping);

      return q;
    };

    // Count query. It never reads the electoral columns, and the lateral aggregate over
    // household_districts is per-row work Postgres cannot eliminate — so the join rides along
    // only when an active filter or rule actually references those fields, which keeps the
    // count's predicate identical to the data query's.
    const countNeedsElectoral = referencesElectoralAreas(filterModel, advModel);
    const countMatchingPeople = async (): Promise<number> => {
      const countResult = await applyFilters(this.getSelect(trx), countNeedsElectoral, needsStats)
        .select(({ fn }) => [fn.count(sql`DISTINCT persons.id`).as('total')])
        .execute();
      return Number(countResult[0]?.['total'] || 0);
    };

    // A full scan calls this method once per batch and reads only `rows`. Running the DISTINCT
    // count on every batch would re-execute the whole predicate for a number the caller does not
    // use, so it is skipped and the batch's own size is reported instead (see the doc comment).
    const totalCount = isFullScan ? null : await countMatchingPeople();

    // Ids-only answer: the same predicate, but selecting nothing beyond persons.id. The grid sort
    // still applies (the ids feed record navigation, whose J/K order must match the grid), with
    // each term re-resolved to a relation column — see idsOnlySortRef — and every ORDER BY column
    // repeated in GROUP BY, since grouping by persons.id alone only covers persons' own columns.
    // The electoral lateral and the stats lateral ride along only when a filter or a kept sort
    // term actually reads them; the tag join always rides (it is part of the predicate), which is
    // what the GROUP BY dedupes.
    if (input.idsOnly) {
      const sortTerms: { ref: string | RawBuilder<unknown>; groupBy: string[]; dir: 'asc' | 'desc' }[] = [];
      for (const term of expandPersonSort(options.sortModel)) {
        const customColumn = customColumns[String(term.colId)];
        if (customColumn) {
          sortTerms.push({ ref: sql.raw(customColumn.col), groupBy: ['persons.custom_fields'], dir: term.sort });
          continue;
        }
        const resolved = resolvePersonSortColumn(term.colId, areaSetFields);
        if (resolved == null) continue;
        if (resolved === 'seat_status') {
          // Grouped by the columns that its CASE reads.
          const groupBy = ['hd_areas.electoral_area', 'hd_areas.electoral_area_code', 'households.boundary_checked_at'];
          const ref = seatStatusExpression(seatSetId, seat.seatAreas, seat.setStampedAt, seat.setHasPolygons);
          sortTerms.push({ ref, groupBy, dir: term.sort });
          continue;
        }
        if (resolved === 'subscription_status') {
          // Reads csub.status, and otherwise only columns of `persons`.
          const ref = sql.raw(PERSON_SUBSCRIPTION_STATUS_SQL);
          sortTerms.push({ ref, groupBy: ['csub.status'], dir: term.sort });
          continue;
        }
        const ref = idsOnlySortRef(resolved, areaSetFields);
        if (ref != null) sortTerms.push({ ref, groupBy: [ref], dir: term.sort });
      }
      const sortNeedsElectoral = sortTerms.some((t) => t.groupBy.some((ref) => ref.startsWith('hd_areas.')));
      let idsQuery = applyFilters(this.getSelect(trx), countNeedsElectoral || sortNeedsElectoral, needsStats)
        .select('persons.id')
        .groupBy(['persons.id', ...sortTerms.flatMap((t) => t.groupBy)]);
      for (const t of sortTerms) idsQuery = idsQuery.orderBy(t.ref, t.dir);
      const idRows = await idsQuery
        // Deterministic tiebreak so equal sort keys cannot reshuffle between requests.
        .orderBy('persons.id')
        .limit(input.idsOnly.limit)
        .execute();
      return { count: totalCount ?? idRows.length, rows: idRows };
    }

    // Data query
    const rows = await applyFilters(this.getSelect(trx), true, needsStats)
      .select((eb) => [
        'persons.id',
        'persons.first_name',
        'persons.last_name',
        'persons.email',
        'persons.mobile',
        'persons.notes',
        'persons.household_id',
        'persons.company_id',
        'companies.name as company_name',
        'households.country',
        'households.zip',
        'households.state',
        'persons.home_phone',
        'households.city',
        'households.street1',
        'households.street2',
        'households.street_num',
        'households.apt',
        eb
          .case()
          .when('tenants.placeholder_household_id', '=', eb.ref('persons.household_id'))
          .then(true)
          .else(false)
          .end()
          .as('household_is_placeholder'),
        'cpf.support_level',
        'cpf.voting_status',
        // Structured status + consent, so the list-builder's client-side preview
        // can evaluate the same rules the server does against the loaded rows.
        'persons.volunteer_status',
        'persons.staff_status',
        'persons.do_not_contact',
        'persons.deceased_at',
        'persons.senior',
        ...(customFields.length > 0 ? (['persons.custom_fields'] as const) : []),
        sql.raw<string | null>(PERSON_SUBSCRIPTION_STATUS_SQL).as('subscription_status'),
        // Selected as well as filtered on, because the list builder's live preview evaluates the
        // same rules client-side against these rows (see the pplcrm-lists skill).
        'hd_areas.electoral_area',
        'hd_areas.any_electoral_area',
        // One more column per boundary map, so the grid can show a ward column next to the riding
        // column instead of only the two of them joined into one string.
        ...areaSetOuterSelects(areaSetColumns),
        // Activity-history stats — selected as well as filtered on, because the list builder's
        // live preview evaluates the same rules client-side against these rows.
        ...(needsStats ? PERSON_STATS_REFS : []),
        // Whether this person's household is in the campaign's own territory. Reads the household
        // joined above, so a person with no household answers 'unknown' rather than a wrong 'no'.
        seatStatusSelect(seatSetId, seat.seatAreas, seat.setStampedAt, seat.setHasPolygons),
        sql<string[]>`coalesce(array_remove(array_agg(CASE WHEN tags.type = 'tag' THEN tags.name END), null), '{}')`.as(
          'tags',
        ),
        sql<
          string[]
        >`coalesce(array_remove(array_agg(CASE WHEN tags.type = 'issue' THEN tags.name END), null), '{}')`.as('issues'),
      ])
      .groupBy([
        'persons.id',
        'persons.first_name',
        'persons.last_name',
        'persons.email',
        'persons.mobile',
        'persons.notes',
        'persons.household_id',
        'persons.company_id',
        'persons.created_at',
        'persons.updated_at',
        'persons.tenant_id',
        'persons.createdby_id',
        'persons.updatedby_id',
        'companies.name',
        'households.country',
        'households.zip',
        'households.state',
        'persons.home_phone',
        'households.city',
        'households.street1',
        'households.street2',
        'households.street_num',
        'households.apt',
        'tenants.placeholder_household_id',
        'cpf.support_level',
        'cpf.voting_status',
        'persons.volunteer_status',
        'persons.staff_status',
        'persons.do_not_contact',
        'persons.deceased_at',
        'persons.senior',
        'csub.status',
        'hd_areas.electoral_area',
        'hd_areas.electoral_area_code',
        'hd_areas.any_electoral_area',
        ...areaSetRefs(areaSetColumns),
        ...(needsStats ? PERSON_STATS_REFS : []),
        // Grouped because the seat-status expression above reads it off the joined household row.
        'households.boundary_checked_at',
      ])
      // The caller's sort is skipped during a full scan: the scan's own primary-key order is what
      // makes the keyset cursor below correct, and a second ORDER BY term ahead of it would let
      // batches repeat and skip rows. Nothing reads the row order of a membership scan.
      .$if(!isFullScan && !!options.sortModel?.length, (qb) =>
        expandPersonSort(options.sortModel).reduce((acc, sort) => {
          const customColumn = customColumns[String(sort.colId)];
          if (customColumn) return acc.orderBy(sql.raw(customColumn.col), sort.sort);
          const col = resolvePersonSortColumn(sort.colId, areaSetFields);
          if (col == null) return acc;
          return acc.orderBy(col, sort.sort);
        }, qb),
      )
      // Last sort column on every path: the full scan's cursor needs it, and an ordinary page boundary
      // among rows with equal sort values would otherwise repeat or skip one.
      .orderBy('persons.id')
      .$if(scanCursorId !== '', (qb) => qb.where('persons.id', '>', scanCursorId))
      // Always paged. This used to be a `$if` on both fields being present, so a call with no
      // paging at all — which `persons.getAllWithAddress` accepts directly from any signed-in
      // caller — emitted no LIMIT clause and read every person in the workspace across the seven
      // joins above. A full scan is still paged; it just repeats the page.
      .offset(page.offset)
      .limit(page.limit)
      .execute();

    const withStats = isFullScan || needsStats ? rows : await this.withPersonStats(rows, tenantId, campaignId, trx);
    const pageRows = customFields.length > 0 ? spreadCustomFields(withStats, customFields) : withStats;
    return { count: totalCount ?? rows.length, rows: pageRows };
  }

  /** Adds the activity-history columns to one page of people, reading only those people. */
  private async withPersonStats(
    rows: Record<string, unknown>[],
    tenantId: string,
    campaignId: string,
    trx?: Transaction<Models>,
  ): Promise<Record<string, unknown>[]> {
    if (rows.length === 0) return rows;
    const ids = rows.map((row) => String(row['id']));
    const people: AnyQB = this.getSelect(trx);
    const stats: Record<string, unknown>[] = await people
      .leftJoinLateral(
        (eb) => personStatsLateral(eb, campaignId),
        (join) => join.onTrue(),
      )
      .select(['persons.id', ...PERSON_STATS_REFS])
      .where('persons.tenant_id', '=', tenantId)
      .where('persons.id', 'in', ids)
      .execute();
    const statsById = new Map(stats.map((stat) => [String(stat['id']), stat]));
    return rows.map((row) => ({ ...row, ...statsById.get(String(row['id'])) }));
  }
}
