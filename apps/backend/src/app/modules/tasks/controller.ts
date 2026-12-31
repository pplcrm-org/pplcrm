import { taskAssignedEmail, tasksAssignedEmail } from '../../lib/mail/messages/staff';
import type {
  AddTaskType,
  ExportCsvInputType,
  ExportCsvResponseType,
  UpdateTaskType,
  getAllOptionsType,
} from '../../../../../../libs/common/src';

import type { IAuthKeyPayload } from '../../../../../../libs/common/src/lib/auth';
import { BaseController } from '../../lib/base.controller';

import { TasksRepo } from './repositories/tasks.repo';
import type { TaskBulkRow } from './repositories/tasks.repo';
import type { Selectable, Transaction } from 'kysely';
import type { Models, OperationDataType } from '../../../../../../libs/common/src/lib/kysely.models';
import type { QueryParams } from '../../lib/base.repo';
import { NotificationsRepo } from '../notifications/repositories/notifications.repo';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { notificationEnabled } from '../../lib/profile-preferences';
import { assertAssigneeInTenant, assertPersonInTenant, findUserToNotify } from '../../lib/tenant-members';
import { ImportsRepo } from '../imports/repositories/imports.repo';
import { createUploadImport } from '../imports/upload-intake';
import { chunkRows, fileRowOf, IMPORT_CHUNK_SIZE } from '../../lib/import-rows';
import { importRowsFailureText } from '../../lib/failure-text';
import { LOCK_TIMEOUT, runAgainAfterCollision } from '../../lib/run-again';
import { StorageService } from '../../lib/storage.service';
import { logger } from '../../logger';
import { TASK_STATUSES, TASK_STATUS_LABELS, calculateWorkingTimeMs } from '../../../../../../libs/common/src';
import type { BulkUpdateTasksType, ReorderTasksType, TaskStatus } from '../../../../../../libs/common/src';
import { ConflictError, NotFoundError } from '../../errors/app-errors';
import { SettingsRepo } from '../settings/repositories/settings.repo';
import { type SlaPolicy, settingsMapFrom, slaPolicyFrom } from '../../lib/sla-policy';
import { type AssignedTask, taskEmailDetails } from './task-email-details';

/**
 * The formats an imported due-date column may be written in, in plain words — quoted by the
 * wizard's field hint and by the skip reason a value that matches none of them produces.
 */
export const IMPORT_DUE_DATE_FORMATS = 'YYYY-MM-DD or DD/MM/YYYY';

/** Status words of other products, spelled as the importer compares them: lower case, no spaces. */
const IMPORTED_STATUS_WORDS: Readonly<Record<string, TaskStatus>> = {
  completed: 'done',
  complete: 'done',
  closed: 'done',
  finished: 'done',
  open: 'todo',
  new: 'todo',
  notstarted: 'todo',
};

/** Separator between the distinct chunk-failure messages stored in `data_imports.error_message`. */
const ERROR_MESSAGE_JOINER = '; ';

/**
 * The chunk-failure messages an earlier segment of this import already stored. A resumed or
 * continued run seeds its in-memory list from these, the same way it seeds skip_reasons, so a
 * later segment that happens to be clean cannot blank out text an earlier segment recorded.
 */
function storedErrorMessages(stored: string | null | undefined): string[] {
  return (stored ?? '').split(ERROR_MESSAGE_JOINER).filter((message) => message.length > 0);
}

const MONTHS_IN_YEAR = 12;
const CENTURY = 2000;

/** A time of day after a date, with or without seconds, "AM"/"PM" and an offset: " 14:30", "T14:30:00Z". */
const TIME_AFTER_DATE = String.raw`(?:(?:T|,?\s+)\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?\s*(?:[ap]\.?m\.?)?\s*(?:Z|[+-]\d{2}:?\d{2})?)?`;
const YEAR_FIRST_DATE = new RegExp(String.raw`^(\d{4})[-/](\d{1,2})[-/](\d{1,2})${TIME_AFTER_DATE}$`, 'i');
const DAY_FIRST_DATE = new RegExp(String.raw`^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})${TIME_AFTER_DATE}$`, 'i');
/** A time of day anywhere in a text, with the offset or "GMT" that follows it. */
const TIME_IN_TEXT =
  /\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?\s*(?:[ap]\.?m\.?)?\s*(?:(?:GMT|UTC)?\s*[+-]\d{2}:?\d{2}|GMT|UTC|Z\b)?/i;
const MONTH_NAME = /(?:^|[^a-z])(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i;

/**
 * Read one imported due-date cell.
 *
 * Handing the raw text to `new Date()` was wrong and silent: it reads `05/06/2026` (June 5th on a
 * Canadian file, the product's main market) as May 6th, and a bare number as a year. So the formats
 * are explicit:
 *
 *  - `YYYY-MM-DD` (and `YYYY/MM/DD`) — year first, unambiguous.
 *  - `D/M/YYYY`, `D-M-YYYY`, `D.M.YYYY`, also with a two-digit year — day first. When the second
 *    number is above 12 the cell can only be month-first (`05/13/2026`), so it is read that way; when
 *    both numbers are 12 or below the cell is genuinely ambiguous and day-first wins, which is what the
 *    wizard's field hint tells the person mapping the column.
 *  - A date with the month as a word and a year (`13 May 2026`) — the JavaScript parser reads these
 *    correctly.
 *
 * A time after the date is left out: a due date is a day. It is stored as the task form stores it,
 * midnight UTC on that day. Returns null for anything else — the caller records that.
 */
export function parseImportedDueDate(raw: string): Date | null {
  const text = raw.trim();
  if (!text) return null;

  const build = (year: number, month: number, day: number): Date | null => {
    if (month < 1 || month > MONTHS_IN_YEAR || day < 1 || day > 31) return null;
    const date = new Date(Date.UTC(year, month - 1, day));
    // Rejects a real-calendar impossibility such as 31/02: the Date constructor rolls it over.
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
    return date;
  };

  const yearFirst = YEAR_FIRST_DATE.exec(text);
  if (yearFirst) {
    return build(Number(yearFirst[1]), Number(yearFirst[2]), Number(yearFirst[3]));
  }

  const dayFirst = DAY_FIRST_DATE.exec(text);
  if (dayFirst) {
    const first = Number(dayFirst[1]);
    const second = Number(dayFirst[2]);
    const written = Number(dayFirst[3]);
    const year = dayFirst[3]?.length === 2 ? CENTURY + written : written;
    // Only a month-first file can put something above 12 in the middle position.
    return second > MONTHS_IN_YEAR ? build(year, first, second) : build(year, second, first);
  }

  if (!MONTH_NAME.test(text)) return null;
  // Without its time: an evening with an offset would be read as the next day.
  const dateText = text.replace(TIME_IN_TEXT, ' ');
  const parsed = new Date(dateText);
  if (isNaN(parsed.getTime())) return null;
  // Without a year in the text ("May 13") the parser makes one up.
  const numbers = dateText.match(/\d+/g) ?? [];
  if (numbers.length < 2 || !numbers.some((n) => Number(n) % 100 === parsed.getFullYear() % 100)) return null;
  return build(parsed.getFullYear(), parsed.getMonth() + 1, parsed.getDate());
}

export class TasksController extends BaseController<'tasks', TasksRepo> {
  private mailService = new TransactionalEmailService({ defaultAudience: 'staff' });

  constructor() {
    super(new TasksRepo());
  }

  public async addTask(payload: AddTaskType, auth: IAuthKeyPayload) {
    // The FK on tasks.assigned_to is not composite with tenant_id, so nothing else stops a
    // cross-tenant assignee being stored (see lib/tenant-members).
    await assertAssigneeInTenant(this.getRepo().db, auth.tenant_id, payload.assigned_to);
    await assertPersonInTenant(this.getRepo().db, auth.tenant_id, payload.person_id);

    const row = {
      name: payload.name,
      details: payload.details,
      due_at: payload.due_at ?? null,
      status: payload.status ?? 'todo',
      priority: payload.priority ?? null,
      completed_at: payload.completed_at ?? null,
      position: payload.position ?? 0,
      assigned_to: payload.assigned_to ?? null,
      team_id: payload.team_id ?? null,
      // '' is the unselected-<select> sentinel the schema admits — store a real NULL.
      person_id: payload.person_id || null,
      tenant_id: auth.tenant_id,
      createdby_id: auth.user_id,
      updatedby_id: auth.user_id,
    } as OperationDataType<'tasks', 'insert'>;
    const task = await this.add(row);
    if (task && payload.assigned_to) {
      await this.notifyAssigned(auth, String(payload.assigned_to), [
        { id: String(task.id), name: payload.name, details: payload.details },
      ]);
    }
    return task;
  }

  public async getAllTasks(auth: IAuthKeyPayload, options?: getAllOptionsType) {
    return this.getRepo().getAllExcludingArchivedWithCount(auth.tenant_id, options as QueryParams<'tasks'>);
  }

  public async getArchivedTasks(auth: IAuthKeyPayload, options?: getAllOptionsType) {
    return this.getRepo().getAllArchivedWithCount(auth.tenant_id, options as QueryParams<'tasks'>);
  }

  /** One task, with the name of the person it is about. */
  public async getTask(input: { tenant_id: string; id: string }) {
    const task = await this.getOneById(input);
    if (!task) return task;
    const person_id = task.person_id;
    const person_name = person_id
      ? await this.getRepo().findPersonName({ tenant_id: input.tenant_id, person_id: String(person_id) })
      : null;
    return { ...task, person_name };
  }

  /** Working-hours SLA config for this tenant, with the same fallbacks used tenant-wide. */
  private async loadSlaConfig(tenant_id: string): Promise<SlaPolicy> {
    const settingsRows = await new SettingsRepo().getAllForTenant(tenant_id);
    return slaPolicyFrom(settingsMapFrom(settingsRows));
  }

  /** Live count of open tasks past the working-hours SLA target — the sidebar badge (spec §4). */
  public async countSlaBreaches(auth: IAuthKeyPayload): Promise<number> {
    const { taskSlaHours, workingDays, workingHoursStart, workingHoursEnd, timeZone } = await this.loadSlaConfig(
      auth.tenant_id,
    );
    const taskSlaMs = taskSlaHours * 60 * 60 * 1000;
    const now = new Date();

    const openTasks = await this.getRepo().getOpenForSla(auth.tenant_id, new Date(now.getTime() - taskSlaMs));
    return openTasks.reduce((count, task) => {
      const workingMs = calculateWorkingTimeMs(
        new Date(task.created_at),
        now,
        workingDays,
        workingHoursStart,
        workingHoursEnd,
        timeZone,
      );
      return workingMs > taskSlaMs ? count + 1 : count;
    }, 0);
  }

  /**
   * The numbers of the count sentence in one call (spec §4): "N open tasks · N overdue · N past the
   * 24h target · N assigned to you" (list) plus "N waiting for an owner" (board adds this one).
   * `overdue` looks at the due date the user set, `slaBreaches` at the workspace's target for closing a
   * task. `today` is the user's own calendar date; without it, the date in UTC.
   */
  public async getSummaryCounts(
    auth: IAuthKeyPayload,
    today: string = new Date().toISOString().slice(0, 10),
  ): Promise<{
    assignedToMe: number;
    openTotal: number;
    overdue: number;
    slaBreaches: number;
    unassigned: number;
  }> {
    const repo = this.getRepo();
    const [openTotal, unassigned, assignedToMe, overdue, slaBreaches] = await Promise.all([
      repo.countOpen(auth.tenant_id),
      repo.countOpenUnassigned(auth.tenant_id),
      repo.countOpenAssignedTo(auth.tenant_id, auth.user_id),
      // A due date is stored as a time on that calendar date in UTC.
      repo.countOpenDueBefore(auth.tenant_id, new Date(`${today}T00:00:00.000Z`)),
      this.countSlaBreaches(auth),
    ]);
    return { openTotal, unassigned, assignedToMe, overdue, slaBreaches };
  }

  public async updateTask(id: string, row: UpdateTaskType, auth: IAuthKeyPayload) {
    await assertAssigneeInTenant(this.getRepo().db, auth.tenant_id, row.assigned_to);
    await assertPersonInTenant(this.getRepo().db, auth.tenant_id, row.person_id);

    const existingTask = (await this.getOneById({ tenant_id: auth.tenant_id, id })) as
      Selectable<Models['tasks']> | undefined;
    const rowWithUpdatedBy = { ...row, updatedby_id: auth.user_id } as OperationDataType<'tasks', 'update'>;
    const updated = await this.update({ tenant_id: auth.tenant_id, id, row: rowWithUpdatedBy });

    if (updated && row.assigned_to && row.assigned_to !== existingTask?.assigned_to) {
      await this.notifyAssigned(auth, String(row.assigned_to), [
        { id, name: String(updated.name), details: updated.details },
      ]);
    }
    return updated;
  }

  /** The log shows the team and the person by name, not by id. */
  protected override async nameChangedRecords(
    changes: Record<string, unknown>,
    tenant_id: string,
    trx?: Transaction<Models>,
  ): Promise<Record<string, unknown>> {
    const named = { ...changes };
    try {
      for (const [field, table] of [
        ['team_id', 'teams'],
        ['person_id', 'persons'],
      ] as const) {
        const change = changes[field] as { from: string | null; to: string | null } | undefined;
        if (!change) continue;
        const ids = [change.from, change.to].filter((id) => id !== null);
        const names = await this.getRepo().findNames({ tenant_id, table, ids }, trx);
        const nameOf = (id: string | null) => (id === null ? null : (names.get(id) ?? `#${id}`));
        named[field] = { ...change, from_name: nameOf(change.from), to_name: nameOf(change.to) };
      }
    } catch (err) {
      // A failed statement cancels the caller's whole transaction, so it must hear about it.
      if (trx) throw err;
      logger.error({ err }, 'Failed to look up names for the activity log');
    }
    return named;
  }

  /**
   * Makes one change to several tasks, all or none. Tasks that somebody else archived or deleted since
   * the sender's page loaded are left alone, so `updated` can be lower than the number of ids sent.
   */
  public async updateTasks(input: BulkUpdateTasksType, auth: IAuthKeyPayload): Promise<{ updated: number }> {
    const { assigned_to, due_at, status } = input.data;
    const repo = this.getRepo();
    await assertAssigneeInTenant(repo.db, auth.tenant_id, assigned_to);
    const assignee = assigned_to ? await repo.findUserName({ tenant_id: auth.tenant_id, id: assigned_to }) : null;

    const { found, changed } = await repo.transaction().execute(async (trx) => {
      const tasks = await repo.findForBulkUpdate({ tenant_id: auth.tenant_id, ids: [...new Set(input.ids)] }, trx);
      const changesOf = (task: TaskBulkRow): Record<string, { from: unknown; to: unknown }> => ({
        ...(status !== undefined && task.status !== status && { status: { from: task.status, to: status } }),
        ...(assigned_to !== undefined &&
          (task.assigned_to ?? null) !== assigned_to && {
            assigned_to: { from: task.assigned_to, to: assigned_to },
          }),
        ...(due_at !== undefined &&
          (task.due_at?.getTime() ?? null) !== (due_at?.getTime() ?? null) && {
            due_at: { from: task.due_at, to: due_at },
          }),
      });
      const toChange = tasks
        .map((task) => ({ task, changes: changesOf(task) }))
        .filter(({ changes }) => Object.keys(changes).length > 0);
      if (toChange.length === 0) return { found: tasks.length, changed: [] };

      const row = {
        ...(status !== undefined && { status }),
        ...(assigned_to !== undefined && { assigned_to }),
        ...(due_at !== undefined && { due_at }),
        updatedby_id: auth.user_id,
      } as OperationDataType<'tasks', 'update'>;
      const ids = toChange.map(({ task }) => String(task.id));
      await repo.updateTasks({ tenant_id: auth.tenant_id, ids, row }, trx);

      // One history entry for each task, worded as a change on the task's own page is (BaseController.update).
      await this.userActivity.addManyChunked(
        {
          rows: toChange.map(
            ({ task, changes }) =>
              ({
                tenant_id: auth.tenant_id,
                user_id: auth.user_id,
                activity: !changes['assigned_to'] ? 'update' : assigned_to ? 'assign' : 'unassign',
                entity: 'tasks',
                entity_id: String(task.id),
                quantity: 1,
                metadata: {
                  id: String(task.id),
                  changes,
                  entity_label: task.name,
                  task_name: task.name,
                  ...(changes['due_at'] && { action: 'change_due_date', due_at }),
                  ...(changes['assigned_to'] && assignee && { assigned_to_name: assignee }),
                },
                createdby_id: auth.user_id,
                updatedby_id: auth.user_id,
              }) as OperationDataType<'user_activity', 'insert'>,
          ),
        },
        trx,
      );
      return { found: tasks.length, changed: toChange };
    });

    const newlyAssigned = changed.filter(({ changes }) => changes['assigned_to']).map(({ task }) => task);
    if (assigned_to && newlyAssigned.length > 0) await this.notifyAssigned(auth, assigned_to, newlyAssigned);
    return { updated: found };
  }

  /**
   * Tells a user that tasks were assigned to them: one in-app notice and one email, however many tasks
   * it was. A failure is only logged, because the tasks are already saved.
   */
  private async notifyAssigned(auth: IAuthKeyPayload, assignedTo: string, tasks: AssignedTask[]): Promise<void> {
    const [task] = tasks;
    // Assigning a task to yourself stays silent: you already know.
    if (!task || assignedTo === String(auth.user_id)) return;
    try {
      const assignee = await findUserToNotify(this.getRepo().db, auth.tenant_id, assignedTo);
      if (!assignee) return;
      const one = tasks.length === 1;
      const link = one ? `/tasks/${task.id}` : '/tasks';
      if (notificationEnabled(assignee.profile_preferences, 'task_assigned_in_app')) {
        await new NotificationsRepo().pushNotification({
          tenant_id: auth.tenant_id,
          user_id: assignedTo,
          title: one ? 'Task Assigned' : 'Tasks Assigned',
          message: one
            ? `You have been assigned the task: "${task.name}"`
            : `You have been assigned ${tasks.length} tasks`,
          type: 'task',
          link,
        });
      }
      if (assignee.email && notificationEnabled(assignee.profile_preferences, 'task_assigned')) {
        const who = { firstName: assignee.first_name, assignedBy: auth.name };
        const email = one
          ? taskAssignedEmail({ ...who, task, description: await taskEmailDetails(auth.tenant_id, task.details) })
          : tasksAssignedEmail({ ...who, tasks });
        await this.mailService.sendMail({
          to: assignee.email,
          // Attributes the message to the workspace: the send gate checks it and a bounce
          // can be traced back to it. Without it the gate let a suspended workspace send.
          tenant_id: auth.tenant_id,
          notificationSettingsLink: true,
          ...email,
        });
      }
    } catch (nErr) {
      logger.error({ err: nErr }, 'Failed to process task assignment alert/notification');
    }
  }

  /**
   * Board drag-and-drop persistence (spec §4). Re-seats one or two board columns
   * in a single transaction: every listed id gets `position = index`, and the card
   * that was dragged to another column (`moved_id`) gets that column's `status`. A
   * listed card that is no longer in its column was moved, finished or archived by
   * somebody else since the sender's page loaded: it is left as it is. Ids are verified
   * to belong to the tenant first (a foreign or unknown id rejects the whole drop).
   *
   * `completed_at` note: the single-task update path (`updateTask` → BaseController)
   * has NO automatic completed_at behavior — it only writes completed_at when the
   * client explicitly sends it, and there is no DB trigger on tasks.status. So a
   * status change here (including to/from `done`) intentionally writes no
   * completed_at, matching the chevron/setStatus path exactly. The one real status
   * side effect the single-write path has is the activity-log entry, which we
   * replicate below when the dragged card's status actually changed.
   */
  public async reorderTasks(auth: IAuthKeyPayload, input: ReorderTasksType) {
    const allIds = input.columns.flatMap((c) => c.ids);
    const repo = this.getRepo();
    return repo.transaction().execute(async (trx) => {
      const existing = await repo.findForReorder({ tenant_id: auth.tenant_id, ids: allIds }, trx);
      const byId = new Map(existing.map((r) => [String(r.id), r]));
      for (const id of allIds) {
        if (!byId.has(String(id)))
          throw new NotFoundError('We couldn’t find one or more of these tasks. They may have been deleted.');
      }

      let updated = 0;
      for (const col of input.columns) {
        for (const [index, id] of col.ids.entries()) {
          const before = byId.get(String(id));
          const statusDiffers = before?.status !== col.status;
          const moved = id === input.moved_id;
          if (statusDiffers && !moved) continue;

          await repo.setBoardPosition(
            { tenant_id: auth.tenant_id, id, position: index, status: col.status, moved, user_id: auth.user_id },
            trx,
          );
          updated += 1;

          if (before && statusDiffers) {
            await this.userActivity.log(
              {
                tenant_id: auth.tenant_id,
                user_id: auth.user_id,
                activity: 'update',
                entity: 'tasks',
                entity_id: String(id),
                quantity: 1,
                metadata: {
                  task_name: before.name,
                  changes: { status: { from: before.status ?? null, to: col.status } },
                },
              },
              trx,
            );
          }
        }
      }

      return { ok: true as const, updated };
    });
  }

  public override async exportCsv(
    input: ExportCsvInputType & { tenant_id: string },
    auth?: IAuthKeyPayload,
  ): Promise<ExportCsvResponseType> {
    if (auth) {
      const includeArchived = Boolean(input?.options && input.options?.includeArchived);
      const result = includeArchived
        ? await this.getArchivedTasks(auth, input?.options)
        : await this.getAllTasks(auth, input?.options);
      const rows = (result?.rows ?? []).map((row) => ({ ...(row as Record<string, unknown>) }));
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
        entity: includeArchived ? 'tasks_archived' : 'tasks',
        quantity: response.rowCount,
        metadata: {
          requested_columns: Array.isArray(input.columns) ? input.columns.slice(0, 12) : [],
          returned_columns: response.columns.slice(0, 12),
          file_name: response.fileName,
          include_archived: includeArchived,
        },
      });
      return response;
    }
    return super.exportCsv(input, auth);
  }

  private readonly importsRepo = new ImportsRepo();
  private readonly storageService = new StorageService();

  /**
   * Upload-based intake is the ONLY request shape since 2026-08-05 — the legacy rows-in-body
   * variant was removed once the wizard stopped sending it.
   */
  public async importRows(
    input: {
      /** Upload-based intake: the CSV is already in blob storage (imports.getUploadUrl). */
      upload_handle: string;
      /** Stringified 0-based CSV column index → import field key (TasksImportMappingObj). */
      mapping: Record<string, string>;
      file_name?: string | null;
    },
    auth: IAuthKeyPayload,
  ) {
    const now = new Date();
    const pad = (n: number) => n.toString().padStart(2, '0');
    const autoTag = `Imported-Tasks-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;

    const created = await createUploadImport({
      auth,
      importsRepo: this.importsRepo,
      storageService: this.storageService,
      source: 'tasks',
      input,
      fallbackFileName: `${autoTag}.csv`,
      tagName: null,
    });
    return {
      inserted: 0,
      errors: 0,
      skipped: 0,
      file_name: created.file_name,
      import_id: created.import_id,
      tenant_id: auth.tenant_id,
      status: 'pending',
    };
  }

  public async processImportRows(
    import_id: string,
    tenant_id: string,
    user_id: string,
    skipped: number,
    // Any row source works (arrays included); the import job passes a lazy
    // iterator so the full file is never materialized at once.
    rows: Iterable<Record<string, string>> | AsyncIterable<Record<string, string>>,
  ) {
    const results = { inserted: 0, errors: 0, skipped: 0 };
    const errorMessages: string[] = [];
    // Rows kept downloadable with the reason each was lost or partly dropped, same as the people
    // and households importers. Until now this importer wrote none, so a rolled-back batch left
    // an error count with nothing behind it and an import that still read as a clean success.
    const SKIP_REASONS_CAP = 500;
    const ERROR_MESSAGE_MAX = 1000;

    // Crash/continuation resume: each per-chunk counter write below also records, atomically
    // with the chunk's inserts, how many source rows have been durably consumed
    // (`processed_row_offset`). This importer's plain inserts are NOT idempotent, so a re-run
    // after a worker crash must skip exactly the committed rows: a re-entering run finds a
    // non-zero offset, its caller has already stream-skipped that many rows, and the totals
    // continue from what the database holds.
    const importState = await this.getRepo().findImportProgress({ tenant_id, import_id });
    const resumeOffset = Number(importState?.processed_row_offset ?? 0);
    const resuming = resumeOffset > 0;
    // On resume the pre-processing skips (wizard/count-pass) are already inside the stored
    // skipped_count, so the base contribution must not be added a second time.
    const skippedBase = resuming ? 0 : skipped;
    if (resuming) {
      results.inserted = Number(importState?.inserted_count ?? 0);
      results.errors = Number(importState?.error_count ?? 0);
      results.skipped = Number(importState?.skipped_count ?? 0);
      // Seeded from the text earlier segments stored, exactly as skip_reasons is seeded below.
      // The final write replaces the whole error_message column, so without this a later segment
      // that happened to be clean stored NULL and erased what an earlier segment recorded, even
      // though error_count still counted those rows.
      errorMessages.push(...storedErrorMessages(importState?.error_message));
    }
    // Seeded from what is already on file — the CSV job records the counting pass's validation
    // skips there before processing starts, and a resumed run must keep every reason an earlier
    // run persisted (the writes below replace the whole array).
    const storedReasons: unknown = importState?.skip_reasons;
    const skipReasons: Array<{ row: number; reason: string }> = Array.isArray(storedReasons)
      ? storedReasons.filter(
          (value): value is { row: number; reason: string } =>
            typeof value === 'object' &&
            value !== null &&
            'row' in value &&
            'reason' in value &&
            typeof value.row === 'number' &&
            typeof value.reason === 'string',
        )
      : [];
    // Rows consumed from the source so far — starts at the resume offset.
    let rowsSeen = resumeOffset;

    // Parse status and priority to validate choices
    const normalize = (v?: string) =>
      (v || '')
        .toLowerCase()
        .trim()
        .replace(/[_\s-]+/g, '');
    const validStatuses = TASK_STATUSES;
    const validPriorities = ['low', 'medium', 'high', 'urgent'] as const;

    // Map names to users for assigned_to
    const users = await this.getRepo().findUsersForImportAssignment(tenant_id);

    // Ids and email addresses name one user each and win over any name.
    const userIdByIdOrEmail = new Map<string, string>();
    // Names can be shared: null marks one that more than one user has, which assigns to nobody.
    const userIdByName = new Map<string, string | null>();
    for (const u of users) {
      const idStr = String(u.id);
      userIdByIdOrEmail.set(idStr, idStr);
      if (u.email) userIdByIdOrEmail.set(u.email.toLowerCase().trim(), idStr);
      const firstName = u.first_name?.toLowerCase().trim();
      if (!firstName) continue;
      const lastName = u.last_name?.toLowerCase().trim();
      for (const name of lastName ? [firstName, `${firstName} ${lastName}`] : [firstName]) {
        const holder = userIdByName.get(name);
        userIdByName.set(name, holder === undefined || holder === idStr ? idStr : null);
      }
    }

    for await (const chunk of chunkRows(rows, IMPORT_CHUNK_SIZE)) {
      const chunkStartRow = rowsSeen;
      rowsSeen += chunk.length;
      // 1. Normalize and filter valid rows upfront
      const taskRows: OperationDataType<'tasks', 'insert'>[] = [];
      // Index-aligned with taskRows: the file position each pending insert came from.
      const taskRowNumbers: number[] = [];
      for (const [chunkIdx, raw] of chunk.entries()) {
        const rowNumber = fileRowOf(raw, chunkStartRow + chunkIdx + 1);
        if (!raw['name'] || !raw['name'].trim()) {
          results.skipped += 1;
          continue;
        }

        let status: TaskStatus = 'todo';
        if (raw['status']) {
          const normStatus = normalize(raw['status']);
          const matchedStatus = validStatuses.find((s) => normalize(s) === normStatus);
          const known = matchedStatus ?? IMPORTED_STATUS_WORDS[normStatus];
          if (known) status = known;
          else if (normStatus && skipReasons.length < SKIP_REASONS_CAP) {
            // The task is still imported, so say what was left out (same as the assignee and the due date).
            skipReasons.push({
              row: rowNumber,
              reason: `Row ${rowNumber}: "${raw['status'].trim()}" is not a task status; the task was imported as ${TASK_STATUS_LABELS.todo}`,
            });
          }
        }

        let priority: (typeof validPriorities)[number] | null = null;
        if (raw['priority']) {
          const normPriority = normalize(raw['priority']);
          const matchedPriority = validPriorities.find((p) => normalize(p) === normPriority);
          if (matchedPriority) priority = matchedPriority;
          else if (normPriority && skipReasons.length < SKIP_REASONS_CAP) {
            skipReasons.push({
              row: rowNumber,
              reason: `Row ${rowNumber}: "${raw['priority'].trim()}" is not a task priority; the task was imported without a priority`,
            });
          }
        }

        let assigned_to: string | null = null;
        const assigneeCell = raw['assigned_to']?.trim();
        if (assigneeCell) {
          const key = assigneeCell.toLowerCase();
          const byName = userIdByName.get(key);
          assigned_to = userIdByIdOrEmail.get(key) ?? byName ?? null;
          if (assigned_to === null && skipReasons.length < SKIP_REASONS_CAP) {
            // The task is still imported, so say why nobody has it (same as the due date below).
            const why =
              byName === null
                ? `the assignee "${assigneeCell}" matches more than one person`
                : `no active user matches the assignee "${assigneeCell}"`;
            skipReasons.push({
              row: rowNumber,
              reason: `Row ${rowNumber}: ${why}; the task was imported without an assignee`,
            });
          }
        }

        let due_at: Date | null = null;
        if (raw['due_at'] && raw['due_at'].trim()) {
          due_at = parseImportedDueDate(raw['due_at']);
          if (due_at === null && skipReasons.length < SKIP_REASONS_CAP) {
            // The task is still imported — it just has no due date. Recording why keeps the
            // dropped value on the History page's skipped-rows download instead of losing it.
            skipReasons.push({
              row: rowNumber,
              reason: `Row ${rowNumber}: the due date "${raw['due_at'].trim()}" could not be read (expected ${IMPORT_DUE_DATE_FORMATS}); the task was imported without a due date`,
            });
          }
        }

        taskRowNumbers.push(rowNumber);
        taskRows.push({
          tenant_id,
          createdby_id: user_id,
          updatedby_id: user_id,
          name: raw['name'].trim(),
          details: raw['details'] ?? null,
          status,
          priority,
          assigned_to,
          due_at,
          file_id: import_id,
        });
      }

      // Whether this chunk's transaction committed — committed chunks persist their counters
      // and resume offset inside the transaction; everything else is recorded after the fact.
      let chunkCommitted = false;
      // Set when the compare-and-set below finds the stored offset is no longer where this run
      // left it, which means a second delivery of the same import is running. That is not a row
      // error to count and carry on from — it aborts the run (see the rethrow in the catch).
      let offsetConflict = false;
      if (taskRows.length > 0) {
        try {
          const importChunk = () =>
            this.getRepo()
              .transaction()
              .execute(async (trx) => {
                // Claim this chunk's slice of the file before doing any work in the transaction.
                // The cursor moves by compare-and-set: the update only lands while the stored
                // offset is still exactly where this run read it. Two concurrent deliveries of one
                // import (a continuation queued before the first job's completion write landed,
                // then that job requeued) both start from the same offset; whichever reaches this
                // statement second matches no row, throws, and the whole transaction — inserts
                // included — rolls back instead of writing the same tasks twice. Doing it first
                // also takes the cursor row's lock before any insert work is wasted.
                const advanced = await this.getRepo().advanceImportCursor(
                  { tenant_id, import_id, from_offset: chunkStartRow, to_offset: rowsSeen },
                  trx,
                );
                if (Number(advanced?.numUpdatedRows ?? 0) === 0) {
                  offsetConflict = true;
                  throw new ConflictError(
                    `Import ${import_id} advanced past row ${chunkStartRow} in another run; this chunk was rolled back rather than imported twice`,
                  );
                }

                // Chunk inserts to a safe limit (e.g., 2000 rows * 10 cols = 20,000 params)
                const CHUNK_SIZE = 2000;
                for (let i = 0; i < taskRows.length; i += CHUNK_SIZE) {
                  const chunk = taskRows.slice(i, i + CHUNK_SIZE);
                  await this.getRepo().insertImportedTasks(chunk, trx);
                }
                // The chunk's counters, in the SAME transaction as its rows and as the cursor move
                // at the top of this transaction, so a crash can never separate committed rows
                // from the recorded offset.
                await this.importsRepo.update(
                  {
                    tenant_id: tenant_id,
                    id: import_id,
                    row: {
                      inserted_count: results.inserted + taskRows.length,
                      error_count: results.errors,
                      skipped_count: skippedBase + results.skipped,
                      // Carried in the same transaction as the rows, so the unreadable due dates
                      // this chunk recorded survive a crash exactly as its inserts do.
                      skip_reasons: JSON.stringify(skipReasons),
                      updatedby_id: user_id,
                      updated_at: new Date(),
                    } as unknown as OperationDataType<'data_imports', 'update'>,
                  },
                  trx,
                );
              });
          await runAgainAfterCollision(importChunk, { also: [LOCK_TIMEOUT] });
          results.inserted += taskRows.length;
          chunkCommitted = true;
        } catch (err: unknown) {
          // A duplicate concurrent run is not a data error: counting these rows as failures and
          // carrying on would let the losing run overwrite the winner's counters. Stop the run.
          if (offsetConflict) throw err;
          results.errors += taskRows.length;
          const message = importRowsFailureText(err);
          errorMessages.push(message);
          logger.error({ err, message, importId: import_id }, 'Task import chunk failed');
          // Name the rows that were lost, so History can list them instead of showing an
          // error count with nothing behind it.
          for (const rowNumber of taskRowNumbers) {
            if (skipReasons.length >= SKIP_REASONS_CAP) break;
            skipReasons.push({
              row: rowNumber,
              reason: `Row ${rowNumber} was not imported: its batch failed and was rolled back (${message})`,
            });
          }
        }
      }

      // Rolled-back and all-skipped chunks are recorded here, after the fact: a crash before
      // this write just re-runs the chunk on resume — nothing was committed. Same compare-and-set
      // as the committed path, so a second concurrent delivery cannot silently step the cursor
      // forward here either.
      if (!chunkCommitted) {
        const advanced = await this.getRepo().recordUncommittedImportChunk({
          tenant_id,
          import_id,
          from_offset: chunkStartRow,
          to_offset: rowsSeen,
          inserted_count: results.inserted,
          error_count: results.errors,
          skipped_count: skippedBase + results.skipped,
          skip_reasons: JSON.stringify(skipReasons),
          user_id,
        });
        if (Number(advanced?.numUpdatedRows ?? 0) === 0) {
          throw new ConflictError(
            `Import ${import_id} advanced past row ${chunkStartRow} in another run; this run stopped rather than double-counting it`,
          );
        }
      }
    }

    // What was lost and why. The job handler discards the returned errorMessages and marks the
    // import completed regardless, so an import that dropped a batch used to read as a clean
    // success on the History page with no reasons to download.
    try {
      await this.importsRepo.update({
        tenant_id: tenant_id,
        id: import_id,
        row: {
          skip_reasons: JSON.stringify(skipReasons),
          error_message:
            errorMessages.length > 0 ? [...new Set(errorMessages)].join('; ').substring(0, ERROR_MESSAGE_MAX) : null,
          updatedby_id: user_id,
          updated_at: new Date(),
        } as unknown as OperationDataType<'data_imports', 'update'>,
      });
    } catch (err) {
      logger.error({ err }, 'Failed to persist final task import stats');
    }

    return {
      inserted: results.inserted,
      errors: results.errors,
      skipped: skippedBase + results.skipped,
      errorMessages,
    };
  }
}
