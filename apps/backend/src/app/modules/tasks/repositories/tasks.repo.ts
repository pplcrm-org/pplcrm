import type { RawBuilder, Selectable, Transaction, UpdateResult } from 'kysely';
import { sql } from 'kysely';

import type { QueryParams } from '../../../lib/base.repo';
import { fullNameSql } from '../../../lib/full-name';
import { escapeLike } from '../../../lib/like-escape';
import { personActivityLabel } from '../../../lib/person-activity-label';
import { BaseRepository } from '../../../lib/base.repo';
import type { Models, OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';
import { TASK_OPEN_FIRST_SORT, TASK_OPEN_STATUSES } from '../../../../../../../libs/common/src';
import type { GridFilterModel, ReorderTasksType } from '../../../../../../../libs/common/src';

type TaskStatus = NonNullable<Models['tasks']['status']>;
type TaskPriority = NonNullable<Models['tasks']['priority']>;

/** A task open enough to count toward SLA-breach / count-sentence math (spec §4). */
export interface OpenTaskForSla {
  assigned_to: string | null;
  created_at: Date;
  id: string;
}

/**
 * Whether a task belongs to the archive or to the Tasks page. The page's query and the export of
 * every task both use it, so the file holds the rows the page shows.
 */
export const taskArchiveCondition = (archived: boolean): RawBuilder<boolean> =>
  archived ? sql<boolean>`tasks.status = 'archived'` : sql<boolean>`tasks.status != 'archived'`;

/** What the board reorder reads about each card: enough to verify ownership and see a status change. */
export type TaskReorderRow = Pick<Selectable<Models['tasks']>, 'id' | 'status' | 'name'>;

/** What a change to several tasks reads about each one: the values it may replace, and what a notice says. */
export type TaskBulkRow = Pick<
  Selectable<Models['tasks']>,
  'id' | 'name' | 'details' | 'status' | 'assigned_to' | 'due_at'
>;

/** How the person a task is about is named: their full name, else their email address, else NULL. */
const personLabelSql = (alias: string): RawBuilder<string | null> =>
  sql<string | null>`COALESCE(NULLIF(${fullNameSql(alias)}, ''), ${sql.ref(`${alias}.email`)})`;

/** The stored progress of one import: its resume offset, its counters and the reasons recorded so far. */
export type TaskImportProgress = Pick<
  Selectable<Models['data_imports']>,
  'processed_row_offset' | 'inserted_count' | 'error_count' | 'skipped_count' | 'skip_reasons' | 'error_message'
>;

/** What the task importer reads about each workspace user to resolve an "assigned to" cell. */
export type TaskImportAssignee = Pick<Selectable<Models['authusers']>, 'id' | 'first_name' | 'last_name' | 'email'>;

export class TasksRepo extends BaseRepository<'tasks'> {
  constructor() {
    super('tasks');
  }

  public async countArchived(tenant_id: string) {
    const res = await this.getSelect()
      .select(({ fn }) => [fn.count<string>('id').as('total')])
      .where('tasks.tenant_id', '=', tenant_id)
      .where('tasks.status', '=', 'archived')
      .execute();
    const total = res?.[0]?.['total'] as unknown as number;
    return Number(total || 0);
  }

  public async countExcludingArchived(tenant_id: string) {
    const res = await this.getSelect()
      .select(({ fn }) => [fn.count<string>('id').as('total')])
      .where('tenant_id', '=', tenant_id)
      .where('status', '!=', 'archived')
      .execute();
    const total = res?.[0]?.['total'] as unknown as number;
    return Number(total || 0);
  }

  /**
   * Open tasks (todo/in_progress/waiting) with just enough columns to compute SLA breach.
   *
   * `createdBefore` is the calendar-age pre-filter: a task can only be past its working-hours SLA
   * if it is at least that old in calendar time (working-hours age never exceeds calendar age), so
   * the caller passes `now - SLA` and the working-hours arithmetic runs only on the survivors
   * instead of every open task.
   */
  public async getOpenForSla(tenant_id: string, createdBefore: Date): Promise<OpenTaskForSla[]> {
    const rows = await this.getSelect()
      .select(['id', 'created_at', 'assigned_to'])
      .where('tenant_id', '=', tenant_id)
      .where('status', 'in', [...TASK_OPEN_STATUSES])
      .where('created_at', '<=', createdBefore)
      .execute();
    return rows.map((r) => ({
      id: String(r.id),
      created_at: r.created_at,
      assigned_to: r.assigned_to == null ? null : String(r.assigned_to),
    }));
  }

  public async countOpen(tenant_id: string): Promise<number> {
    const res = await this.getSelect()
      .select(({ fn }) => [fn.count<string>('id').as('total')])
      .where('tenant_id', '=', tenant_id)
      .where('status', 'in', [...TASK_OPEN_STATUSES])
      .execute();
    return Number(res?.[0]?.['total'] ?? 0);
  }

  public async countOpenUnassigned(tenant_id: string): Promise<number> {
    const res = await this.getSelect()
      .select(({ fn }) => [fn.count<string>('id').as('total')])
      .where('tenant_id', '=', tenant_id)
      .where('status', 'in', [...TASK_OPEN_STATUSES])
      .where('assigned_to', 'is', null)
      .execute();
    return Number(res?.[0]?.['total'] ?? 0);
  }

  public async countOpenAssignedTo(tenant_id: string, user_id: string): Promise<number> {
    const res = await this.getSelect()
      .select(({ fn }) => [fn.count<string>('id').as('total')])
      .where('tenant_id', '=', tenant_id)
      .where('status', 'in', [...TASK_OPEN_STATUSES])
      .where('assigned_to', '=', user_id)
      .execute();
    return Number(res?.[0]?.['total'] ?? 0);
  }

  public async countOpenDueBefore(tenant_id: string, moment: Date): Promise<number> {
    const res = await this.getSelect()
      .select(({ fn }) => [fn.count<number>('id').as('total')])
      .where('tenant_id', '=', tenant_id)
      .where('status', 'in', [...TASK_OPEN_STATUSES])
      .where('due_at', '<', moment)
      .execute();
    return Number(res?.[0]?.['total'] ?? 0);
  }

  private buildTasksQueryBuilder(
    tenant_id: string,
    isArchived: boolean,
    options?: QueryParams<'tasks'>,
    trx?: Transaction<Models>,
  ) {
    const text = this.normalizeSearch(options?.searchStr);
    const filterModel = (options?.filterModel ?? {}) as GridFilterModel;
    // Extract priority/assigned_to sort to apply custom ordering
    const pri = options?.sortModel?.find((s) => s.colId === 'priority');
    const ass = options?.sortModel?.find((s) => s.colId === 'assigned_to');
    // The sort model as given: this one has to come before the columns after it.
    const openFirst = options?.sortModel?.some((s) => s.colId === TASK_OPEN_FIRST_SORT) ? options.sortModel : null;

    const rest = {
      ...(options || {}),
      // team_name and person_name are joined columns, not real tasks columns; select() below adds them.
      columns: options?.columns?.filter((c) => !['team_name', 'person_name'].includes(String(c))),
      sortModel: openFirst
        ? undefined
        : options?.sortModel?.filter((s) => s.colId !== 'priority' && s.colId !== 'assigned_to'),
    } as QueryParams<'tasks'>;

    const hasAssignedFilter = !!filterModel?.['assigned_to']?.value || typeof filterModel?.['assigned_to'] === 'string';
    const hasCreatedFilter =
      !!filterModel?.['createdby_id']?.value || typeof filterModel?.['createdby_id'] === 'string';
    const joinAssign = !!ass || !!text || hasAssignedFilter;
    const joinCreator = !!text || hasCreatedFilter;

    const applyGridFilters = <QB extends ReturnType<typeof this.getSelectWithColumns>>(qb: QB) =>
      qb
        .$if(!!filterModel?.['name']?.value, (q) =>
          q.where('tasks.name', 'ilike', `%${escapeLike(String(filterModel['name']?.value))}%`),
        )
        .$if(!!filterModel?.['status']?.value, (q) => {
          const raw = filterModel['status']?.value;
          const vals = Array.isArray(raw) ? raw : [raw];
          const norm = vals.map((v) => String(v).trim().toLowerCase().replace(/\s+/g, '_')).filter(Boolean);
          return norm.length ? q.where('tasks.status', 'in', norm as TaskStatus[]) : q;
        })
        .$if(!!filterModel?.['priority']?.value, (q) => {
          const raw = filterModel['priority']?.value;
          const vals = Array.isArray(raw) ? raw : [raw];
          const norm = vals.map((v) => String(v).trim().toLowerCase()).filter(Boolean);
          return norm.length ? q.where('tasks.priority', 'in', norm as TaskPriority[]) : q;
        })
        .$if(!!filterModel?.['due_at']?.value, (q) =>
          q.where(
            sql<boolean>`CAST(tasks.due_at AS TEXT) ILIKE ${'%' + escapeLike(String(filterModel['due_at']?.value)) + '%'}`,
          ),
        )
        .$if(!!hasAssignedFilter, (q) => {
          const raw = filterModel['assigned_to']?.value ?? filterModel['assigned_to'];
          const arr = Array.isArray(raw) ? raw : [raw];
          const parts = arr
            .map((v) => String(v || '').trim())
            .filter(Boolean)
            .map((val): RawBuilder<boolean> | null => {
              const low = val.toLowerCase();
              if (low === 'not assigned' || low === 'unassigned') return sql<boolean>`tasks.assigned_to IS NULL`;
              const isNumeric = /^\d+$/.test(val);
              if (isNumeric)
                return sql<boolean>`(
                  ${fullNameSql('au_assign')} ILIKE ${'%' + escapeLike(val) + '%'} OR
                  tasks.assigned_to = ${Number(val)}
                )`;
              return sql<boolean>`${fullNameSql('au_assign')} ILIKE ${'%' + escapeLike(val) + '%'}`;
            })
            .filter((p): p is RawBuilder<boolean> => p !== null);
          if (!parts.length) return q;
          const orExpr = parts.reduce((acc, cur) => sql<boolean>`${acc} OR ${cur}`);
          return q.where(sql<boolean>`(${orExpr})`);
        })
        .$if(!!hasCreatedFilter, (q) => {
          const raw = filterModel['createdby_id']?.value ?? filterModel['createdby_id'];
          const arr = Array.isArray(raw) ? raw : [raw];
          const parts = arr
            .map((v) => String(v || '').trim())
            .filter(Boolean)
            .map((val): RawBuilder<boolean> | null => {
              const isNumeric = /^\d+$/.test(val);
              if (isNumeric)
                return sql<boolean>`(
                  ${fullNameSql('au_created')} ILIKE ${'%' + escapeLike(val) + '%'} OR
                  tasks.createdby_id = ${Number(val)}
                )`;
              return sql<boolean>`${fullNameSql('au_created')} ILIKE ${'%' + escapeLike(val) + '%'}`;
            })
            .filter((p): p is RawBuilder<boolean> => p !== null);
          if (!parts.length) return q;
          const orExpr = parts.reduce((acc, cur) => sql<boolean>`${acc} OR ${cur}`);
          return q.where(sql<boolean>`(${orExpr})`);
        })
        .$if(!!filterModel?.['team_id']?.value, (q) =>
          q.where('tasks.team_id', '=', filterModel['team_id']?.value as string),
        )
        .$if(!!filterModel?.['person_id']?.value, (q) =>
          q.where('tasks.person_id', '=', String(filterModel['person_id']?.value)),
        );

    return applyGridFilters(this.getSelectWithColumns(rest, trx))
      .$if(joinAssign, (qb) => qb.leftJoin('authusers as au_assign', 'au_assign.id', 'tasks.assigned_to'))
      .$if(joinCreator, (qb) => qb.leftJoin('authusers as au_created', 'au_created.id', 'tasks.createdby_id'))
      .leftJoin('teams', 'teams.id', 'tasks.team_id')
      .leftJoin('persons as task_person', (join) =>
        join.onRef('task_person.id', '=', 'tasks.person_id').onRef('task_person.tenant_id', '=', 'tasks.tenant_id'),
      )
      .select(['teams.name as team_name', personLabelSql('task_person').as('person_name')])
      .where('tasks.tenant_id', '=', tenant_id)
      .where(taskArchiveCondition(isArchived))
      .$if(!!text, (qb) =>
        qb.where(
          sql<boolean>`(
            LOWER(tasks.name) LIKE ${text} OR
            LOWER(COALESCE(tasks.details, '')) LIKE ${text} OR
            LOWER(COALESCE(tasks.status, '')) LIKE ${text} OR
            LOWER(COALESCE(tasks.priority, '')) LIKE ${text} OR
            LOWER(COALESCE(teams.name, '')) LIKE ${text} OR
            LOWER(COALESCE(${personLabelSql('task_person')}, '')) LIKE ${text} OR
            LOWER(COALESCE(au_assign.first_name, '')) LIKE ${text} OR
            LOWER(COALESCE(au_assign.last_name, '')) LIKE ${text} OR
            LOWER(${fullNameSql('au_assign')}) LIKE ${text} OR
            LOWER(COALESCE(au_created.first_name, '')) LIKE ${text} OR
            LOWER(COALESCE(au_created.last_name, '')) LIKE ${text} OR
            LOWER(${fullNameSql('au_created')}) LIKE ${text}
          )`,
        ),
      )
      .$if(!!openFirst, (qb) =>
        (openFirst ?? []).reduce((q, { colId, sort }) => {
          if (colId === TASK_OPEN_FIRST_SORT) {
            return q.orderBy(sql`(tasks.status IN (${sql.join([...TASK_OPEN_STATUSES])})) IS NOT TRUE`, sort);
          }
          // Tasks without a due date come last in either direction.
          if (colId === 'due_at') {
            return q.orderBy('tasks.due_at', (ob) => (sort === 'desc' ? ob.desc().nullsLast() : ob.asc().nullsLast()));
          }
          return colId === 'position' || colId === 'created_at' ? q.orderBy(`tasks.${colId}`, sort) : q;
        }, qb),
      )
      .$if(!!pri, (qb) =>
        qb.orderBy(
          sql`CASE tasks.priority WHEN 'urgent' THEN 1 WHEN 'high' THEN 2 WHEN 'medium' THEN 3 WHEN 'low' THEN 4 ELSE 5 END`,
          pri?.sort,
        ),
      )
      .$if(!!ass, (qb) => qb.orderBy(fullNameSql('au_assign'), ass?.sort))
      .orderBy('tasks.id');
  }

  public async getAllArchived(tenant_id: string, options?: QueryParams<'tasks'>) {
    return this.buildTasksQueryBuilder(tenant_id, true, options).execute();
  }

  public async getAllArchivedWithCount(tenant_id: string, options?: QueryParams<'tasks'>, trx?: Transaction<Models>) {
    const rows = (await this.buildTasksQueryBuilder(tenant_id, true, options, trx)
      .select(() => [sql<string>`count(*) over()`.as('total')])
      .execute()) as Array<Record<string, unknown> & { total: string }>;
    const count = Number(rows[0]?.total ?? 0);
    return { rows: rows.map(({ total: _total, ...rest }) => rest), count };
  }

  public async getAllExcludingArchived(tenant_id: string, options?: QueryParams<'tasks'>) {
    return this.buildTasksQueryBuilder(tenant_id, false, options).execute();
  }

  public async getAllExcludingArchivedWithCount(
    tenant_id: string,
    options?: QueryParams<'tasks'>,
    trx?: Transaction<Models>,
  ) {
    const rows = (await this.buildTasksQueryBuilder(tenant_id, false, options, trx)
      .select(() => [sql<string>`count(*) over()`.as('total')])
      .execute()) as Array<Record<string, unknown> & { total: string }>;
    const count = Number(rows[0]?.total ?? 0);
    return { rows: rows.map(({ total: _total, ...rest }) => rest), count };
  }

  public async getIdsByFileId(
    input: { tenant_id: string; file_id: string },
    trx?: Transaction<Models>,
  ): Promise<string[]> {
    if (!input.file_id) return [];
    const rows = await this.getSelect(trx)
      .select('id')
      .where('tenant_id', '=', input.tenant_id)
      .where('file_id', '=', input.file_id)
      .execute();
    return rows.map((row) => (row.id != null ? String(row.id) : '')).filter((id) => id.length > 0);
  }

  public async clearFileIdForImport(
    input: { tenant_id: string; import_id: string; user_id: string },
    trx?: Transaction<Models>,
  ) {
    await this.getUpdate(trx)
      .set({
        file_id: null,
        updated_at: new Date(),
        updatedby_id: input.user_id,
      } as OperationDataType<'tasks', 'update'>)
      .where('tenant_id', '=', input.tenant_id)
      .where('file_id', '=', input.import_id)
      .executeTakeFirst();
  }

  /** The name of the person a task is about, as the task list shows it. */
  public async findPersonName(input: { tenant_id: string; person_id: string }): Promise<string | null> {
    const person = await this.db
      .selectFrom('persons')
      .select(personLabelSql('persons').as('person_name'))
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.person_id)
      .executeTakeFirst();
    return person?.person_name ?? null;
  }

  /** A workspace user's full name, for the history of the tasks given to them. */
  public async findUserName(input: { tenant_id: string; id: string }): Promise<string | null> {
    const user = await this.db
      .selectFrom('authusers')
      .select(fullNameSql('authusers').as('name'))
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .executeTakeFirst();
    return user?.name || null;
  }

  /** The listed tasks that are still in use, locked until the change to them is saved. */
  public findForBulkUpdate(
    input: { tenant_id: string; ids: string[] },
    trx: Transaction<Models>,
  ): Promise<TaskBulkRow[]> {
    return trx
      .selectFrom('tasks')
      .select(['id', 'name', 'details', 'status', 'assigned_to', 'due_at'])
      .where('tenant_id', '=', input.tenant_id)
      .where('id', 'in', input.ids)
      .where(taskArchiveCondition(false))
      .orderBy('id')
      .forUpdate()
      .execute();
  }

  /** Give every listed task the same values, inside the caller's transaction. */
  public async updateTasks(
    input: { tenant_id: string; ids: string[]; row: OperationDataType<'tasks', 'update'> },
    trx: Transaction<Models>,
  ): Promise<void> {
    await this.getUpdate(trx)
      .set(input.row)
      .where('tenant_id', '=', input.tenant_id)
      .where('id', 'in', input.ids)
      .execute();
  }

  /** The listed tasks that belong to the tenant, read inside the reorder's transaction. */
  public findForReorder(
    input: { tenant_id: string; ids: string[] },
    trx: Transaction<Models>,
  ): Promise<TaskReorderRow[]> {
    return trx
      .selectFrom('tasks')
      .select(['id', 'status', 'name'])
      .where('tenant_id', '=', input.tenant_id)
      .where('id', 'in', input.ids)
      .execute();
  }

  /**
   * Seat one card at `position` in the board column `status`, inside the reorder's transaction. Only the
   * card that was `moved` there may change status; any other card is written only while it is still in
   * that column, so a change of status that somebody else saves at the same moment is kept.
   */
  public async setBoardPosition(
    input: {
      tenant_id: string;
      id: string;
      position: number;
      status: ReorderTasksType['columns'][number]['status'];
      moved: boolean;
      user_id: string;
    },
    trx: Transaction<Models>,
  ): Promise<void> {
    const update = trx
      .updateTable('tasks')
      .set({
        position: input.position,
        status: input.status,
        updatedby_id: input.user_id,
      } as OperationDataType<'tasks', 'update'>)
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id);
    await (input.moved ? update : update.where('status', '=', input.status)).execute();
  }

  /** The resume offset, counters and recorded reasons of one import. */
  public findImportProgress(input: { tenant_id: string; import_id: string }): Promise<TaskImportProgress | undefined> {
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
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.import_id)
      .executeTakeFirst();
  }

  /** Every user of the workspace who can sign in, for matching an imported "assigned to" cell by id, email or name. */
  public findUsersForImportAssignment(tenant_id: string): Promise<TaskImportAssignee[]> {
    return this.db
      .selectFrom('authusers')
      .select(['id', 'first_name', 'last_name', 'email'])
      .where('tenant_id', '=', tenant_id)
      .where('deleted_at', 'is', null)
      .where('deactivated_at', 'is', null)
      .execute();
  }

  /**
   * Move an import's row cursor from `from_offset` to `to_offset` by compare-and-set, inside the
   * chunk's transaction. No row is updated when the stored offset is no longer `from_offset`.
   */
  public advanceImportCursor(
    input: { tenant_id: string; import_id: string; from_offset: number; to_offset: number },
    trx: Transaction<Models>,
  ): Promise<UpdateResult> {
    return trx
      .updateTable('data_imports')
      .set({ processed_row_offset: input.to_offset })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.import_id)
      .where('processed_row_offset', '=', input.from_offset)
      .executeTakeFirst();
  }

  /** Insert one batch of imported task rows inside the chunk's transaction. */
  public async insertImportedTasks(
    rows: OperationDataType<'tasks', 'insert'>[],
    trx: Transaction<Models>,
  ): Promise<void> {
    await trx
      .insertInto('tasks')
      .values(rows)
      .returningAll() // Adheres to repository rules
      .execute();
  }

  /**
   * Record the counters, reasons and cursor of a chunk that committed no rows, by the same
   * compare-and-set on the cursor as {@link advanceImportCursor}.
   */
  public recordUncommittedImportChunk(input: {
    tenant_id: string;
    import_id: string;
    from_offset: number;
    to_offset: number;
    inserted_count: number;
    error_count: number;
    skipped_count: number;
    skip_reasons: string;
    user_id: string;
  }): Promise<UpdateResult> {
    return this.db
      .updateTable('data_imports')
      .set({
        inserted_count: input.inserted_count,
        error_count: input.error_count,
        skipped_count: input.skipped_count,
        skip_reasons: input.skip_reasons,
        processed_row_offset: input.to_offset,
        updatedby_id: input.user_id,
        updated_at: new Date(),
      })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.import_id)
      .where('processed_row_offset', '=', input.from_offset)
      .executeTakeFirst();
  }

  /** The names of teams or persons, by id. One without a name, or that is gone, is left out. */
  public async findNames(
    input: { tenant_id: string; table: 'teams' | 'persons'; ids: string[] },
    trx?: Transaction<Models>,
  ): Promise<Map<string, string>> {
    const { tenant_id, table, ids } = input;
    if (ids.length === 0) return new Map();
    const db = trx ?? this.db;
    if (table === 'teams') {
      const teams = await db
        .selectFrom('teams')
        .select(['id', 'name'])
        .where('tenant_id', '=', tenant_id)
        .where('id', 'in', ids)
        .execute();
      return new Map(teams.map((team) => [team.id, team.name]));
    }
    const persons = await db
      .selectFrom('persons')
      .select(['id', 'first_name', 'last_name'])
      .where('tenant_id', '=', tenant_id)
      .where('id', 'in', ids)
      .execute();
    return new Map(
      persons.flatMap((p) => {
        const name = personActivityLabel(p).entity_label;
        return name ? [[p.id, name] as const] : [];
      }),
    );
  }
}
