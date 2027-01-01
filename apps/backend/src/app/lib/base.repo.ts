// tsco:ignore

import type { INow, QueryBuilderGroupNode, QueryBuilderNode } from '../../../../../libs/common/src';

import type {
  AnyColumn,
  DeleteQueryBuilder,
  DeleteResult,
  Expression,
  ExpressionBuilder,
  InsertQueryBuilder,
  InsertResult,
  JoinBuilder,
  OperandValueExpressionOrList,
  OrderByExpression,
  QueryResult,
  RawBuilder,
  ReferenceExpression,
  SelectExpression,
  SelectQueryBuilder,
  Selectable,
  SqlBool,
  Transaction,
  UpdateObject,
  UpdateQueryBuilder,
  UpdateResult,
} from 'kysely';
import { CompiledQuery, Kysely, PostgresDialect, sql } from 'kysely';

import type {
  Models,
  OperationDataType,
  TypeId,
  TypeTableColumns,
  TypeTenantId,
} from '../../../../../libs/common/src/lib/kysely.models';
import type { GridColumnFilter } from '../../../../../libs/common/src';
import { MAX_PAGE_SIZE, customFieldIdOf, parseCustomDate } from '../../../../../libs/common/src';
import { clampPageLimit, clampRowOffset } from './paging';
import { DB_KEEPALIVE_INITIAL_DELAY_MS, logPoolConnectionErrors } from './db-pool-errors';
import { KeyedLimiter } from './keyed-limiter';
import { escapeLike, typedPattern } from './like-escape';
import { DEFAULT_LOCK_TIMEOUT_MS, DEFAULT_STATEMENT_TIMEOUT_MS } from './statement-timeout';
import { Client, Pool, type PoolClient } from 'pg';
import { env } from '../../env';
import { BadRequestError, NotFoundError } from '../errors/app-errors';
import { assertDatabaseScope, databaseScope, pinnedCampaignId } from './tenant-context';
import Cursor from 'pg-cursor';

/** How deeply the advanced-filter rule builder may nest groups before we refuse the payload. */
const MAX_FILTER_DEPTH = 10;

/**
 * Rows per INSERT statement in addManyChunked. Postgres caps a statement at
 * 65535 bind parameters; at 1000 rows a table can carry ~65 bound columns per
 * row before hitting it, which no table here approaches.
 */
const INSERT_CHUNK_SIZE = 1000;

/** The answer to a rule on a number field whose value is not a number. */
const NOT_A_NUMBER_MESSAGE =
  'A rule that compares with a number has a value that is not a number. Open the rules and enter a number.';

/** The answer to a rule on a date field whose value is not a date. */
const NOT_A_DATE_MESSAGE =
  'A rule that compares with a date has a value that is not a date. Open the rules and choose a date.';

/** The answer to a rule or a filter on a custom field that was deleted. */
const CUSTOM_FIELD_GONE_MESSAGE =
  'A rule or filter uses a custom field that was deleted. Remove that rule or filter and try again.';

/** Shown to a user limited to one campaign who names a record they cannot reach (§15). */
export const OUTSIDE_CAMPAIGN_MESSAGE = 'We couldn’t find that record in your campaign.';

/** Shown when an update matches no row, so nothing was saved. */
export const RECORD_GONE_MESSAGE =
  'Your changes were not saved. This record was deleted or merged into another record.';

/**
 * Tables whose rows belong to exactly one campaign context (Campaigns §15).
 * getAll/getAllWithCounts filter these by `options.campaignId` when provided;
 * everything else (the shared rolodex: persons, households, companies, tags,
 * tasks, …) ignores the option. Children (form_submissions, turf_*, stops,
 * event_registrations) inherit context via their parent and stay off this list.
 */
const CAMPAIGN_SCOPED_TABLES = new Set<string>([
  'newsletters',
  'donations',
  'donation_pledges',
  'donation_periods',
  'web_forms',
  'lists',
  'events',
  'turfs',
  'delivery_requests',
  'delivery_routes',
]);

const CONNECTION_WAIT_MS = 5_000;

/** Connections that one workspace always leaves to the others and to the work of all workspaces. */
const CONNECTIONS_LEFT_TO_OTHERS = 3;

/**
 * The connections of one workspace, over its requests and its jobs. A limit on requests is not enough,
 * because some of them run several queries side by side. With the default pool of 11 this is 8: its
 * four requests (request-slots.ts) and three jobs (worker.ts) can each keep a transaction open and
 * there is one left, so a transaction that needs a second connection for a moment goes on.
 */
const workspaceConnections = new KeyedLimiter({
  running: Math.max(Math.ceil(env.dbPoolMax / 2), env.dbPoolMax - CONNECTIONS_LEFT_TO_OTHERS),
  waiting: Number.POSITIVE_INFINITY,
  waitMs: CONNECTION_WAIT_MS,
  // An ordinary error, like the one of a full pool. Callers take an AppError as a final answer: a job
  // would be dropped, and a volunteer's phone would stop sending a door result.
  refusal: () => new Error('Timeout: this workspace already uses its share of the database connections'),
});

/** A connection for the current scope, once its workspace may have one more. */
async function takeConnection(): Promise<PoolClient> {
  const { tenantId } = databaseScope();
  if (tenantId === '') return pool.connect();
  const giveBack = await workspaceConnections.take(tenantId);
  try {
    const client = await pool.connect();
    // The pool sets `release` anew each time it hands the connection out.
    const release = client.release.bind(client);
    client.release = (err) => {
      release(err);
      giveBack();
    };
    return client;
  } catch (err) {
    giveBack();
    throw err;
  }
}

// P-4 (schema review 2026-07-06, §5): make the pool explicit instead of pg's
// silent defaults (max 10, no timeouts). Without a connection timeout, a burst
// of traffic plus a batch of jobs queues on the pool forever; without an
// application_name, pool traffic is invisible in pg_stat_activity.
const pool = new Pool({
  ...env.db,
  max: env.dbPoolMax,
  connectionTimeoutMillis: CONNECTION_WAIT_MS, // fail fast rather than queue forever
  idleTimeoutMillis: 30_000,
  application_name: 'pplcrm-api',
  // DB-3: TCP keep-alive, so a connection the network dropped without closing is detected.
  keepAlive: true,
  keepAliveInitialDelayMillis: DB_KEEPALIVE_INITIAL_DELAY_MS,
});
// DB-3: without these listeners a connection closed by the server (restart, failover) is an
// 'error' event nobody handles, which stops the process.
logPoolConnectionErrors(pool);

const dialect = new PostgresDialect({
  // Refuses before a connection is taken: the driver does not give one back when a later step throws.
  pool: {
    connect: async () => {
      assertDatabaseScope();
      return takeConnection();
    },
    end: () => pool.end(),
    options: pool.options,
  },
  controlClient: Client,
  cursor: Cursor,
  // S-1: write the current scope (one workspace, or all of them) onto every reserved
  // connection so the Postgres RLS policies apply it. Runs on *every* checkout (standalone
  // queries and transactions alike). is_local=false so it survives the whole checkout; the
  // next checkout always overwrites it, so a pooled connection can never carry a stale scope.
  // DB-4: the same statement sets the time limits (running, and waiting for a lock), so they cost no
  // extra round trip and are reset on every checkout too. Longer limits are per transaction; see statement-timeout.ts.
  onReserveConnection: async (connection) => {
    const { tenantId, allTenants } = databaseScope();
    await connection.executeQuery(
      CompiledQuery.raw(
        `select set_config('app.tenant_id', $1, false), set_config('app.all_tenants', $2, false), set_config('statement_timeout', $3, false), set_config('lock_timeout', $4, false)`,
        [tenantId, allTenants ? 'on' : 'off', String(DEFAULT_STATEMENT_TIMEOUT_MS), String(DEFAULT_LOCK_TIMEOUT_MS)],
      ),
    );
  },
});

/**
 * Kysely's builder generics can't be named for our dynamically-columned grid
 * queries: runtime-selected columns, left joins, and aliased aggregates erase
 * the parameterised row type, so every repo's filter/sort helper is generic
 * over "some select builder". Confine that single unavoidable escape hatch to
 * this alias instead of scattering `SelectQueryBuilder<any, any, any>` across
 * ~10 repos.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyQB = SelectQueryBuilder<any, any, any>;

/** The expression builder those queries hand to a callback. Same reason, same single place. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- dynamic Kysely builder; see pplcrm-any-exceptions
export type AnyEB = ExpressionBuilder<any, any>;

/** The join builder of the same queries. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- dynamic Kysely builder; see pplcrm-any-exceptions
export type AnyJoin = JoinBuilder<any, any>;

type ColName<TB extends keyof Models> = keyof Models[TB] & string;

export class BaseRepository<T extends keyof Models> {
  private static _db = new Kysely<Models>({ dialect });

  public static get dbInstance(): Kysely<Models> {
    return BaseRepository._db;
  }

  protected readonly table: T;

  constructor(tableIn: T) {
    this.table = tableIn;
  }

  public getTableName(): T {
    return this.table;
  }

  public get db() {
    return BaseRepository._db;
  }

  public async add(input: { row: OperationDataType<T, 'insert'> }, trx?: Transaction<Models>) {
    const results = await this.addMany({ rows: [input.row] }, trx);
    const first = results[0];
    if (!first) {
      throw new Error(`Insert into "${this.table}" returned no rows`);
    }
    return first;
  }

  public async addMany(input: { rows: OperationDataType<T, 'insert'>[] }, trx?: Transaction<Models>) {
    return this.getInsert(trx).values(input.rows).returningAll().execute();
  }

  /**
   * Bulk insert for row counts addMany cannot survive: one multi-row INSERT
   * exceeds Postgres's 65535-bind-parameter cap past ~13k rows on a 5-column
   * table, so this splits the rows into fixed-size chunks (one statement each)
   * and skips RETURNING — callers on this path only need the count. Pass `trx`
   * to make all chunks part of one atomic write; `chunkSize` is overridable so
   * tests can exercise the chunk boundaries cheaply.
   */
  public async addManyChunked(
    input: { rows: OperationDataType<T, 'insert'>[]; chunkSize?: number },
    trx?: Transaction<Models>,
  ): Promise<number> {
    const chunkSize = input.chunkSize ?? INSERT_CHUNK_SIZE;
    if (!Number.isInteger(chunkSize) || chunkSize < 1) {
      throw new Error(`addManyChunked: chunkSize must be a positive integer, got ${String(chunkSize)}`);
    }
    let inserted = 0;
    for (let i = 0; i < input.rows.length; i += chunkSize) {
      const chunk = input.rows.slice(i, i + chunkSize);
      const results = await this.getInsert(trx).values(chunk).execute();
      inserted += results.reduce((sum, r) => sum + Number(r.numInsertedOrUpdatedRows ?? 0), 0);
    }
    return inserted;
  }

  public async addOrGet<K extends keyof Models[T] & string>(
    input: {
      row: OperationDataType<T, 'insert'>;
      onConflictColumn: K;
    },
    trx?: Transaction<Models>,
  ): Promise<Selectable<Models[T]> | undefined> {
    const insertResult = await this.getInsert(trx)
      .values(input.row)
      // The 'tenant_id' casts here and below are safe: repositories only exist for tenant-scoped
      // tables. (The literal stopped inferring once the global ops_heartbeats table joined Models.)
      .onConflict((oc) => oc.columns(['tenant_id' as AnyColumn<Models, T>, input.onConflictColumn]).doNothing())
      .returningAll()
      .executeTakeFirst();

    if (insertResult) return insertResult as unknown as Selectable<Models[T]>;

    const matchValue = input.row[input.onConflictColumn as unknown as keyof OperationDataType<T, 'insert'>];
    if (matchValue === undefined) {
      throw new Error(`Missing value for conflict column: ${String(input.onConflictColumn)}`);
    }

    const lhs = input.onConflictColumn as ReferenceExpression<Models, T>;
    return this.getSelect(trx)
      .selectAll()
      .where(lhs, '=', matchValue)
      .where(
        'tenant_id' as ReferenceExpression<Models, T>,
        '=',
        input.row.tenant_id as OperandValueExpressionOrList<Models, T, 'tenant_id'>,
      )
      .executeTakeFirst() as unknown as Selectable<Models[T]> | undefined;
  }

  /**
   * How many rows the caller may read. For a caller who belongs to one campaign, and a table whose rows
   * belong to a campaign, that is the campaign's rows only, as in `getAll`.
   */
  public async count(tenant_id: TypeTenantId<T>, trx?: Transaction<Models>): Promise<number> {
    return this.countRows(tenant_id, this.campaignPin(), trx);
  }

  /** How many rows the workspace has, in every campaign. Not for a number that is shown to the caller. */
  public async countInWorkspace(tenant_id: TypeTenantId<T>, trx?: Transaction<Models>): Promise<number> {
    return this.countRows(tenant_id, null, trx);
  }

  private async countRows(
    tenant_id: TypeTenantId<T>,
    campaignId: string | null,
    trx?: Transaction<Models>,
  ): Promise<number> {
    let query = this.getSelect(trx).select(({ fn }) => [fn.countAll<string>().as('count')]);
    if (this.table !== 'tenants') {
      query = query.where('tenant_id' as ReferenceExpression<Models, T>, '=', tenant_id);
    }
    if (campaignId) {
      query = query.where('campaign_id' as ReferenceExpression<Models, T>, '=', campaignId);
    }
    const result = await query.executeTakeFirst();
    return Number(result?.count ?? 0);
  }

  public async delete(input: { tenant_id: TypeTenantId<T>; id: TypeId<T> }, trx?: Transaction<Models>) {
    return this.deleteMany({ tenant_id: input.tenant_id, ids: [input.id] }, trx);
  }

  public async deleteMany(input: { tenant_id: TypeTenantId<T>; ids: TypeId<T>[] }, trx?: Transaction<Models>) {
    // Convert to numbers if needed
    const numericIds = input.ids;

    if (numericIds.length === 0) return false;

    // One record of another campaign refuses the whole request, so nothing is half deleted.
    await this.assertWithinPin(input, trx);

    const deleteQuery = this.getDelete(trx);
    let query = deleteQuery.where('id' as ReferenceExpression<Models, T>, 'in', numericIds);
    if (this.table !== 'tenants') {
      query = query.where('tenant_id' as ReferenceExpression<Models, T>, '=', input.tenant_id);
    }
    const campaignId = this.campaignPin();
    if (campaignId) {
      query = query.where('campaign_id' as ReferenceExpression<Models, T>, '=', campaignId);
    }
    const result = await query.executeTakeFirst();
    const deleted = Number(result?.numDeletedRows ?? 0) > 0;
    if (campaignId && !deleted) throw new NotFoundError(OUTSIDE_CAMPAIGN_MESSAGE);
    return deleted;
  }

  /**
   * Refuse the request when any of `ids` belongs to a campaign other than the caller's. Does
   * nothing for callers who are not limited to one campaign, and ignores ids that do not exist.
   * NOT_FOUND, not FORBIDDEN: the answer is the same as for an id that does not exist, so it does
   * not confirm that another campaign has the record.
   */
  public async assertWithinPin(
    input: { tenant_id: TypeTenantId<T>; ids: TypeId<T>[] },
    trx?: Transaction<Models>,
  ): Promise<void> {
    const campaignId = this.campaignPin();
    if (!campaignId || input.ids.length === 0) return;
    const outside = await this.getSelect(trx)
      .select(({ fn }) => [fn.countAll<string>().as('count')])
      .where('id' as ReferenceExpression<Models, T>, 'in', input.ids)
      .where('tenant_id' as ReferenceExpression<Models, T>, '=', input.tenant_id)
      .where('campaign_id' as ReferenceExpression<Models, T>, 'is distinct from', campaignId)
      .executeTakeFirst();
    if (Number(outside?.count ?? 0) > 0) throw new NotFoundError(OUTSIDE_CAMPAIGN_MESSAGE);
  }

  public async exists(input: { key: string; column: keyof Models[T] }, trx?: Transaction<Models>): Promise<boolean> {
    const columnRef = `${String(this.table)}.${String(input.column)}` as ReferenceExpression<Models, T>;
    const result = await this.getSelect(trx).where(columnRef, '=', input.key).limit(1).execute();
    return result.length > 0;
  }

  public find(
    input: {
      tenant_id: TypeTenantId<T>;
      key: string;
      column: ReferenceExpression<Models, T>;
    },
    trx?: Transaction<Models>,
  ) {
    const options: QueryParams<T> = {
      columns: [input.column],
      limit: 3,
    };

    if (!input.key) {
      // If no key provided, return empty result
      return Promise.resolve([]);
    }

    let query = this.getSelectWithColumns(options, trx).where(input.column, 'ilike', escapeLike(input.key) + '%');
    if (this.table !== 'tenants') {
      query = query.where('tenant_id' as ReferenceExpression<Models, T>, '=', input.tenant_id);
    }
    return query.limit(3).execute();
  }

  public getAll(
    input: {
      tenant_id: TypeTenantId<T>;
      options?: QueryParams<T>;
    },
    trx?: Transaction<Models>,
  ) {
    let query = this.getSelectWithColumns(input.options, trx);
    if (this.table !== 'tenants') {
      query = query.where('tenant_id' as ReferenceExpression<Models, T>, '=', input.tenant_id);
    }
    const campaignId = this.campaignScope(input.options);
    if (campaignId) {
      query = query.where('campaign_id' as ReferenceExpression<Models, T>, '=', campaignId);
    }
    return this.withStableOrder(query, input.options).execute();
  }

  /**
   * Sort by primary key after whatever the caller asked for. Pages are cut with OFFSET, and Postgres
   * may return rows with equal sort values in a different order for each page, so without a unique
   * last sort column a page boundary among them can repeat one row and skip another.
   *
   * Every paged list query needs this; overrides that build their own query add the column
   * themselves. Skipped for a grouped query, where `id` may not be a grouped column. Call it last:
   * a sort column added after it has no effect.
   */
  protected withStableOrder<O>(
    query: SelectQueryBuilder<Models, T, O>,
    options?: QueryParams<T>,
  ): SelectQueryBuilder<Models, T, O> {
    if (options?.groupBy) return query;
    return query.orderBy(`${String(this.table)}.id` as ReferenceExpression<Models, T>);
  }

  /**
   * Campaigns §15 — the active-context filter. Returns the campaign id to scope by,
   * when this table's rows belong to exactly one campaign. Shared rolodex tables
   * (persons, households, …) are never scoped here.
   *
   * SECURITY: the caller's server-derived pin wins over anything in `options`. Scoping
   * used to depend entirely on the client passing `campaignId`, so a pinned Editor who
   * omitted it read every campaign in the tenant. A pinned caller cannot widen past
   * their assignment; an unpinned one (admin/owner, background job) may still narrow
   * by passing the option. A disagreeing option is rejected upstream in `isAuthed`.
   */
  protected campaignScope(options?: object): string | null {
    if (!CAMPAIGN_SCOPED_TABLES.has(String(this.table))) return null;
    const requested = (options as { campaignId?: string } | undefined)?.campaignId;
    const campaignId = pinnedCampaignId() ?? (requested ? String(requested) : null);
    return campaignId || null;
  }

  /**
   * The campaign pin to apply to a by-id read/write, or null when unpinned.
   *
   * By-id procedures carry no campaign key, so the middleware guard never fires on
   * them — without this, a campaign-pinned Editor could fetch, update, or delete
   * another campaign's row simply by knowing its id (e.g. sending another campaign's
   * newsletter). Tenant scoping alone does not catch it; both rows are in-tenant.
   */
  protected campaignPin(): string | null {
    if (!CAMPAIGN_SCOPED_TABLES.has(String(this.table))) return null;
    return pinnedCampaignId();
  }

  public async getAllWithCounts(
    input: {
      tenant_id: TypeTenantId<T>;
      /** Each grid repository declares the options it takes. */
      options?: unknown;
    },
    trx?: Transaction<Models>,
  ): Promise<{ rows: Record<string, unknown>[]; count: number }> {
    // `count` must be the total matching-rows count, NOT rows.length — getAll applies
    // limit/offset (via startRow/endRow), so rows.length is just the current page size
    // and would break server-side grid pagination. The base getAll filters only by
    // tenant_id, so the tenant-wide count() is the correct total here. (Entities that
    // add server-side filters, e.g. persons/households/companies, override this method
    // with a count query that mirrors their WHERE clause.)
    const [rows, count] = await Promise.all([
      this.getAll({ tenant_id: input.tenant_id, options: input.options as QueryParams<T> }, trx),
      this.countScoped(input.tenant_id, input.options as QueryParams<T>, trx),
    ]);
    return { rows: rows as Record<string, unknown>[], count };
  }

  /** Total count mirroring getAll's campaign scoping (§15) so grid pagination stays honest. */
  private async countScoped(
    tenant_id: TypeTenantId<T>,
    options?: QueryParams<T>,
    trx?: Transaction<Models>,
  ): Promise<number> {
    const campaignId = this.campaignScope(options);
    if (!campaignId) return this.count(tenant_id, trx);
    const result = await this.getSelect(trx)
      .select(({ fn }) => [fn.countAll<string>().as('count')])
      .where('tenant_id' as ReferenceExpression<Models, T>, '=', tenant_id)
      .where('campaign_id' as ReferenceExpression<Models, T>, '=', campaignId)
      .executeTakeFirst();
    return Number(result?.count ?? 0);
  }

  protected selectBy<C extends ColName<T>>(
    column: C,
    input: {
      tenant_id: TypeTenantId<T>;
      value: OperandValueExpressionOrList<Models, T, C>;
      options?: QueryParams<T>;
    },
    trx?: Transaction<Models>,
  ) {
    let query = this.getSelectWithColumns(input.options, trx).where(
      column as ReferenceExpression<Models, T>,
      '=',
      input.value as OperandValueExpressionOrList<Models, T, ReferenceExpression<Models, T>>,
    );
    if (this.table !== 'tenants') {
      query = query.where('tenant_id' as ReferenceExpression<Models, T>, '=', input.tenant_id);
    }
    return query;
  }

  public getOneBy<C extends ColName<T>>(
    column: C,
    input: { tenant_id: TypeTenantId<T>; value: OperandValueExpressionOrList<Models, T, C>; options?: undefined },
    trx?: Transaction<Models>,
  ): Promise<Selectable<Models[T]> | undefined>;
  public getOneBy<C extends ColName<T>>(
    column: C,
    input: { tenant_id: TypeTenantId<T>; value: OperandValueExpressionOrList<Models, T, C>; options?: QueryParams<T> },
    trx?: Transaction<Models>,
  ): Promise<Partial<Selectable<Models[T]>> | undefined>;
  public getOneBy<C extends ColName<T>>(
    column: C,
    input: {
      tenant_id: TypeTenantId<T>;
      value: OperandValueExpressionOrList<Models, T, C>;
      options?: QueryParams<T>;
    },
    trx?: Transaction<Models>,
  ): Promise<Partial<Selectable<Models[T]>> | undefined> {
    return this.selectBy(column, input, trx).executeTakeFirst() as Promise<Partial<Selectable<Models[T]>> | undefined>;
  }

  public async getOneById(
    input: { tenant_id: TypeTenantId<T>; id: string },
    trx?: Transaction<Models>,
  ): Promise<Selectable<Models[T]> | undefined> {
    let query = this.getSelectWithColumns(undefined, trx).where(
      'id' as ReferenceExpression<Models, T>,
      '=',
      input.id as TypeId<T>,
    );
    if (this.table !== 'tenants') {
      query = query.where('tenant_id' as ReferenceExpression<Models, T>, '=', input.tenant_id);
    }
    const campaignId = this.campaignPin();
    if (campaignId) {
      query = query.where('campaign_id' as ReferenceExpression<Models, T>, '=', campaignId);
    }
    return (await query.executeTakeFirst()) as Selectable<Models[T]> | undefined;
  }

  protected getManyBy<C extends ColName<T>>(
    column: C,
    input: { tenant_id: TypeTenantId<T>; value: OperandValueExpressionOrList<Models, T, C>; options?: undefined },
    trx?: Transaction<Models>,
  ): Promise<Selectable<Models[T]>[]>;
  protected getManyBy<C extends ColName<T>>(
    column: C,
    input: { tenant_id: TypeTenantId<T>; value: OperandValueExpressionOrList<Models, T, C>; options?: QueryParams<T> },
    trx?: Transaction<Models>,
  ): Promise<Partial<Selectable<Models[T]>>[]>;
  protected getManyBy<C extends ColName<T>>(
    column: C,
    input: {
      tenant_id: TypeTenantId<T>;
      value: OperandValueExpressionOrList<Models, T, C>;
      options?: QueryParams<T>;
    },
    trx?: Transaction<Models>,
  ): Promise<Partial<Selectable<Models[T]>>[]> {
    return this.selectBy(column, input, trx).execute() as Promise<Partial<Selectable<Models[T]>>[]>;
  }

  public async nowTime(): Promise<QueryResult<INow>> {
    return (await sql`select now()::timestamp`.execute(BaseRepository._db)) as QueryResult<INow>;
  }

  public transaction() {
    return BaseRepository._db.transaction();
  }

  public async update(
    input: {
      tenant_id: TypeTenantId<T>;
      id: TypeId<T>;
      row: OperationDataType<T, 'update'>;
    },
    trx?: Transaction<Models>,
  ) {
    if (Object.keys(input.row).length === 0) {
      return 0; // or just return early, nothing to update
    }
    let query = this.getUpdate(trx)
      .set(input.row as unknown as UpdateObject<Models, T, T>)
      .where('id' as ReferenceExpression<Models, T>, '=', input.id);
    if (this.table !== 'tenants') {
      query = query.where('tenant_id' as ReferenceExpression<Models, T>, '=', input.tenant_id);
    }
    const campaignId = this.campaignPin();
    if (campaignId) {
      query = query.where('campaign_id' as ReferenceExpression<Models, T>, '=', campaignId);
    }
    const updated = await query.returningAll().executeTakeFirst();
    // A caller limited to one campaign must not be told "saved" about a record of another one.
    if (campaignId && !updated) throw new NotFoundError(OUTSIDE_CAMPAIGN_MESSAGE);
    return updated;
  }

  protected applyOptions(query: SelectQueryBuilder<Models, T, unknown>, options?: QueryParams<T>) {
    const opts = options ?? {};
    query = options?.columns
      ? query.select(
          options.columns.map((c) => {
            if (typeof c === 'string' && !c.includes('.')) {
              return `${String(this.table)}.${c}` as SelectExpression<Models, T>;
            }
            return c;
          }) as SelectExpression<Models, T>[],
        )
      : query.selectAll(this.table);

    // Map AG Grid pagination (startRow/endRow) to limit/offset if not provided explicitly
    const hasLimit = typeof options?.limit === 'number';
    const hasOffset = typeof options?.offset === 'number';
    const startRow = typeof opts.startRow === 'number' ? opts.startRow : undefined;
    const endRow = typeof opts.endRow === 'number' ? opts.endRow : undefined;
    // The span between startRow and endRow is what becomes the LIMIT, so it is the span that has
    // to be clamped. Bounding the two fields separately (which getAllOptions does) bounds nothing:
    // startRow and endRow may each be up to ten million, and `{ startRow: 0, endRow: 10_000_000 }`
    // used to arrive here as LIMIT 10000000. clampPageLimit caps it at MAX_PAGE_SIZE.
    const derivedLimit = !hasLimit && typeof endRow === 'number' ? clampPageLimit(endRow - (startRow ?? 0)) : undefined;
    const derivedOffset = !hasOffset && typeof startRow === 'number' ? clampRowOffset(startRow) : undefined;

    // A request that derives no limit at all would otherwise select every row in the tenant into
    // memory, so MAX_PAGE_SIZE is the default for that case. An explicit `options.limit` is NOT
    // clamped here: from a client it has already passed rowCountSchema (max MAX_PAGE_SIZE), and
    // the only callers that exceed that are server-side and deliberate — the inline CSV export
    // asks for MAX_INLINE_EXPORT_ROWS + 1 precisely so it can refuse an oversized export rather
    // than silently truncate it.
    const finalLimit = hasLimit ? options?.limit : (derivedLimit ?? MAX_PAGE_SIZE);
    const finalOffset = hasOffset ? options?.offset : derivedOffset;

    query = typeof finalLimit === 'number' ? query.limit(finalLimit) : query;
    query = typeof finalOffset === 'number' ? query.offset(finalOffset) : query;

    // Map generic sortModel (from UI) to orderBy clauses when provided
    if (opts.sortModel && Array.isArray(opts.sortModel) && opts.sortModel.length > 0) {
      query = opts.sortModel.reduce((acc: typeof query, sort: { colId: string; sort: 'asc' | 'desc' }) => {
        const direction: 'asc' | 'desc' = sort.sort === 'desc' ? 'desc' : 'asc';
        let col = sort.colId;
        if (typeof col === 'string' && !col.includes('.')) {
          // Check standard columns first
          const standardCols = ['id', 'tenant_id', 'createdby_id', 'updatedby_id', 'created_at', 'updated_at'];
          if (standardCols.includes(col)) {
            col = `${String(this.table)}.${col}`;
          } else {
            // Custom table columns checks
            const tableColsMap: Record<string, string[]> = {
              tasks: [
                'name',
                'details',
                'due_at',
                'status',
                'priority',
                'completed_at',
                'position',
                'assigned_to',
                'team_id',
                'file_id',
              ],
              persons: [
                'campaign_id',
                'household_id',
                'first_name',
                'middle_names',
                'last_name',
                'email',
                'email2',
                'mobile',
                'home_phone',
                'file_id',
                'company_id',
                'notes',
                'linkedin',
                'twitter',
                'facebook',
                'instagram',
                'assigned_to',
              ],
            };
            const cols = tableColsMap[this.table as string];
            if (cols && cols.includes(col)) {
              col = `${String(this.table)}.${col}`;
            }
          }
        }
        // Skip dotted references that weren't resolved to a known table.column
        if (typeof col === 'string' && col.includes('.') && !col.startsWith(`${String(this.table)}.`)) {
          return acc;
        }
        // Defense-in-depth: only a safe SQL identifier (optionally table.column)
        // may reach orderBy. Anything else from the client sortModel is dropped.
        if (typeof col !== 'string' || !/^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?$/i.test(col)) {
          return acc;
        }
        return acc.orderBy(col as ReferenceExpression<Models, T>, direction);
      }, query);
    }
    query = options?.orderBy ? query.orderBy(options.orderBy) : query;
    query = options?.groupBy ? query.groupBy(options.groupBy as ReferenceExpression<Models, T>[]) : query;
    return query;
  }

  /**
   * `keepBlanks`: "does not contain" and "does not equal" also match rows with no value. SQL leaves
   * those out, because comparing NULL is neither true nor false.
   */
  protected applyColumnFilter(
    query: AnyQB,
    column: string,
    filter: GridColumnFilter | undefined,
    { keepBlanks = false }: { keepBlanks?: boolean } = {},
  ) {
    if (!filter) {
      return query;
    }
    const op = filter.op || 'contains';
    const val = filter.value;

    if (op !== 'isEmpty' && op !== 'isNotEmpty') {
      if (val === undefined || val === null || String(val).trim() === '') {
        return query;
      }
    }

    // Users may type * as a wildcard; typedPattern turns it into SQL %.
    // The operator's own wrapping (startsWith → trailing %, contains → both, etc.)
    // is always applied on top — Postgres collapses consecutive %% automatically,
    // so 'dana*' with contains becomes '%dana%%' → effectively '%dana%'.
    const normalized = typedPattern(String(val));
    if (op === 'in') return this.whereAnyOf(query, sql.ref(column), val);
    const whereNot = (pattern: string) =>
      keepBlanks
        ? query.where((eb: AnyEB) => eb.or([eb(column, 'not ilike', pattern), eb(column, 'is', null)]))
        : query.where(column, 'not ilike', pattern);

    switch (op) {
      case 'equals':
        return query.where(column, 'ilike', normalized);
      case 'startsWith':
        return query.where(column, 'ilike', `${normalized}%`);
      case 'endsWith':
        return query.where(column, 'ilike', `%${normalized}`);
      case 'notContains':
        return whereNot(`%${normalized}%`);
      case 'notEquals':
        return whereNot(normalized);
      case 'isEmpty':
        return query.where((eb: AnyEB) => eb.or([eb(column, 'is', null), eb(column, '=', '')]));
      case 'isNotEmpty':
        return query.where((eb: AnyEB) => eb.and([eb(column, 'is not', null), eb(column, '!=', '')]));
      case 'contains':
      default:
        return query.where(column, 'ilike', `%${normalized}%`);
    }
  }

  /**
   * The grid's "any of these" filter: the column equals one of the values, ignoring case as
   * `equals` does. The values are picked from a list, so `*` is a character and not a wildcard.
   */
  private whereAnyOf(query: AnyQB, expression: RawBuilder<unknown>, value: unknown) {
    const wanted = (Array.isArray(value) ? value : [value])
      .map((one) =>
        String(one ?? '')
          .trim()
          .toLowerCase(),
      )
      .filter((one) => one !== '');
    if (wanted.length === 0) return query;
    return query.where(sql<boolean>`lower(${expression}) = any(${wanted}::text[])`);
  }

  /**
   * The grid's conditions on a record's tags and issues: the Tags and Issues filters above the rows and
   * the two column filters. Each condition must hold, for any tag of the record.
   *
   * One joined row holds one tag, so two conditions on it find nothing: they get a lookup each. A single
   * condition stays on the joined row, which is faster. A record found by one tag is therefore shown
   * without its other tags, which is accepted (quick-search.spec.ts).
   */
  protected applyTagConditions(
    query: AnyQB,
    named: { tag?: string[]; issue?: string[] },
    filterModel: Record<string, GridColumnFilter | undefined>,
    lookup: Omit<TagRuleLookup, 'type'>,
  ) {
    type Condition = { type: 'tag' | 'issue'; matches: (q: AnyQB, column: string) => AnyQB };
    const conditions: Condition[] = [];
    for (const type of ['tag', 'issue'] as const) {
      const names = named[type];
      if (names?.length) conditions.push({ type, matches: (q, column) => q.where(column, 'in', names) });
      const filter = filterModel[`${type}s`];
      if (filter?.value) conditions.push({ type, matches: (q, column) => this.applyColumnFilter(q, column, filter) });
    }

    const [first] = conditions;
    if (first && conditions.length === 1) return first.matches(query.where('tags.type', '=', first.type), 'tags.name');
    return conditions.reduce(
      (q, { type, matches }) =>
        q.where(lookup.recordRef, 'in', (eb: AnyEB) =>
          matches(
            eb
              .selectFrom(`${lookup.mapTable} as named`)
              .innerJoin('tags as name', 'name.id', 'named.tag_id')
              .select(`named.${lookup.ownerColumn}`)
              .where('named.tenant_id', '=', lookup.tenantId)
              .where('name.type', '=', type),
            'name.name',
          ),
        ),
      query,
    );
  }

  /**
   * The column filters on custom fields. Text keeps blank rows for "does not contain", as the other text
   * columns do. The other types compare as they do in a list's rules.
   */
  protected applyCustomFieldFilters(
    query: AnyQB,
    columns: Readonly<Record<string, ColumnMapping & { isText: boolean }>>,
    filterModel: Readonly<Record<string, GridColumnFilter | undefined>>,
  ) {
    return Object.entries(filterModel).reduce((q, [field, filter]) => {
      if (!filter || !customFieldIdOf(field)) return q;
      const column = columns[field];
      if (!column) throw new BadRequestError(CUSTOM_FIELD_GONE_MESSAGE);
      if (column.isText) return this.applyCastColumnFilter(q, sql.raw(column.col), filter, { keepBlanks: true });
      const op = filter.op || 'equals';
      if (op !== 'isEmpty' && op !== 'isNotEmpty' && String(filter.value ?? '').trim() === '') return q;
      return q.where((eb: AnyEB) => this.buildRuleExpression(eb, column, op, filter.value) ?? sql<SqlBool>`true`);
    }, query);
  }

  protected applyCastColumnFilter(
    query: AnyQB,
    sqlExpression: ReturnType<typeof sql>,
    filter: GridColumnFilter | undefined,
    { keepBlanks = false }: { keepBlanks?: boolean } = {},
  ) {
    if (!filter) {
      return query;
    }
    const op = filter.op || 'contains';
    const val = filter.value;

    if (op !== 'isEmpty' && op !== 'isNotEmpty') {
      if (val === undefined || val === null || String(val).trim() === '') {
        return query;
      }
    }

    // Users may type * as a wildcard; typedPattern turns it into SQL %.
    // The operator's own wrapping is always applied — Postgres collapses %% naturally.
    const normalized = typedPattern(String(val));
    if (op === 'in') return this.whereAnyOf(query, sqlExpression, val);
    const whereNot = (pattern: string) =>
      query.where(
        keepBlanks
          ? sql<boolean>`(${sqlExpression} NOT ILIKE ${pattern} OR ${sqlExpression} IS NULL)`
          : sql<boolean>`${sqlExpression} NOT ILIKE ${pattern}`,
      );

    switch (op) {
      case 'equals':
        return query.where(sql<boolean>`${sqlExpression} ILIKE ${normalized}`);
      case 'startsWith':
        return query.where(sql<boolean>`${sqlExpression} ILIKE ${normalized + '%'}`);
      case 'endsWith':
        return query.where(sql<boolean>`${sqlExpression} ILIKE ${'%' + normalized}`);
      case 'notContains':
        return whereNot(`%${normalized}%`);
      case 'notEquals':
        return whereNot(normalized);
      case 'isEmpty':
        // Kysely adds no parentheses around raw SQL. Without them the OR would cancel every other
        // condition, the tenant included.
        return query.where(sql<boolean>`(${sqlExpression} IS NULL OR ${sqlExpression} = '')`);
      case 'isNotEmpty':
        return query.where(sql<boolean>`(${sqlExpression} IS NOT NULL AND ${sqlExpression} != '')`);
      case 'contains':
      default:
        return query.where(sql<boolean>`${sqlExpression} ILIKE ${'%' + normalized + '%'}`);
    }
  }

  protected normalizeSearch(raw: string | null | undefined): string | undefined {
    if (!raw || !raw.trim()) return undefined;
    return `%${typedPattern(raw.trim().toLowerCase().replace(/\s+/g, ' '))}%`;
  }

  protected getDelete(trx?: Transaction<Models>): DeleteQueryBuilder<Models, T, DeleteResult> {
    return (trx
      ? trx.deleteFrom(this.table)
      : BaseRepository._db.deleteFrom(this.table)) as unknown as DeleteQueryBuilder<Models, T, DeleteResult>;
  }

  protected getInsert(trx?: Transaction<Models>): InsertQueryBuilder<Models, T, InsertResult> {
    return trx ? trx.insertInto(this.table) : BaseRepository._db.insertInto(this.table);
  }

  protected getSelect(trx?: Transaction<Models>): SelectQueryBuilder<Models, T, Selectable<Models[T]>> {
    const ret = trx ? trx.selectFrom(this.table) : BaseRepository._db.selectFrom(this.table);

    return ret as unknown as SelectQueryBuilder<Models, T, Selectable<Models[T]>>;
  }

  protected getSelectWithColumns(options?: QueryParams<T>, trx?: Transaction<Models>) {
    const query = this.getSelect(trx);
    return this.applyOptions(query, options);
  }

  public getUpdate(trx?: Transaction<Models>): UpdateQueryBuilder<Models, T, T, UpdateResult> {
    const ret = trx ? trx.updateTable(this.table) : BaseRepository._db.updateTable(this.table);
    return ret as unknown as UpdateQueryBuilder<Models, T, T, UpdateResult>;
  }

  // SECURITY (S-8, schema review 2026-07-06): `mapping.col` is interpolated verbatim via
  // sql.raw() and MUST NEVER contain client input. Callers resolve it from a
  // server-side columnMapping allow-list (see applyAdvancedFilters); a client's
  // raw field string is only ever used as a lookup key into that map, never passed
  // here directly. Filter *values* are always bound parameters. Preserve this
  // invariant when adding call sites.
  protected buildRuleExpression(
    eb: AnyEB,
    mapping: ColumnMapping,
    op: string,
    val: unknown,
  ): Expression<SqlBool> | null {
    const column = mapping.col;
    const isCast = !!mapping.isCast;
    // Numeric columns (computed day counts, dollar totals) compare as numbers, never through
    // ILIKE — and their emptiness is IS NULL alone, because `= ''` is a type error against a
    // numeric expression. A value that is not a number is refused: left out, the rule would
    // match everybody, and a list or a mailing would then hold people the rule was meant to
    // keep out. A text operator still drops the rule, as an unmapped field does.
    if (mapping.numeric || mapping.date) {
      const pattern = op || 'equals';
      if (pattern === 'isEmpty' || pattern === 'empty') return sql<SqlBool>`${sql.raw(column)} IS NULL`;
      if (pattern === 'isNotEmpty' || pattern === 'notempty') return sql<SqlBool>`${sql.raw(column)} IS NOT NULL`;
      const n = mapping.date
        ? parseCustomDate(val)
        : Number(
            String(val ?? '')
              .trim()
              .replaceAll(',', ''),
          );
      if (n === null) throw new BadRequestError(NOT_A_DATE_MESSAGE);
      if (typeof n === 'number' && !Number.isFinite(n)) throw new BadRequestError(NOT_A_NUMBER_MESSAGE);
      switch (pattern) {
        case 'gt':
          return sql<SqlBool>`${sql.raw(column)} > ${n}`;
        case 'gte':
          return sql<SqlBool>`${sql.raw(column)} >= ${n}`;
        case 'lt':
          return sql<SqlBool>`${sql.raw(column)} < ${n}`;
        case 'lte':
          return sql<SqlBool>`${sql.raw(column)} <= ${n}`;
        case 'equals':
          return sql<SqlBool>`${sql.raw(column)} = ${n}`;
        case 'notEquals':
          return sql<SqlBool>`${sql.raw(column)} != ${n}`;
        default:
          return null;
      }
    }
    // Users may type * as a wildcard; typedPattern turns it into SQL %.
    // The operator's own wrapping is always applied — Postgres collapses %% naturally.
    const normalized = typedPattern(String(val ?? ''));
    // "Is set, but not" and "is set, without" leave out records with no value, whether that is NULL
    // (NOT ILIKE never matches it) or the empty string a form saves for a box left blank.
    const setButNot = (unwanted: string) =>
      isCast
        ? sql<SqlBool>`(${sql.raw(column)} NOT ILIKE ${unwanted} AND ${sql.raw(column)} != '')` // parentheses: see applyCastColumnFilter
        : eb.and([eb(column, 'not ilike', unwanted), eb(column, '!=', '')]);

    const pattern = op || 'contains';
    switch (pattern) {
      case 'equals':
        return isCast ? sql<SqlBool>`${sql.raw(column)} ILIKE ${normalized}` : eb(column, 'ilike', normalized);
      case 'startsWith':
        return isCast
          ? sql<SqlBool>`${sql.raw(column)} ILIKE ${normalized + '%'}`
          : eb(column, 'ilike', `${normalized}%`);
      case 'endsWith':
        return isCast
          ? sql<SqlBool>`${sql.raw(column)} ILIKE ${'%' + normalized}`
          : eb(column, 'ilike', `%${normalized}`);
      case 'notContains':
        return setButNot(`%${normalized}%`);
      case 'notEquals':
        return setButNot(normalized);
      case 'isEmpty':
      case 'empty':
        return isCast
          ? sql<SqlBool>`(${sql.raw(column)} IS NULL OR ${sql.raw(column)} = '')` // parentheses: see applyCastColumnFilter
          : eb.or([eb(column, 'is', null), eb(column, '=', '')]);
      case 'isNotEmpty':
      case 'notempty':
        return isCast
          ? sql<SqlBool>`(${sql.raw(column)} IS NOT NULL AND ${sql.raw(column)} != '')`
          : eb.and([eb(column, 'is not', null), eb(column, '!=', '')]);
      case 'contains':
      default:
        return isCast
          ? sql<SqlBool>`${sql.raw(column)} ILIKE ${'%' + normalized + '%'}`
          : eb(column, 'ilike', `%${normalized}%`);
    }
  }

  protected applyAdvancedFilters(
    query: AnyQB,
    advancedFilterModel:
      | QueryBuilderNode
      | { conjunction: 'AND' | 'OR'; rules: { field: string; op: string; value: unknown }[] }
      | undefined,
    columnMapping: Record<string, RuleMapping>,
  ) {
    if (!advancedFilterModel) {
      return query;
    }

    const isLegacy = !('kind' in advancedFilterModel) || (advancedFilterModel as { kind: unknown }).kind !== 'group';
    let rootGroup: QueryBuilderGroupNode;

    if (isLegacy) {
      const legacyModel = advancedFilterModel as {
        conjunction: 'AND' | 'OR';
        rules: { field: string; op: string; value: unknown }[];
      };
      if (!Array.isArray(legacyModel.rules) || legacyModel.rules.length === 0) {
        return query;
      }
      rootGroup = {
        kind: 'group',
        id: 'legacy-root',
        conjunction: legacyModel.conjunction,
        rules: legacyModel.rules.map((r, i) => ({
          kind: 'rule',
          id: `legacy-rule-${i}`,
          field: r.field,
          op: r.op,
          value: r.value,
        })),
      };
    } else {
      rootGroup = advancedFilterModel as QueryBuilderGroupNode;
    }

    return query.where((eb: AnyEB) => {
      const expression = this.buildGroupExpression(eb, rootGroup, columnMapping);
      return expression ?? sql<SqlBool>`true`;
    });
  }

  /**
   * One rule on a record's tags or issues, as its own lookup. The query around it has one joined row
   * per tag, so two rules that both read that row could never hold together ("tag is donor AND tag is
   * volunteer"). A negative operator keeps its documented meaning: the record has some OTHER tag.
   */
  private buildTagRuleExpression(eb: AnyEB, lookup: TagRuleLookup, op: string, val: unknown): Expression<SqlBool> {
    const names = eb
      .selectFrom(`${lookup.mapTable} as rule_map`)
      .innerJoin('tags as rule_tag', 'rule_tag.id', 'rule_map.tag_id')
      .select('rule_tag.id')
      .where('rule_map.tenant_id', '=', lookup.tenantId)
      .whereRef(`rule_map.${lookup.ownerColumn}`, '=', lookup.recordRef)
      .where('rule_tag.type', '=', lookup.type);
    if (op === 'isEmpty' || op === 'empty') return eb.not(eb.exists(names));
    if (op === 'isNotEmpty' || op === 'notempty') return eb.exists(names);
    return eb.exists(
      names.where(
        (inner: AnyEB) => this.buildRuleExpression(inner, { col: 'rule_tag.name' }, op, val) ?? sql<SqlBool>`true`,
      ),
    );
  }

  /** One rule on what a person answered: somebody matches when any one of their answers does. */
  private buildAnswerRuleExpression(
    eb: AnyEB,
    answers: RawBuilder<{ answer: string }>,
    op: string,
    val: unknown,
  ): Expression<SqlBool> {
    const given = eb.selectFrom(sql`(${answers})`.as('given')).select('given.answer');
    if (op === 'isEmpty' || op === 'empty') return eb.not(eb.exists(given));
    if (op === 'isNotEmpty' || op === 'notempty') return eb.exists(given);
    return eb.exists(
      given.where((inner: AnyEB) => this.buildRuleExpression(inner, { col: 'given.answer' }, op, val) ?? sql`true`),
    );
  }

  private buildGroupExpression(
    eb: AnyEB,
    group: QueryBuilderGroupNode,
    columnMapping: Record<string, RuleMapping>,
    depth = 0,
  ): Expression<SqlBool> | null {
    // The rule builder nests groups, and this walks them recursively. The UI never goes more
    // than a couple of levels deep, so anything past this is a hand-crafted payload trying to
    // blow the stack — refuse it rather than recursing.
    if (depth > MAX_FILTER_DEPTH) {
      throw new Error(`Advanced filter is nested more than ${MAX_FILTER_DEPTH} levels deep.`);
    }

    if (!group.rules || group.rules.length === 0) {
      return null;
    }

    const expressions = group.rules
      .map((node) => {
        if (node.kind === 'rule') {
          const mapping = columnMapping[node.field];
          if (!mapping) {
            // Left out, the rule would match everybody.
            if (customFieldIdOf(node.field)) throw new BadRequestError(CUSTOM_FIELD_GONE_MESSAGE);
            return null;
          }

          if (node.op !== 'isEmpty' && node.op !== 'isNotEmpty' && node.op !== 'empty' && node.op !== 'notempty') {
            if (node.value === undefined || node.value === null || String(node.value).trim() === '') {
              return null;
            }
          }

          const mappedOp = node.op === 'eq' ? 'equals' : node.op === 'neq' ? 'notEquals' : node.op;
          if ('answerLookup' in mapping) {
            return this.buildAnswerRuleExpression(eb, mapping.answerLookup, mappedOp, node.value);
          }
          if ('tagLookup' in mapping) {
            return this.buildTagRuleExpression(eb, mapping.tagLookup, mappedOp, node.value);
          }
          return this.buildRuleExpression(eb, mapping, mappedOp, node.value);
        } else {
          return this.buildGroupExpression(eb, node, columnMapping, depth + 1);
        }
      })
      .filter((expression) => expression != null);

    if (expressions.length === 0) return null;
    if (expressions.length === 1) return expressions[0] ?? null;

    return group.conjunction === 'OR' ? eb.or(expressions) : eb.and(expressions);
  }
}

/** Where the rules on a record's tags (or its issues) look the names up. Server-side values only. */
export interface TagRuleLookup {
  mapTable: 'map_peoples_tags' | 'map_households_tags';
  /** The mapping table's column that names the record. */
  ownerColumn: 'person_id' | 'household_id';
  /** The record's id in the surrounding query. */
  recordRef: 'persons.id' | 'households.id';
  type: 'tag' | 'issue';
  tenantId: string;
}

/**
 * How a rule reads a column. `isCast`: `col` is an SQL expression of type text, not a plain column.
 * `numeric`: it compares as a number. `date`: it is text in the form YYYY-MM-DD and compares as a date.
 */
export type ColumnMapping = { col: string; isCast?: boolean; numeric?: boolean; date?: boolean };
/**
 * What a rule's field name stands for: a column, a lookup of the record's tags, or a query that gives
 * the person's answers, one `answer` per row.
 */
type RuleMapping = ColumnMapping | { tagLookup: TagRuleLookup } | { answerLookup: RawBuilder<{ answer: string }> };

export type JoinedQueryParams = {
  searchStr?: string;
  startRow?: number;
  endRow?: number;
  sortModel?: {
    colId: string;
    sort: 'asc' | 'desc';
  }[];
  filterModel?: Record<string, unknown>;
  columns?: (string | ReferenceExpression<Models, keyof Models> | TypeTableColumns<keyof Models>)[];
  groupBy?: (string | SelectExpression<Models, keyof Models>)[];
  limit?: number;
  offset?: number;
  orderBy?: (string | OrderByExpression<Models, keyof Models, object>)[];
  advancedFilterModel?:
    | QueryBuilderNode
    | {
        conjunction: 'AND' | 'OR';
        rules: { field: string; op: string; value: unknown }[];
      };
};

export type QueryParams<T extends keyof Models> = {
  searchStr?: string;
  startRow?: number;
  endRow?: number;
  sortModel?: {
    colId: string;
    sort: 'asc' | 'desc';
  }[];
  filterModel?: Record<string, unknown>;
  columns?: ReferenceExpression<Models, T>[];
  groupBy?: (keyof Models[T])[];
  limit?: number;
  offset?: number;
  orderBy?: OrderByExpression<Models, T, object>[];
};

export function ref<TTable extends keyof Models, TColumn extends keyof Models[TTable]>(
  table: TTable,
  column: TColumn,
): ReferenceExpression<Models, TTable> {
  return `${String(table)}.${String(column)}` as ReferenceExpression<Models, TTable>;
}
