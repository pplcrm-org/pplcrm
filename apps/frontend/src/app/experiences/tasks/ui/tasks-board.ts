import { UserAvatarComponent } from '@uxcommon/components/user-avatar/user-avatar';
import { Component, OnInit, computed, effect, inject, signal, untracked } from '@angular/core';
import { CdkDrag, CdkDragPlaceholder, CdkDropList, type CdkDragDrop } from '@angular/cdk/drag-drop';
import { Router } from '@angular/router';
import {
  TASK_BOARD_STATUSES,
  TASK_OPEN_FIRST_SORT,
  TASK_STATUS_LABELS,
  TaskBoardStatus,
  UpdateTaskType,
} from '../../../../../../../libs/common/src';
import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { SettingsService } from '@experiences/settings/services/settings-service';
import { getUserErrorMessage, loadFailureReason } from '@frontend/services/api/user-message';

import { createLoadingGate } from '@uxcommon/loading-gate';
import { countOf, formatNumber } from '@uxcommon/number-text';
import { PcNumberPipe } from '@uxcommon/pipes/number.pipe';
import { CAN_WRITE, CanWriteDirective, ReadOnlyDirective } from '@uxcommon/write-access';
import { AuthService } from '../../../auth/auth-service';
import { createCachedPageLoader } from '../../../routing/cached-page-loader';
import { UserService } from '../../../services/user.service';
import { taskCountSentence, taskTargetHours } from '../services/task-count-sentence';
import { TasksService, type TaskSummaryCounts } from '../services/tasks-service';
import { type DueDateValue, dueLabel, isTaskOverdue } from '../services/task-due-date';
import { taskDetailsLine } from '../services/task-details-line';
import { injectTaskFilters } from '../services/task-filters';
import { computeTaskSla } from '../services/task-sla';
import { TaskPriorityBadge } from './task-priority-badge';
import { TaskFilterBar } from './task-filter-bar';
import { TasksHeader } from './tasks-header';
import { DateFormatService } from '../../../shared/services/date-format.service';

interface BoardTask {
  id: string;
  name: string;
  status: TaskBoardStatus;
  priority: string | null;
  assigned_to: string | null;
  due_at: string | Date | null;
  created_at: string | null;
  /** The person the task is about. */
  person_name: string | null;
  /** First line of the description as plain text. */
  detailsLine: string | null;
  team_name: string | null;
  position: number;
}

const CARD_FLASH_MS = 1200;

/** Prefix for each column's cdkDropList id — connected lists reference these by string. */
const BOARD_COL_PREFIX = 'board-col-';

/** This page shows a failed load itself, so the shared request code must not show it as well. */
const QUIET = { skipErrorHandler: true };

@Component({
  selector: 'pc-tasks-board',
  imports: [
    CanWriteDirective,
    CdkDrag,
    CdkDragPlaceholder,
    CdkDropList,
    Icon,
    LoadFailed,
    PcNumberPipe,
    ReadOnlyDirective,
    TaskFilterBar,
    TaskPriorityBadge,
    TasksHeader,
    UserAvatarComponent,
  ],
  templateUrl: './tasks-board.html',
})
export class TasksBoard implements OnInit {
  private readonly dates = inject(DateFormatService);
  /** False for a Viewer, who sees the values but may not change them. */
  protected readonly canWrite = inject(CAN_WRITE);
  private readonly router = inject(Router);
  private readonly svc = inject(TasksService);
  private readonly auth = inject(AuthService);
  private readonly userService = inject(UserService);
  private readonly settingsSvc = inject(SettingsService);
  private readonly alerts = inject(AlertService);

  protected readonly filters = injectTaskFilters();
  /** The filters of the newest load, so that a change of filters is loaded once. */
  private loadedFilters = this.filters.values();
  protected readonly countOf = countOf;
  protected readonly gate = createLoadingGate();
  protected readonly loading = this.gate.visible;

  protected readonly columns = TASK_BOARD_STATUSES;
  protected readonly statusLabels = TASK_STATUS_LABELS;

  /** True once the tasks have been read — guards the column skeletons. */
  protected readonly loaded = this.gate.loaded;
  protected readonly retrying = this.gate.active;
  /** The tasks could not be read and there are none on screen to keep. */
  protected readonly loadFailed = computed(() => this.gate.failed() && this.tasks().length === 0);

  /** Placeholder cards for the first-load skeleton, per column. */
  protected readonly skeletonCards = Array.from({ length: 3 }, (_, i) => i);

  protected readonly tasks = signal<BoardTask[]>([]);
  /** The server's total task count — when it exceeds the loaded rows, the template says so. */
  protected readonly serverTotal = signal(0);
  protected readonly usersById = signal<Map<string, string>>(new Map());
  protected readonly flashedIds = signal<ReadonlySet<string>>(new Set());
  protected readonly counts = signal<TaskSummaryCounts | null>(null);

  private readonly loader = createCachedPageLoader({
    gate: this.gate,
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
              'team_name',
              'person_name',
              'position',
            ],
            // Which tasks fit in the limit: open ones, the top of the columns, the newest. `grouped`
            // puts the cards of a column in order.
            sortModel: [
              { colId: TASK_OPEN_FIRST_SORT, sort: 'asc' },
              { colId: 'position', sort: 'asc' },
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
      const items: BoardTask[] = rows.map((r) => this.toBoardTask(r)).filter((t) => t !== null);
      this.tasks.set(items);
      this.serverTotal.set(Number(res.count ?? rows.length));
    },
    onError: (err) => {
      this.gate.fail(loadFailureReason(err));
      // With nothing on screen the page itself says so, with Try again.
      if (this.tasks().length) {
        this.alerts.showError(
          getUserErrorMessage(err, 'We couldn’t load the task board. Refresh the page to try again.'),
        );
      }
    },
  });

  /** Set while a card is being dragged. A refresh then would move cards under the pointer. */
  private releaseDrag: (() => void) | null = null;

  protected onDragStarted(): void {
    this.releaseDrag ??= this.loader.hold();
  }

  protected onDragEnded(): void {
    this.releaseDrag?.();
    this.releaseDrag = null;
  }

  protected readonly grouped = computed(() => {
    const map = new Map<TaskBoardStatus, BoardTask[]>(this.columns.map((c) => [c, []]));
    for (const t of this.tasks()) {
      map.get(t.status)?.push(t);
    }
    // Deterministic within-column order: manual position first, oldest-first tiebreak.
    for (const list of map.values()) {
      list.sort((a, b) => a.position - b.position || this.createdAtCompare(a, b));
    }
    return map;
  });

  private createdAtCompare(a: BoardTask, b: BoardTask): number {
    const av = a.created_at ?? '';
    const bv = b.created_at ?? '';
    return av < bv ? -1 : av > bv ? 1 : 0;
  }

  /** The four cdkDropList ids — every column is connected to all of them (CDK ignores self). */
  protected readonly dropListIds = this.columns.map((c) => BOARD_COL_PREFIX + c);

  protected dropListId(status: TaskBoardStatus): string {
    return BOARD_COL_PREFIX + status;
  }

  /** "12 open tasks · 3 overdue · 2 past the 24h target · 4 assigned to you · 3 waiting for an owner" (spec §4). */
  protected readonly countSentence = computed(() => {
    const c = this.counts();
    return c
      ? `${taskCountSentence(c, taskTargetHours(this.settingsSvc))} · ${formatNumber(c.unassigned)} waiting for an owner`
      : '';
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

  private toBoardTask(r: Record<string, unknown>): BoardTask | null {
    const status = String(r['status'] ?? 'todo');
    const dueAt = r['due_at'];
    if (!(this.columns as readonly string[]).includes(status)) return null; // done/archived-excluded rows never reach the board
    return {
      id: String(r['id']),
      name: String(r['name'] || '(no name)'),
      status: status as TaskBoardStatus,
      priority: (r['priority'] as string | null) ?? null,
      assigned_to: r['assigned_to'] == null ? null : String(r['assigned_to']),
      due_at: typeof dueAt === 'string' || dueAt instanceof Date ? dueAt : null,
      created_at: (r['created_at'] as string | null) ?? null,
      detailsLine: taskDetailsLine(r['details'] as string | null),
      person_name: (r['person_name'] as string | null) ?? null,
      team_name: (r['team_name'] as string | null) ?? null,
      position: r['position'] == null ? 0 : Number(r['position']),
    };
  }

  protected columnLabel(status: TaskBoardStatus): string {
    return this.statusLabels[status];
  }

  protected cardsFor(status: TaskBoardStatus): BoardTask[] {
    return this.grouped().get(status) ?? [];
  }

  protected assigneeName(id: string | null): string | null {
    if (!id) return null;
    return this.usersById().get(id) ?? null;
  }

  protected isFlashed(id: string): boolean {
    return this.flashedIds().has(id);
  }

  protected slaPill(task: BoardTask) {
    return computeTaskSla({
      status: task.status,
      createdAt: task.created_at ? new Date(task.created_at) : null,
      tasksHours: taskTargetHours(this.settingsSvc),
      workingDays: this.settingsSvc.getValue<string>('sla.working_days', '1,2,3,4,5'),
      workingHoursStart: this.settingsSvc.getValue<string>('sla.working_hours_start', '09:00'),
      workingHoursEnd: this.settingsSvc.getValue<string>('sla.working_hours_end', '17:00'),
      timeZone: this.settingsSvc.getValue<string>('organization.timezone'),
    });
  }

  protected waitingReason(task: BoardTask): string | null {
    return task.status === 'waiting' ? task.detailsLine : null;
  }

  protected readonly dueLabel = (due: DueDateValue): string => dueLabel(due, this.dates);
  protected readonly isOverdue = isTaskOverdue;

  /** ‹ › move: one column at a time. Disabled (dimmed) at either end — see `moveDisabledReason`. */
  protected canMove(status: TaskBoardStatus, direction: -1 | 1): boolean {
    const idx = this.columns.indexOf(status);
    const nextIdx = idx + direction;
    return nextIdx >= 0 && nextIdx < this.columns.length;
  }

  protected moveDisabledReason(direction: -1 | 1): string {
    const edge = direction < 0 ? this.columns[0] : this.columns.at(-1);
    return edge ? `Already in ${this.statusLabels[edge]}` : '';
  }

  protected async moveCard(task: BoardTask, direction: -1 | 1): Promise<void> {
    if (!this.canMove(task.status, direction)) return;
    const idx = this.columns.indexOf(task.status);
    const next = this.columns[idx + direction];
    if (!next) return;
    await this.setStatus(task, next);
  }

  private async setStatus(task: BoardTask, next: TaskBoardStatus): Promise<void> {
    const prevStatus = task.status;
    const release = this.loader.hold();
    this.tasks.update((list) => list.map((t) => (t.id === task.id ? { ...t, status: next } : t)));
    try {
      await this.svc.update(task.id, { status: next } as UpdateTaskType);
      this.svc.triggerRefresh();
      this.flashCard(task.id);
    } catch (err) {
      this.tasks.update((list) => list.map((t) => (t.id === task.id ? { ...t, status: prevStatus } : t)));
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t move the task. Try again.'));
    } finally {
      release();
    }
  }

  /**
   * Drag-and-drop persistence. Same-column drag re-seats that one column; cross-column
   * drag re-seats the source and target and changes the card's status. Optimistic:
   * regroup/reorder locally, then persist; roll back to the snapshot on failure.
   */
  protected async onCardDrop(event: CdkDragDrop<BoardTask[]>, targetCol: TaskBoardStatus): Promise<void> {
    const moved = event.item.data;
    const sameColumn = event.previousContainer === event.container;
    if (sameColumn && event.previousIndex === event.currentIndex) return; // dropped in place
    if (this.filters.active()) {
      // Saving an order made from some of the cards would misplace the ones the filters hide.
      if (!sameColumn) await this.setStatus(moved, targetCol);
      return;
    }

    const sourceCol = moved.status;
    const snapshot = this.tasks();
    const columnsPayload: Array<{ status: TaskBoardStatus; ids: string[] }> = [];

    if (sameColumn) {
      const ids = this.cardsFor(targetCol).map((c) => c.id);
      const [id] = ids.splice(event.previousIndex, 1);
      if (id === undefined) return;
      ids.splice(event.currentIndex, 0, id);
      columnsPayload.push({ status: targetCol, ids });
    } else {
      const targetIds = this.cardsFor(targetCol).map((c) => c.id);
      targetIds.splice(event.currentIndex, 0, moved.id);
      const sourceIds = this.cardsFor(sourceCol)
        .map((c) => c.id)
        .filter((id) => id !== moved.id);
      columnsPayload.push({ status: targetCol, ids: targetIds });
      if (sourceIds.length > 0) columnsPayload.push({ status: sourceCol, ids: sourceIds });
    }

    const release = this.loader.hold();
    this.applyReorder(columnsPayload);

    try {
      await (sameColumn ? this.svc.reorder(columnsPayload) : this.svc.reorder(columnsPayload, moved.id));
      this.svc.triggerRefresh();
      this.flashCard(moved.id);
    } catch (err) {
      this.tasks.set(snapshot);
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t move the task. Try again.'));
    } finally {
      release();
    }
  }

  /** Apply a reorder payload to the local model: position = index, status = its column. */
  private applyReorder(columnsPayload: Array<{ status: TaskBoardStatus; ids: string[] }>): void {
    const next = new Map<string, { position: number; status: TaskBoardStatus }>();
    for (const col of columnsPayload) {
      col.ids.forEach((id, index) => next.set(id, { position: index, status: col.status }));
    }
    this.tasks.update((list) =>
      list.map((t) => {
        const u = next.get(t.id);
        return u ? { ...t, position: u.position, status: u.status } : t;
      }),
    );
  }

  /** One-click "take" for an unassigned task — assigns it to the current user. */
  protected async takeTask(task: BoardTask): Promise<void> {
    const me = this.auth.getUser();
    if (!me?.id) return;
    const release = this.loader.hold();
    try {
      await this.svc.update(task.id, { assigned_to: me.id } as UpdateTaskType);
      this.svc.triggerRefresh();
      this.tasks.update((list) => list.map((t) => (t.id === task.id ? { ...t, assigned_to: me.id } : t)));
      this.flashCard(task.id);
      this.alerts.showSuccess(`You're now assigned to "${task.name}"`);
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t take the task. Try again.'));
    } finally {
      release();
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
    }, CARD_FLASH_MS);
  }

  protected openTask(t: BoardTask): void {
    void this.router.navigate(['tasks', t.id]);
  }
}
