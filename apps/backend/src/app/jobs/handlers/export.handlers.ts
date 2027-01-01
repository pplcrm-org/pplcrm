import { exportReadyEmail } from '../../lib/mail/messages/staff';
import type { AliasedRawBuilder, ExpressionBuilder, JoinBuilder, Kysely, RawBuilder, Transaction } from 'kysely';
import { sql } from 'kysely';
import { Readable } from 'stream';
import type { CustomField } from '../../../../../../libs/common/src';
import { customFieldIdOf, customFieldKey } from '../../../../../../libs/common/src';
import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { logger } from '../../logger';
import type { AnyQB } from '../../lib/base.repo';
import { escapeLike } from '../../lib/like-escape';
import { ExportsRepo } from '../../modules/exports/repositories/exports.repo';
import { CsvTransformStream } from '../../lib/csv-stream';
import { exportFailureText } from '../../lib/failure-text';
import { notificationEnabled } from '../../lib/profile-preferences';
import { findUserToNotify } from '../../lib/tenant-members';
import {
  LONG_STATEMENT_TIMEOUT_MS,
  WHOLE_WORKSPACE_STATEMENT_TIMEOUT_MS,
  executeWithStatementTimeout,
  withStatementTimeout,
} from '../../lib/statement-timeout';
import { StorageService } from '../../lib/storage.service';
import { sendMailOrDrop } from '../../lib/mail/send-or-drop';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { UserActivityRepo, isNotGiftCopy } from '../../lib/user-activity.repo';
import type { JobFailureHook } from '../../lib/jobs/job-failure-hook';
import type { JobPayloadOf } from '../../lib/jobs/job-payloads';
import {
  ALLOWED_EXPORT_TABLES,
  ELECTORAL_AREA_EXPORT_TABLE,
  EXPORT_COMPUTED_COLUMNS,
  EXPORT_TABLE_COLUMNS,
  electoralExportColumns,
  isComputedPersonColumn,
  QUICKBOOKS_EXPORT_ENTITY,
  QUICKBOOKS_JOURNAL_COLUMNS,
  type ComputedPersonColumn,
  resolveExportColumns,
  type ElectoralExportColumn,
} from '../../modules/exports/export-tables';
import { exportFilterProblem } from '../../modules/exports/export-filters';
import { resolveCampaignPin } from '../../lib/campaign-pin';
import { runWithTenant } from '../../lib/tenant-context';
import { FULL_SCAN_BATCH_SIZE } from '../../lib/paging';
import { CustomFieldsRepo } from '../../lib/custom-fields.repo';
import {
  PERSON_ADDRESS_SQL,
  PERSON_NAME_SQL,
  customFieldColumns,
} from '../../modules/persons/repositories/persons-grid-query.repo';
import { PersonsRepo } from '../../modules/persons/repositories/persons.repo';
import { householdNotPlaceholderCondition } from '../../modules/households/repositories/households-grid-query.repo';
import { HouseholdRepo } from '../../modules/households/repositories/households.repo';
import { CompaniesRepo } from '../../modules/companies/repositories/companies.repo';
import { TagsRepo } from '../../modules/tags/repositories/tags.repo';
import { TasksRepo, taskArchiveCondition } from '../../modules/tasks/repositories/tasks.repo';
import { ListsRepo } from '../../modules/lists/repositories/lists.repo';
import { NewslettersRepo } from '../../modules/newsletters/repositories/newsletters.repo';
import { TeamsRepo } from '../../modules/teams/repositories/teams.repo';
import { AuthUsersRepo, userNotDeletedCondition } from '../../modules/auth/repositories/authusers.repo';
import {
  VolunteerEventsRepo,
  eventArchiveCondition,
} from '../../modules/volunteer-events/repositories/volunteer-events.repo';
import { WebFormsRepo } from '../../modules/web-forms/repositories/web-forms.repo';
import { stripeJournalRows, type JournalRow } from '../../modules/donations/stripe-journal';
import { DonationsRepo } from '../../modules/donations/repositories/donations.repo';
import { WorkflowsRepo } from '../../modules/workflows/repositories/workflows.repo';

/** What each exported table is called on its own page. */
const EXPORT_NAMES: Readonly<Record<string, string>> = {
  persons: 'people',
  authusers: 'users',
  volunteer_events: 'shifts',
  web_forms: 'forms',
  workflows: 'automations',
  user_activity: 'the activity log',
};

const storageService = new StorageService();
const mailService = new TransactionalEmailService({ defaultAudience: 'staff' });
const userActivityRepo = new UserActivityRepo();
const personsRepo = new PersonsRepo();
const householdsRepo = new HouseholdRepo();
const donationsRepo = new DonationsRepo();

type ExportJobOptions = JobPayloadOf<'export_csv'>['options'];

/**
 * True when the queued options carry any server-side filter the grid was applying when the user
 * clicked export. The whole-table streaming path applies none of them, so a filtered export MUST
 * route its row selection through the entity's own grid query instead — the export dialog
 * promises "all matching rows", and a file containing the whole tenant table is both wrong data
 * and a data-egress surprise.
 */
function hasGridFilters(opts: ExportJobOptions): boolean {
  const filterModelKeys = opts.filterModel ? Object.keys(opts.filterModel).length : 0;
  return Boolean(
    opts.searchStr?.trim() ||
    opts.tags?.length ||
    opts.issues?.length ||
    filterModelKeys > 0 ||
    opts.advancedFilterModel != null ||
    opts.listId ||
    opts.volunteerStatus?.length ||
    opts.staffStatus?.length ||
    opts.includeArchived,
  );
}

/**
 * One page of matching rows from each simple entity's list query, so a filtered export can never
 * disagree with the list about which rows match. Most override `getAllWithCounts` with their
 * filters. Tasks, newsletters and volunteer events keep them in a method of their own, and their
 * `getAllWithCounts` is the base one, which filters nothing.
 *
 * The `as never` on options mirrors the deliveries controller: these repos each declare their own
 * `QueryParams<...>` union for the options bag, and the validated payload options are a plain
 * superset of every one of them.
 */
const FILTERED_PAGE_FETCHERS: Record<
  string,
  (
    tenantId: string,
    options: Record<string, unknown>,
    trx: Transaction<Models>,
  ) => Promise<{ rows: Record<string, unknown>[] }>
> = {
  companies: (tenant_id, options, trx) =>
    new CompaniesRepo().getAllWithCounts({ tenant_id, options: options as never }, trx),
  tags: (tenant_id, options, trx) => new TagsRepo().getAllWithCounts({ tenant_id, options: options as never }, trx),
  tasks: (tenant_id, options, trx) =>
    options['includeArchived'] === true
      ? new TasksRepo().getAllArchivedWithCount(tenant_id, options as never, trx)
      : new TasksRepo().getAllExcludingArchivedWithCount(tenant_id, options as never, trx),
  lists: (tenant_id, options, trx) => new ListsRepo().getAllWithCounts({ tenant_id, options: options as never }, trx),
  newsletters: (tenant_id, options, trx) => new NewslettersRepo().getAllWithCount(tenant_id, options as never, trx),
  teams: (tenant_id, options, trx) => new TeamsRepo().getAllWithCounts({ tenant_id, options: options as never }, trx),
  authusers: (tenant_id, options, trx) =>
    new AuthUsersRepo().getAllWithCounts({ tenant_id, options: options as never }, trx),
  volunteer_events: (tenant_id, options, trx) =>
    new VolunteerEventsRepo().getAllEventsWithCount({ tenant_id, options: options as never }, trx),
  web_forms: (tenant_id, options, trx) =>
    new WebFormsRepo().getAllWithCounts({ tenant_id, options: options as never }, trx),
  workflows: (tenant_id, options, trx) =>
    new WorkflowsRepo().getAllWithCounts({ tenant_id, options: options as never }, trx),
  donations: (tenant_id, options, trx) => donationsRepo.getAllWithCounts({ tenant_id, options: options as never }, trx),
};

/**
 * Tables whose page leaves out some records, with the page's own condition: archived tasks and
 * past events unless they are asked for, and deleted users and the household for people without an
 * address always. An export with no filters applies it here; a filtered one gets it from the page's query.
 */
const PAGE_CONDITIONS: Readonly<Record<string, (archived: boolean) => RawBuilder<boolean>>> = {
  tasks: taskArchiveCondition,
  volunteer_events: eventArchiveCondition,
  authusers: userNotDeletedCondition,
  households: householdNotPlaceholderCondition,
};

/**
 * Yield the ids of every row the grid's own query matches, in batches.
 *
 * `persons` and `households` walk by primary key through the repositories' backend-only
 * `fullScan` argument — the same mechanism smart-list membership uses — so batches can neither
 * repeat nor skip rows regardless of the saved sort. The other tables page their list query by
 * offset windows, ordered by the saved sort and then by id, so rows with equal sort values keep
 * their place from one window to the next.
 */
async function* matchingIdBatches(
  db: Kysely<Models>,
  table: string,
  entity: string | null | undefined,
  tenantId: string,
  opts: ExportJobOptions,
  userId: string | null | undefined,
): AsyncGenerator<string[]> {
  if (table === 'persons' || table === 'households') {
    const { tags, ...queryParams } = opts;
    // The page's query reads the campaign of its caller, and a job has none. So it runs with the
    // campaign of the person who asked for the file: a list filter then follows it, as on the page.
    const pin = await resolveExportCampaignPin(db, tenantId, userId);
    let afterId: string | null = null;
    for (;;) {
      const fullScan = { afterId };
      const options = queryParams as never;
      const batch = await runWithTenant(
        tenantId,
        () =>
          withStatementTimeout(db, LONG_STATEMENT_TIMEOUT_MS, (trx) =>
            table === 'persons'
              ? personsRepo.getAllWithAddress({ tenant_id: tenantId, options, tags, fullScan }, trx)
              : householdsRepo.getAllWithPeopleCount({ tenant_id: tenantId, options, tags, fullScan }, trx),
          ),
        pin,
      );
      // `ids` is annotated to break a type-inference cycle: the narrowed type of `afterId` at the
      // repo call would otherwise depend on lastId → ids → batch → afterId (TS7022).
      const ids: string[] = batch.rows.map((row) => String(row['id'] ?? '')).filter((id) => id.length > 0);
      if (ids.length > 0) yield ids;
      if (batch.rows.length < FULL_SCAN_BATCH_SIZE) return;
      const lastId: string = ids.at(-1) ?? '';
      // Termination guarantee, same as scanMatchingPersonIds in the lists controller: the scan
      // orders by id and asks for ids strictly greater than the cursor, so it always advances.
      if (lastId === '' || lastId === afterId) return;
      afterId = lastId;
    }
  }

  const fetchPage = FILTERED_PAGE_FETCHERS[table];
  if (!fetchPage) throw new Error(`No grid query for filtered export of: ${table}`);
  // Only the filters and the sort come from the request. Its own paging would override the windows
  // below, and its column list could leave out the id this function reads.
  const { limit: _limit, offset: _offset, columns: _columns, orderBy: _orderBy, groupBy: _groupBy, ...filters } = opts;
  const baseOptions: Record<string, unknown> = {
    ...filters,
    sortModel: [...(opts.sortModel ?? []).filter((term) => term?.colId), { colId: 'id', sort: 'asc' }],
    // Tags and issues share the tags table, told apart by `type`; the tags repo reads it from options.
    ...(table === 'tags' ? { type: entity === 'issues' ? 'issue' : 'tag' } : {}),
  };
  for (let startRow = 0; ; startRow += FULL_SCAN_BATCH_SIZE) {
    const window = { startRow, endRow: startRow + FULL_SCAN_BATCH_SIZE };
    const page = await withStatementTimeout(db, LONG_STATEMENT_TIMEOUT_MS, (trx) =>
      fetchPage(tenantId, { ...baseOptions, ...window }, trx),
    );
    const ids = page.rows.map((row) => String(row['id'] ?? '')).filter((id) => id.length > 0);
    if (ids.length > 0) yield ids;
    if (page.rows.length < FULL_SCAN_BATCH_SIZE) return;
  }
}

/** The ids of an export of selected rows, each once, in batches the size of the other source's. */
function* selectedIdBatches(selectedIds: readonly string[]): Generator<string[]> {
  const ids = [...new Set(selectedIds)];
  for (let i = 0; i < ids.length; i += FULL_SCAN_BATCH_SIZE) yield ids.slice(i, i + FULL_SCAN_BATCH_SIZE);
}

/**
 * The rows of a FILTERED export, or of one of selected rows, in bounded batches. The ids come from
 * the entity's grid query (exactly the filters the grid showed) or from the selection, and the
 * export's allow-listed column query then reads those rows by id. That query holds the workspace,
 * campaign and archive limits, so an id in a selection opens nothing the requester may not read.
 * Peak memory is one batch of rows, never the table. Row order follows
 * the id batches, so a filtered file is ordered by the entity query's scan order rather than the
 * saved grid sort — correct rows over cosmetic order.
 */
async function* rowsWithIds(
  db: Kysely<Models>,
  columnQuery: AnyQB,
  idBatches: AsyncIterable<string[]> | Iterable<string[]>,
): AsyncGenerator<Record<string, unknown>> {
  for await (const ids of idBatches) {
    const rows = await executeWithStatementTimeout<Record<string, unknown>>(
      db,
      LONG_STATEMENT_TIMEOUT_MS,
      columnQuery.where('id', 'in', ids),
    );
    const byId = new Map(rows.map((row) => [String(row['id']), row]));
    for (const id of ids) {
      const row = byId.get(id);
      if (row) yield row;
    }
  }
}

/**
 * Export tables whose rows belong to exactly one campaign context (Campaigns §15). Mirrors the
 * campaign-scoped subset of `CAMPAIGN_SCOPED_TABLES` in `lib/base.repo.ts`; the shared rolodex
 * (persons, households, companies, tags, tasks, teams, workflows) is tenant-wide and unscoped.
 */
const CAMPAIGN_SCOPED_EXPORT_TABLES: ReadonlySet<string> = new Set<string>(['lists', 'newsletters', 'web_forms']);

/**
 * The campaign this export must be restricted to, or null when the requester may read every
 * campaign in the tenant.
 *
 * Ordinary reads get this pin from `runWithTenant(..., pinnedCampaign)` in `src/trpc.ts`, but the
 * background worker never enters that context — it runs on a raw Kysely handle with no request
 * behind it. So a campaign-restricted Editor who queued an export of lists, newsletters or forms
 * received the whole tenant's rows. Re-derive the same pin here, from the requester's stored
 * assignment (never from the job payload), using the same office-campaign fallback the middleware
 * uses for an unassigned non-admin.
 */
async function resolveExportCampaignPin(
  db: Kysely<Models>,
  tenantId: string,
  userId: string | null | undefined,
): Promise<string | null> {
  if (!userId) return null;

  const user = await db
    .selectFrom('authusers')
    .select(['role', 'campaign_id'])
    .where('tenant_id', '=', tenantId)
    .where('id', '=', userId)
    .executeTakeFirst();

  if (!user) return null;
  return resolveCampaignPin(db, { tenant_id: tenantId, role: user.role, campaign_id: user.campaign_id });
}

/**
 * The boundary maps this workspace holds, turned into export columns.
 *
 * Ordered so the CSV is stable between runs: seat areas (ridings, wards, congressional districts —
 * the ones people actually organize around) first, then by label, then by id to break a tie between
 * two maps sharing a label. Without a total order Postgres is free to return the maps in any order
 * and the column order of the file would change from one export to the next.
 */
async function resolveElectoralExportColumns(
  db: Kysely<Models>,
  tenantId: string,
  reservedHeaders: readonly string[],
): Promise<ElectoralExportColumn[]> {
  const sets = await db
    .selectFrom('boundary_sets')
    .select(['id', 'label'])
    .where('tenant_id', '=', tenantId)
    .orderBy(sql`(role = 'seat_area')`, 'desc')
    .orderBy('label', 'asc')
    .orderBy('id', 'asc')
    .execute();

  return electoralExportColumns(
    sets.map((set) => ({ id: String(set.id), label: set.label })),
    reservedHeaders,
  );
}

/** One custom field of a person as a column of the file: its key, its heading and its SQL. */
interface CustomFieldExportColumn {
  readonly key: string;
  readonly header: string;
  readonly value: RawBuilder<string | null>;
}

/** The headings are made as those of boundary maps are, and differ from every column of the people table. */
function customFieldExportColumns(fields: readonly CustomField[]): CustomFieldExportColumn[] {
  const reserved = [...(EXPORT_TABLE_COLUMNS['persons'] ?? []), ...EXPORT_COMPUTED_COLUMNS.persons];
  const named = electoralExportColumns(
    fields.map(({ id, name }) => ({ id, label: name })),
    reserved,
  );
  return fields.map(({ id, name, field_type }, index) => {
    const stored = sql<string | null>`persons.custom_fields->>${sql.lit(id)}`;
    return {
      key: customFieldKey(id),
      header: named[index]?.header ?? name,
      value:
        field_type === 'boolean'
          ? sql<string | null>`CASE ${stored} WHEN 'true' THEN 'Yes' WHEN 'false' THEN 'No' END`
          : stored,
    };
  });
}

/** One value of the household of the person being exported. `value` is a constant from this file or the People grid. */
const ofPersonsHousehold = (value: string): RawBuilder<string | null> =>
  sql<string | null>`(SELECT ${sql.raw(value)} FROM households
    WHERE households.id = persons.household_id AND households.tenant_id = persons.tenant_id)`;

/** The People grid's Name and Address columns, with the same text the grid shows, and the parts of the address. */
const PERSON_COMPUTED_COLUMNS: Readonly<Record<ComputedPersonColumn, RawBuilder<string | null>>> = {
  name: sql<string | null>`${sql.raw(PERSON_NAME_SQL)}`,
  address: ofPersonsHousehold(PERSON_ADDRESS_SQL),
  street_num: ofPersonsHousehold('households.street_num'),
  apt: ofPersonsHousehold('households.apt'),
  street1: ofPersonsHousehold('households.street1'),
  street2: ofPersonsHousehold('households.street2'),
  city: ofPersonsHousehold('households.city'),
  state: ofPersonsHousehold('households.state'),
  zip: ofPersonsHousehold('households.zip'),
  country: ofPersonsHousehold('households.country'),
};

/**
 * What a sort on one grid column orders the export by, following the grid. Empty for a column the
 * export query does not have, such as a count or a tag list: an unknown name would make Postgres
 * refuse the query and fail the whole export, so the file is left in its default order instead.
 */
function exportSortTargets(
  table: string,
  colId: string,
  customFields: readonly CustomField[],
): Array<string | RawBuilder<string | null>> {
  const customColumn = customFieldColumns(customFields)[colId];
  if (customColumn) return [sql.raw(customColumn.col)];
  if (EXPORT_TABLE_COLUMNS[table]?.includes(colId)) return [colId];
  if (table === 'persons' && colId === 'name') return ['first_name', 'last_name'];
  if (table === 'persons' && colId === 'address') return [ofPersonsHousehold('households.street1')];
  if (table === 'households' && colId === 'household') return ['street1', 'street_num'];
  return [];
}

/**
 * The export's column query, run on `db`: allow-listed columns, tenant and campaign scope, sort.
 * Changes `csvColumns`: a households export gets one more entry per boundary map, and in a people export
 * the names of the custom fields replace their keys.
 */
async function buildExportQuery(
  db: Kysely<Models>,
  payload: JobPayloadOf<'export_csv'>,
  table: string,
  csvColumns: string[],
): Promise<AnyQB> {
  const tenantId = payload.tenant_id;
  const opts = payload.options;

  // The gift list is always read by id (see `readsByIds`), so the page's own query orders the rows. The page shows an
  // admin the gifts of every campaign, whichever one is open, and so does the file.
  if (table === 'donations') {
    const pinned = await resolveExportCampaignPin(db, tenantId, payload.user_id);
    if (payload.entity === QUICKBOOKS_EXPORT_ENTITY) {
      if (!payload.quickbooks) throw new Error('A QuickBooks export needs its settings');
      return donationsRepo.quickBooksJournal(db, tenantId, pinned, payload.quickbooks);
    }
    return donationsRepo.exportRows(db, tenantId, pinned).select(csvColumns);
  }

  // The export query is assembled dynamically across heterogeneous tables and joins,
  // which Kysely cannot express statically — the builder is intentionally untyped here.
  let query: AnyQB;
  const customFields = table === 'persons' ? await new CustomFieldsRepo().list(tenantId) : [];

  if (table === 'user_activity') {
    query = db
      .selectFrom('user_activity')
      .innerJoin('authusers', 'authusers.id', 'user_activity.user_id')
      .select([
        'user_activity.id',
        'user_activity.created_at',
        sql`TRIM(CONCAT(authusers.first_name, ' ', COALESCE(authusers.last_name, '')))::text`.as('user'),
        'authusers.email',
        'user_activity.activity',
        'user_activity.entity',
        'user_activity.entity_id',
        'user_activity.quantity',
        'user_activity.metadata',
      ])
      .where('user_activity.tenant_id', '=', tenantId)
      .where(isNotGiftCopy);

    if (opts.userId) {
      query = query.where('user_activity.user_id', '=', opts.userId);
    }
    if (opts.entity) {
      query = query.where('user_activity.entity', 'in', getEntityFilterValues(opts.entity));
    }
    if (opts.activity) {
      query = query.where('user_activity.activity', '=', opts.activity);
    }
    if (opts.searchStr) {
      const search = `%${escapeLike(opts.searchStr.trim().toLowerCase())}%`;
      query = query.where((eb: ExpressionBuilder<Models, 'user_activity' | 'authusers'>) =>
        eb.or([
          eb('authusers.first_name', 'ilike', search),
          eb('authusers.last_name', 'ilike', search),
          eb('user_activity.entity', 'ilike', search),
          eb('user_activity.activity', 'ilike', search),
        ]),
      );
    }
  } else {
    // The table and its column list are both resolved at runtime, so Kysely cannot type the
    // selection — hence AnyQB, the workspace's alias for a deliberately untyped query builder.
    const customColumns = customFieldExportColumns(customFields);
    const { everything } = resolveExportColumns(table, Array.isArray(payload.columns) ? payload.columns : []);
    // A field that was deleted has no column. A file of everything ends with all the custom fields.
    const wanted = csvColumns.filter(
      (name) => customFieldIdOf(name) === null || customColumns.some(({ key }) => key === name),
    );
    if (everything) wanted.push(...customColumns.map(({ key }) => key));
    csvColumns.splice(0, csvColumns.length, ...wanted);
    // `csvColumns` is not free-form: it comes from EXPORT_TABLE_COLUMNS, which the export-tables
    // spec checks against information_schema on every run.
    let dynamic: AnyQB = db.selectFrom(table as keyof Models);
    // The columns to select. Starts as the allow-listed table columns; a households export then
    // appends one aggregate per boundary map.
    const selectList: Array<string | AliasedRawBuilder<string | null, string>> = csvColumns.map((column, index) => {
      const custom = customColumns.find(({ key }) => key === column);
      if (custom) {
        csvColumns[index] = custom.header;
        return custom.value.as(custom.header);
      }
      return isComputedPersonColumn(table, column) ? PERSON_COMPUTED_COLUMNS[column].as(column) : column;
    });

    // A households CSV used to carry `district`, `precinct` and `ward` as plain columns of the
    // table, and lost them when electoral geography moved into `household_districts`. Restore
    // them here as one column per boundary map the workspace holds — see `electoralExportColumns`
    // in modules/exports/export-tables.ts for why one column per map rather than one column
    // listing every area.
    //
    // This costs nothing and calls nothing: the areas are rows already on file, written either by
    // point-in-polygon matching (pure processor work) or straight out of an imported file. No
    // geocoding, no external service, no per-address billing is involved in exporting them.
    if (table === ELECTORAL_AREA_EXPORT_TABLE) {
      const areaColumns = await resolveElectoralExportColumns(db, tenantId, csvColumns);
      if (areaColumns.length > 0) {
        // A lateral aggregate, not a join: a household sits in several boundaries at once, so a
        // plain join would emit one CSV row per boundary per household. Aggregating with no
        // GROUP BY yields exactly one row per household, including households that match no
        // boundary at all (their cells are simply empty). The subquery is correlated on both
        // household_id and tenant_id, so it stays tenant-scoped.
        dynamic = dynamic.leftJoinLateral(
          (eb: ExpressionBuilder<Models, 'households'>) =>
            eb
              .selectFrom('household_districts as hd')
              .whereRef('hd.household_id', '=', 'households.id')
              .whereRef('hd.tenant_id', '=', 'households.tenant_id')
              .select(
                areaColumns.map((column) =>
                  sql<string | null>`max(hd.name) filter (where hd.set_id = ${column.setId})`.as(column.alias),
                ),
              )
              .as('hd_areas'),
          (join: JoinBuilder<Models, 'households'>) => join.onTrue(),
        );
        for (const column of areaColumns) {
          // Referenced through the safe alias and renamed to the map's label only at the outer
          // level, so a label with spaces or punctuation never has to be a SQL identifier twice.
          selectList.push(sql<string | null>`hd_areas.${sql.raw(column.alias)}`.as(column.header));
          csvColumns.push(column.header);
        }
      }
    }

    query = dynamic.select(selectList).where('tenant_id', '=', tenantId);

    const pageCondition = PAGE_CONDITIONS[table];
    if (pageCondition) query = query.where(pageCondition(opts.includeArchived === true));

    // Campaigns §15 — restrict a campaign-pinned requester to their own campaign's rows, and
    // anyone else to the campaign they asked for.
    if (CAMPAIGN_SCOPED_EXPORT_TABLES.has(table)) {
      const campaignId = (await resolveExportCampaignPin(db, tenantId, payload.user_id)) ?? opts.campaignId;
      if (campaignId) {
        query = query.where('campaign_id', '=', campaignId);
      }
    }

    // Tags and issues share the tags table, told apart by `type`. An export of one never holds the other.
    if (table === 'tags') {
      query = query.where('type', '=', payload.entity === 'issues' ? 'issue' : 'tag');
    }

    // No searchStr handling here: search — like every other grid filter — is applied by
    // routing row selection through the entity's own grid query below (hasGridFilters). The
    // old best-effort ilike over 2-3 hard-coded columns both missed columns the real search
    // covers and was the ONLY filter this job applied, so a tag/column/list-filtered export
    // silently contained the whole table.
  }

  // Apply sort
  const sortTerms = (opts.sortModel ?? []).flatMap((term) =>
    exportSortTargets(table, term?.colId ?? '', customFields).map((target) => ({ target, desc: term.sort === 'desc' })),
  );
  if (sortTerms.length > 0) {
    for (const { target, desc } of sortTerms) query = query.orderBy(target, desc ? 'desc' : 'asc');
  } else {
    const sortCol = table === 'user_activity' ? 'user_activity.created_at' : 'created_at';
    query = query.orderBy(sortCol, 'desc');
  }
  return query;
}

/** Whether the export row still exists and has not been failed by the stale-export sweep. */
/** Reads on from `rows` when the query has given its last row. */
async function* followedBy(query: AsyncIterable<unknown>, rows: readonly JournalRow[]): AsyncGenerator<unknown> {
  yield* query;
  yield* rows;
}

async function exportStillWanted(exportsRepo: ExportsRepo, exportId: string, tenantId: string): Promise<boolean> {
  const row = await exportsRepo.getById(exportId, tenantId);
  return row != null && row.status !== 'failed';
}

export async function handleExportCsv(payload: JobPayloadOf<'export_csv'>, db: Kysely<Models>): Promise<void> {
  const exportsRepo = new ExportsRepo();
  const exportId = payload.export_id;
  const tenantId = payload.tenant_id;
  try {
    // Make sure we're exporting one of the allowed tables
    const table = payload.table || payload.entity || '';
    if (!ALLOWED_EXPORT_TABLES.has(table)) throw new Error(`Invalid export entity: ${table}`);

    // Resolve the columns BEFORE building the query: the allow-list gates the SQL select, not
    // just the CSV header. Gating only the header would still read the forbidden values out of
    // Postgres, and an explicitly named column (`columns: ['email','password']`) would have been
    // emitted verbatim.
    const requestedCols: string[] = Array.isArray(payload.columns) ? payload.columns : [];
    const isQuickBooks = payload.entity === QUICKBOOKS_EXPORT_ENTITY;
    const { columns: csvColumns, dropped }: { columns: string[]; dropped: string[] } = isQuickBooks
      ? { columns: [...QUICKBOOKS_JOURNAL_COLUMNS], dropped: [] }
      : resolveExportColumns(table, requestedCols);
    if (csvColumns.length === 0) throw new Error(`No exportable columns for: ${table}`);
    if (dropped.length > 0) {
      logger.warn({ exportId, table, dropped }, 'Export dropped columns that are not exportable');
    }

    // Mark as processing. No row matched: the user deleted the export before the job started.
    if (!(await exportsRepo.updateStatus(exportId, tenantId, 'processing'))) {
      logger.info({ exportId, tenantId }, 'Export was deleted before its job ran; nothing to do');
      return;
    }

    // Fetch all rows for the entity
    const opts = payload.options;
    const filterProblem = await exportFilterProblem(db, tenantId, table, opts);
    if (filterProblem) throw new Error(filterProblem);
    // Read before the file is started and before the long query is open: Stripe can be slow or down.
    const journal = isQuickBooks ? payload.quickbooks : null;
    // The role can have changed since the export was asked for. Only admins are limited to no campaign.
    if (journal?.stripe && (await resolveExportCampaignPin(db, tenantId, payload.user_id)) != null) {
      throw new Error('Stripe fees and payouts were asked for by someone who is not an admin now');
    }
    const stripeRows = journal ? await stripeJournalRows(tenantId, journal) : [];
    const storageKey = `exports/${tenantId}/${exportId}.csv`;

    // Deleted (or failed by the stale-export sweep) while the filters were checked: write nothing,
    // so no file is left in storage with no row pointing at it.
    if (!(await exportStillWanted(exportsRepo, exportId, tenantId))) {
      logger.info({ exportId, tenantId }, 'Export was deleted or abandoned before upload; nothing written');
      return;
    }

    // Three row sources, one CSV pipeline. Unfiltered exports stream the table with a pg-cursor (less
    // the rows PAGE_CONDITIONS leaves out). Filtered exports delegate row selection to the entity's
    // own grid query in bounded batches, so the file contains exactly the rows the grid was showing.
    // An export of selected rows takes the ids from the request (see rowsWithIds for both). The
    // column list is always non-empty, so csv-stream never falls back to deriving the header from
    // the first row's keys.
    const selectedIds = payload.selected_ids;
    // The activity log has no rows to tick. Refused, because its export would hold the whole log.
    if (selectedIds && table === 'user_activity') throw new Error('The activity log has no selection to export');
    // Donations have one row source: the page's query leaves out reversed gifts, also with no filter set.
    // A QuickBooks journal is picked by date, and holds reversed gifts too.
    const readsByIds =
      !isQuickBooks &&
      (selectedIds != null || table === 'donations' || (table !== 'user_activity' && hasGridFilters(opts)));
    const writeCsv = async (source: Kysely<Models>): Promise<number> => {
      let query = await buildExportQuery(source, payload, table, csvColumns);
      if (readsByIds && !csvColumns.includes('id')) {
        // This path matches column rows back to their id batch; select the id even when
        // the CSV omits it (CsvTransformStream writes only the header's columns).
        query = query.select('id');
      }
      const rowSource = readsByIds
        ? Readable.from(
            rowsWithIds(
              source,
              query,
              selectedIds
                ? selectedIdBatches(selectedIds)
                : matchingIdBatches(source, table, payload.entity, tenantId, opts, payload.user_id),
            ),
          )
        : Readable.from(followedBy(query.stream(), stripeRows));
      const csvStream = new CsvTransformStream(csvColumns);
      // pipe() passes on rows but not errors. Unhandled, a failed query stops the whole process.
      rowSource.on('error', (err) => csvStream.destroy(err));
      try {
        await storageService.uploadStream(storageKey, rowSource.pipe(csvStream), 'text/csv');
      } finally {
        // After a failed upload the query is still open and would keep its connection.
        rowSource.destroy();
      }
      return csvStream.rowCount;
    };
    // The unfiltered query stays open until its last row is uploaded, and Postgres counts all of
    // that time, so it needs the longest limit. Filtered batches are separate short queries.
    const count = readsByIds
      ? await writeCsv(db)
      : await withStatementTimeout(db, WHOLE_WORKSPACE_STATEMENT_TIMEOUT_MS, writeCsv);

    // If no rows were processed, clean up by deleting the empty file if created
    if (count === 0) {
      await storageService.delete(storageKey);
    }

    const completed = await exportsRepo.updateStatus(exportId, tenantId, 'completed', {
      rowCount: count,
      storageKey: count > 0 ? storageKey : undefined,
    });
    if (!completed) {
      // Deleted by the user, or failed by the stale-export sweep, while the file was being written.
      // Nothing points at the file any more: remove it, and do not log or announce an export the
      // user no longer has.
      if (count > 0) {
        try {
          await storageService.delete(storageKey);
        } catch (deleteErr) {
          logger.error({ err: deleteErr, exportId, tenantId, storageKey }, 'Failed to delete an abandoned export file');
        }
      }
      logger.info({ exportId, tenantId }, 'Export was deleted or abandoned while running; file discarded');
      return;
    }

    logger.info(`Export job ${exportId} completed: ${count} rows exported.`);

    // The Exports page promises "every export lands in the Activity log". The inline
    // exportCsv path logs from BaseController; queued exports must log here on completion.
    // A logging failure must not fail (and re-run) an export that already succeeded.
    if (payload.user_id) {
      try {
        await userActivityRepo.log({
          tenant_id: tenantId,
          user_id: payload.user_id,
          activity: 'export',
          entity: table,
          quantity: count,
          metadata: {
            requested_columns: Array.isArray(payload.columns) ? payload.columns.slice(0, 12) : [],
            file_name: payload.file_name || 'export.csv',
          },
        });
      } catch (activityErr) {
        logger.error({ err: activityErr }, `Failed to log activity for export job ${exportId}`);
      }
    }

    // Notify the user who requested the export
    if (payload.user_id) {
      try {
        // Live members of this workspace only: a user deactivated while the export ran is not told.
        const user = await findUserToNotify(db, tenantId, payload.user_id);

        if (user) {
          const emailOptedIn = notificationEnabled(user.profile_preferences, 'export_ready');
          const inAppOptedIn = notificationEnabled(user.profile_preferences, 'export_ready_in_app');

          const entityLabel = table === 'user_activity' ? 'Activity Feed' : table;
          const displayLabel = entityLabel.charAt(0).toUpperCase() + entityLabel.slice(1);

          if (inAppOptedIn) {
            const { NotificationsRepo } = await import('../../modules/notifications/repositories/notifications.repo');
            const notificationsRepo = new NotificationsRepo();
            await notificationsRepo.pushNotification({
              tenant_id: tenantId,
              user_id: payload.user_id,
              title: 'Export Ready',
              message: `Your export of ${count} records from ${displayLabel} is complete.`,
              type: 'export',
              link: '/exports',
            });
          }

          if (emailOptedIn && user.email) {
            await sendMailOrDrop(
              mailService,
              {
                to: user.email,
                ...exportReadyEmail({
                  firstName: user.first_name,
                  what: EXPORT_NAMES[table] ?? table,
                  rows: Number(count),
                  fileName: payload.file_name || 'export.csv',
                }),
                // Postmark round-trips this to the bounce webhook. Without it a bounce or
                // complaint on this message cannot be attributed to a workspace, and the
                // anti-abuse gate has no tenant to check, so it was never gated at all.
                tenant_id: tenantId,
                notificationSettingsLink: true,
              },
              'export ready notice',
            );
          }
        }
      } catch (notifErr) {
        logger.error({ err: notifErr }, `Failed to send notifications for export job ${exportId}`);
      }
    }
  } catch (err) {
    // The worker may try again, so the row is not marked failed here: exportFailureHook does that once
    // no attempt is left.
    logger.error({ err }, `Export job ${exportId} failed`);
    throw err;
  }
}

function getEntityFilterValues(entityFilter: string): string[] {
  const ent = entityFilter.toLowerCase();
  if (ent === 'persons' || ent === 'person' || ent === 'people') {
    return ['person', 'persons'];
  }
  if (ent === 'households' || ent === 'household') {
    return ['household', 'households'];
  }
  if (ent === 'companies' || ent === 'company') {
    return ['company', 'companies'];
  }
  if (ent === 'tasks' || ent === 'task') {
    return ['task', 'tasks', 'tasks_archived'];
  }
  if (ent === 'emails' || ent === 'email') {
    return ['email', 'emails'];
  }
  if (ent === 'volunteer_events' || ent === 'volunteer_event') {
    return ['volunteer_event', 'volunteer_events'];
  }
  if (ent === 'volunteer_shifts' || ent === 'volunteer_shift') {
    return ['volunteer_shift', 'volunteer_shifts'];
  }
  if (ent === 'web_forms' || ent === 'web_form' || ent === 'forms' || ent === 'form') {
    return ['web_form', 'web_forms', 'form', 'forms'];
  }
  if (ent === 'tags' || ent === 'tag') {
    return ['tag', 'tags'];
  }
  return [ent];
}

/**
 * An export whose job is given up is failed too, so its row stops reading "processing". The hourly
 * sweep in the worker's stale recovery still catches an export whose job row was lost entirely.
 */
export const exportFailureHook: JobFailureHook = {
  name: 'export',
  matches: (payload) => Boolean(payload.export_id) && Boolean(payload.tenant_id),
  async onPermanentFailure({ errorMsg, payload }) {
    await new ExportsRepo().updateStatus(String(payload.export_id), String(payload.tenant_id), 'failed', {
      error: exportFailureText(errorMsg),
    });
  },
};
