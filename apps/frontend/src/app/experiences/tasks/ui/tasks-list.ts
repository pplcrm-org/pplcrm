import { UserAvatarComponent } from '@uxcommon/components/user-avatar/user-avatar';
import { Component, OnInit, computed, effect, inject, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { TabBar, type PcTabOption } from '@uxcommon/components/tabs/tabs';
import { Icon } from '@icons/icon';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { CanWriteDirective, ReadOnlyDirective } from '@uxcommon/write-access';
import { SettingsService } from '@experiences/settings/services/settings-service';
import { getUserErrorMessage, loadFailureReason } from '@frontend/services/api/user-message';
import { keepSetup } from '../../../layout/setup-return-bar';
import { BulkUpdateTasksType, TASK_OPEN_FIRST_SORT, UpdateTaskType } from '../../../../../../../libs/common/src';

import { AuthService } from '../../../auth/auth-service';
import { createCachedPageLoader } from '../../../routing/cached-page-loader';
import { UserService } from '../../../services/user.service';
import { taskCountSentence, taskTargetHours } from '../services/task-count-sentence';
import { TasksService, type TaskSummaryCounts } from '../services/tasks-service';
import {
  type DueDateValue,
  dateKeyToUtcDate,
  dueDateKey,
  dueLabel,
  formatDueDate,
  isTaskClosed,
  isTaskOverdue,
  localDateKey,
} from '../services/task-due-date';
import { taskDetailsLine } from '../services/task-details-line';
import { injectTabInAddress } from '../../../shared/tab-in-address';
import { injectTaskFilters } from '../services/task-filters';
import type { SlaPill } from '../../emails/services/email-sla';
import { computeTaskSla } from '../services/task-sla';
import { TaskBulkBar, type TaskBulkChange } from './task-bulk-bar';
import { TaskPriorityBadge } from './task-priority-badge';
import { TaskFilterBar } from './task-filter-bar';
import { DateFormatService } from '../../../shared/services/date-format.service';

type ListTab = 'all' | 'mine' | 'unassigned' | 'done';
type DueBucket = 'overdue' | 'today' | 'upcoming' | 'none' | 'done';

interface ListTask {
  id: string;
  name: string;
  status: string;
  priority: string | null;
  assigned_to: string | null;
  due_at: string | Date | null;
  created_at: string | null;
  /** The person the task is about. */
  person_id: string | null;
  person_name: string | null;
  /** First line of the description as plain text. */
  detailsLine: string | null;
}

const DUE_BUCKET_META: Record<DueBucket, { label: string; tone: 'error' | 'warning' | 'info' | 'neutral' }> = {
  overdue: { label: 'Overdue', tone: 'error' },
  today: { label: 'Due today', tone: 'warning' },
  upcoming: { label: 'Coming up', tone: 'info' },
  none: { label: 'No due date', tone: 'neutral' },
  done: { label: 'Done', tone: 'neutral' },
};
const DUE_BUCKET_ORDER: DueBucket[] = ['overdue', 'today', 'upcoming', 'none', 'done'];
const ROW_FLASH_MS = 1200;

const PRIORITY_ORDER = ['urgent', 'high', 'medium', 'low'];

/** Position of the priority, most pressing first; a task without one comes last. */
function priorityRank(priority: string | null): number {
  const index = PRIORITY_ORDER.indexOf(String(priority ?? '').toLowerCase());
  return index < 0 ? PRIORITY_ORDER.length : index;
}

/** The earliest due date first and tasks without one last, then by priority, then oldest first. */
function byDueDate(a: ListTask, b: ListTask): number {
  const [dueA, dueB] = [dueDateKey(a.due_at), dueDateKey(b.due_at)];
  if (dueA !== dueB) {
    if (!dueA) return 1;
    if (!dueB) return -1;
    return dueA < dueB ? -1 : 1;
  }
  return priorityRank(a.priority) - priorityRank(b.priority) || a.id.localeCompare(b.id, undefined, { numeric: true });
}

/** This page shows a failed load itself, so the shared request code must not show it as well. */
const QUIET = { skipErrorHandler: true };

@Component({
  selector: 'pc-tasks-list',
  imports: [
    ReadOnlyDirective,
    CanWriteDirective,
    TaskPriorityBadge,
    UserAvatarComponent,
    Icon,
    TabBar,
    RouterLink,
    TaskFilterBar,
    TaskBulkBar,
    LoadFailed,
  ],
  templateUrl: './tasks-list.html',
})
export class TasksList implements OnInit {
  private readonly dates = inject(DateFormatService);
  private readonly router = inject(Router);
  private readonly svc = inject(TasksService);
  private readonly auth = inject(AuthService);
  private readonly userService = inject(UserService);
  private readonly settingsSvc = inject(SettingsService);
  private readonly alerts = inject(AlertService);
  protected readonly _loading = createLoadingGate();

  protected readonly filters = injectTaskFilters();
  /** The filters of the newest load, so that a change of filters is loaded once. */
  private loadedFilters = this.filters.values();

  protected readonly loading = this._loading.visible;
  protected readonly loaded = this._loading.loaded;
  protected readonly retrying = this._loading.active;
  /** The tasks could not be read and there are none on screen to keep. */
  protected readonly loadFailed = computed(() => this._loading.failed() && this.tasks().length === 0);

  /** Placeholder rows for the first-load skeleton (mirrors pc-table's default of 5). */
  protected readonly skeletonRows = Array.from({ length: 5 }, (_, i) => i);
  private readonly tabInAddress = injectTabInAddress<ListTab>(['all', 'mine', 'unassigned', 'done'], {
    keepOnPlainAddress: true,
  });
  protected readonly tab = this.tabInAddress.tab;
  protected readonly tasks = signal<ListTask[]>([]);
  /** The server's total task count — when it exceeds the loaded rows, the template says so. */
  protected readonly serverTotal = signal(0);
  protected readonly usersById = signal<Map<string, string>>(new Map());
  /** Ticked rows. A row that is not on screen keeps its tick, but `selectedShown` leaves it out. */
  private readonly selectedIds = signal<ReadonlySet<string>>(new Set());
  protected readonly bulkSaving = signal(false);
  protected readonly flashedIds = signal<ReadonlySet<string>>(new Set());
  protected readonly counts = signal<TaskSummaryCounts | null>(null);

  private readonly loader = createCachedPageLoader({
    gate: this._loading,
    noun: 'tasks',
    changed: () => this.svc.refreshCount(),
    fetch: () =>
      Promise.all([
        this.svc.getAll(
          {
            ...this.filters.toOptions(),
            limit: 1000,
            columns: [
              'id',
              'name',
              'status',
              'priority',
              'assigned_to',
              'due_at',
              'created_at',
              'details',
              'person_id',
              'person_name',
            ],
            // Which tasks fit in the limit: the open ones that are due first.
            sortModel: [
              { colId: TASK_OPEN_FIRST_SORT, sort: 'asc' },
              { colId: 'due_at', sort: 'asc' },
              { colId: 'created_at', sort: 'desc' },
            ],
          },
          QUIET,
        ),
        this.userService.getUsers(QUIET),
        this.svc.getSummaryCounts(),
      ]),
    apply: ([res, users, counts]) => {
      this.usersById.set(new Map(users.map((u) => [String(u.id), `${u.first_name} ${u.last_name || ''}`.trim()])));
      this.counts.set(counts);

      const rows = (res.rows || []) as unknown as Record<string, unknown>[];
      this.tasks.set(rows.map((r) => this.toListTask(r)).sort(byDueDate));
      this.serverTotal.set(Number(res.count ?? rows.length));
      this.flashNewTask();
    },
    onError: (err) => {
      this._loading.fail(loadFailureReason(err));
      // With nothing on screen the page itself says so, with Try again.
      if (this.tasks().length) {
        this.alerts.showError(getUserErrorMessage(err, 'We couldn’t load the tasks. Refresh the page to try again.'));
      }
    },
  });

  /** The new task already highlighted, so a later refresh does not highlight it again. */
  private flashedNewId: string | null = null;

  private readonly myId = computed(() => this.auth.getUser()?.id ?? null);

  /** "12 open tasks · 3 overdue · 2 past the 24h target · 4 assigned to you" (spec §4). */
  protected readonly countSentence = computed(() => {
    const c = this.counts();
    return c ? taskCountSentence(c, taskTargetHours(this.settingsSvc)) : '';
  });

  /** "3 tasks match your filters", because the counts above are for the whole workspace. */
  protected readonly matchSentence = computed(() => {
    if (!this.filters.active() || !this.loaded()) return '';
    const total = this.serverTotal();
    return `${total} ${total === 1 ? 'task matches' : 'tasks match'} your filters`;
  });

  protected readonly tabCounts = computed(() => {
    const all = this.tasks();
    const me = this.myId();
    return {
      all: all.length,
      mine: all.filter((t) => t.assigned_to === me).length,
      unassigned: all.filter((t) => t.assigned_to == null && t.status !== 'done').length,
      done: all.filter((t) => t.status === 'done').length,
    };
  });

  /** The standard pill tab bar with counts (§1 "numbers before clicks"). */
  protected readonly tabs = computed((): PcTabOption[] => {
    // Tasks that have not been read are not zero tasks: no count until then.
    const c = this.loaded() ? this.tabCounts() : undefined;
    return [
      { id: 'all', label: 'All', badge: c?.all },
      { id: 'mine', label: 'Mine', badge: c?.mine },
      { id: 'unassigned', label: 'Unassigned', badge: c?.unassigned },
      { id: 'done', label: 'Done', badge: c?.done },
    ];
  });

  protected readonly filtered = computed(() => {
    const all = this.tasks();
    const me = this.myId();
    const tab = this.tab();
    switch (tab) {
      case 'all':
        return all;
      case 'mine':
        return all.filter((t) => t.assigned_to === me);
      case 'unassigned':
        return all.filter((t) => t.assigned_to == null && t.status !== 'done');
      case 'done':
        return all.filter((t) => t.status === 'done');
      default: {
        const _exhaustive: never = tab;
        return _exhaustive;
      }
    }
  });

  protected readonly groups = computed(() => {
    const buckets = new Map<DueBucket, ListTask[]>(DUE_BUCKET_ORDER.map((b) => [b, []]));
    for (const t of this.filtered()) {
      buckets.get(this.bucketFor(t))?.push(t);
    }
    return DUE_BUCKET_ORDER.map((key) => ({ key, meta: DUE_BUCKET_META[key], rows: buckets.get(key) ?? [] })).filter(
      (g) => g.rows.length > 0,
    );
  });

  /** The ticked tasks that are on screen. Only these are counted and changed. */
  protected readonly selectedShown = computed(() => {
    const selected = this.selectedIds();
    return this.filtered().filter((t) => selected.has(t.id));
  });

  constructor() {
    effect(() => {
      const values = this.filters.values();
      if (values === this.loadedFilters) return;
      untracked(() => void this.load());
    });
  }

  public ngOnInit(): void {
    void this.settingsSvc.loadOptional();
    void this.load();
  }

  protected load(): Promise<void> {
    this.loadedFilters = this.filters.values();
    return this.loader.load();
  }

  /** The "new task" page passes the id of the task it created, to highlight it here. */
  private flashNewTask(): void {
    const flashId = (window.history.state as { flashId?: unknown } | undefined)?.flashId;
    if (typeof flashId !== 'string' || !flashId || flashId === this.flashedNewId) return;
    this.flashedNewId = flashId;
    this.flashCard(flashId);
  }

  private toListTask(r: Record<string, unknown>): ListTask {
    const dueAt = r['due_at'];
    return {
      id: String(r['id']),
      name: String(r['name'] || '(no name)'),
      status: String(r['status'] ?? 'todo'),
      priority: (r['priority'] as string | null) ?? null,
      assigned_to: r['assigned_to'] == null ? null : String(r['assigned_to']),
      due_at: typeof dueAt === 'string' || dueAt instanceof Date ? dueAt : null,
      created_at: (r['created_at'] as string | null) ?? null,
      person_id: r['person_id'] == null ? null : String(r['person_id']),
      person_name: (r['person_name'] as string | null) ?? null,
      detailsLine: taskDetailsLine(r['details'] as string | null),
    };
  }

  private bucketFor(t: ListTask): DueBucket {
    if (isTaskClosed(t.status)) return 'done';
    const due = dueDateKey(t.due_at);
    if (!due) return 'none';
    if (isTaskOverdue(t)) return 'overdue';
    return due === localDateKey() ? 'today' : 'upcoming';
  }

  protected setTab(tab: string): void {
    this.tabInAddress.open(tab);
  }

  protected isFlashed(id: string): boolean {
    return this.flashedIds().has(id);
  }

  protected assigneeName(id: string | null): string | null {
    return id ? (this.usersById().get(id) ?? null) : null;
  }

  protected waitingReason(t: ListTask): string | null {
    return t.status === 'waiting' ? t.detailsLine : null;
  }

  /** The response target, only once it is near or passed; the board shows it on every open card. */
  protected slaBadge(t: ListTask): SlaPill | null {
    const pill = computeTaskSla({
      status: t.status,
      createdAt: t.created_at ? new Date(t.created_at) : null,
      tasksHours: taskTargetHours(this.settingsSvc),
      workingDays: this.settingsSvc.getValue<string>('sla.working_days', '1,2,3,4,5'),
      workingHoursStart: this.settingsSvc.getValue<string>('sla.working_hours_start', '09:00'),
      workingHoursEnd: this.settingsSvc.getValue<string>('sla.working_hours_end', '17:00'),
      timeZone: this.settingsSvc.getValue<string>('organization.timezone'),
    });
    return pill?.tone === 'neutral' ? null : pill;
  }

  protected readonly dueLabel = (due: DueDateValue): string => dueLabel(due, this.dates);
  protected readonly isOverdue = isTaskOverdue;

  /** Check-circle toggle: complete (-> done) or reopen (-> todo) a task in place. */
  protected async toggleDone(t: ListTask): Promise<void> {
    const next = t.status === 'done' ? 'todo' : 'done';
    const release = this.loader.hold();
    this.tasks.update((list) => list.map((x) => (x.id === t.id ? { ...x, status: next } : x)));
    try {
      await this.svc.update(t.id, { status: next } as UpdateTaskType);
      this.svc.triggerRefresh();
      this.flashCard(t.id);
    } catch (err) {
      this.tasks.update((list) => list.map((x) => (x.id === t.id ? { ...x, status: t.status } : x)));
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t update the task. Try again.'));
    } finally {
      release();
    }
  }

  protected async takeTask(t: ListTask): Promise<void> {
    const me = this.auth.getUser();
    if (!me?.id) return;
    const release = this.loader.hold();
    try {
      await this.svc.update(t.id, { assigned_to: me.id } as UpdateTaskType);
      this.svc.triggerRefresh();
      this.tasks.update((list) => list.map((x) => (x.id === t.id ? { ...x, assigned_to: me.id } : x)));
      this.flashCard(t.id);
      this.alerts.showSuccess(`You're now assigned to "${t.name}"`);
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t take the task. Try again.'));
    } finally {
      release();
    }
  }

  protected isSelected(id: string): boolean {
    return this.selectedIds().has(id);
  }

  protected toggleSelected(id: string): void {
    this.selectedIds.update((ids) => {
      const next = new Set(ids);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  protected allSelected(rows: readonly ListTask[]): boolean {
    return rows.every((t) => this.isSelected(t.id));
  }

  protected someSelected(rows: readonly ListTask[]): boolean {
    return !this.allSelected(rows) && rows.some((t) => this.isSelected(t.id));
  }

  /** Tick every task of a group, or untick them when all are ticked. */
  protected toggleGroup(rows: readonly ListTask[]): void {
    const tick = !this.allSelected(rows);
    this.selectedIds.update((ids) => {
      const next = new Set(ids);
      for (const { id } of rows) {
        if (tick) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }

  protected clearSelection(): void {
    this.selectedIds.set(new Set());
  }

  protected async applyBulk(change: TaskBulkChange): Promise<void> {
    const ids = this.selectedShown().map((t) => t.id);
    if (!ids.length || this.bulkSaving()) return;
    const release = this.loader.hold();
    this.bulkSaving.set(true);
    try {
      const { updated } = await this.svc.updateMany(ids, this.bulkData(change));
      this.svc.triggerRefresh();
      this.clearSelection();
      const missing = ids.length - updated;
      this.alerts.showSuccess(
        this.bulkMessage(change, `${updated} ${updated === 1 ? 'task' : 'tasks'}`) +
          (missing > 0 ? `. ${missing} had been deleted or archived.` : ''),
      );
      // The tasks move to other groups, and may no longer match the filters.
      await this.load();
      ids.forEach((id) => this.flashCard(id));
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t change the tasks. Try again.'));
    } finally {
      this.bulkSaving.set(false);
      release();
    }
  }

  private bulkData(change: TaskBulkChange): BulkUpdateTasksType['data'] {
    switch (change.kind) {
      case 'assign':
        return { assigned_to: change.userId };
      case 'due':
        return { due_at: change.date ? dateKeyToUtcDate(change.date) : null };
      case 'done':
        return { status: 'done' };
      default: {
        const _exhaustive: never = change;
        return _exhaustive;
      }
    }
  }

  /** "Assigned 3 tasks to Amira Hassan". */
  private bulkMessage(change: TaskBulkChange, tasks: string): string {
    switch (change.kind) {
      case 'assign':
        return change.userId
          ? `Assigned ${tasks} to ${this.assigneeName(change.userId) ?? 'a teammate'}`
          : `Unassigned ${tasks}`;
      case 'due':
        return change.date
          ? `Set the due date of ${tasks} to ${formatDueDate(change.date, this.dates)}`
          : `Removed the due date of ${tasks}`;
      case 'done':
        return `Marked ${tasks} as done`;
      default: {
        const _exhaustive: never = change;
        return _exhaustive;
      }
    }
  }

  private flashCard(id: string): void {
    this.flashedIds.update((s) => new Set([...s, id]));
    setTimeout(() => {
      this.flashedIds.update((s) => {
        const next = new Set(s);
        next.delete(id);
        return next;
      });
    }, ROW_FLASH_MS);
  }

  protected openTask(t: ListTask): void {
    void this.router.navigate(['tasks', t.id]);
  }

  protected openBoard(): void {
    void this.router.navigate(['/tasks/board']);
  }

  protected newTask(): void {
    void this.router.navigate(['/tasks/add']);
  }

  // The CSV import wizard (spec §17) replaced the old in-page import modal —
  // one idiom for the job across every record type.
  protected openImportWizard(): void {
    void this.router.navigate(['/imports/new'], { queryParams: { ...keepSetup(this.router), type: 'tasks' } });
  }
}
