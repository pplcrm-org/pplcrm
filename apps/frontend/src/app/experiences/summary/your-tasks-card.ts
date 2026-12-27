import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TASK_OPEN_FIRST_SORT } from '@common';
import { getUserErrorMessage, loadFailureReason } from '@frontend/services/api/user-message';
import { Icon } from '@icons/icon';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { createLoadingGate } from '@uxcommon/loading-gate';

import { AuthService } from '../../auth/auth-service';
import { dueLabel, isTaskClosed, isTaskOverdue, type DueDateValue } from '../tasks/services/task-due-date';
import { TasksService } from '../tasks/services/tasks-service';
import { DateFormatService } from '../../shared/services/date-format.service';

const SHOWN_TASKS = 5;

interface MyTask {
  id: string;
  name: string;
  due: DueDateValue;
  overdue: boolean;
}

/** The dashboard's list of the open tasks assigned to the user, the ones due first on top. */
@Component({
  selector: 'pc-your-tasks-card',
  host: { class: 'block' },
  imports: [EmptyState, Icon, LoadFailed, RouterLink],
  template: `
    <section aria-labelledby="your-tasks-title">
      <div class="mb-3 flex items-baseline justify-between gap-3">
        <h2 id="your-tasks-title" class="text-sm font-semibold text-base-content">
          Your tasks
          @if (total(); as count) {
            <span class="ml-1 text-xs font-medium tabular-nums text-base-content/65">{{ count }} open</span>
          }
        </h2>
        <a routerLink="/tasks" [queryParams]="{ tab: 'mine' }" class="text-xs font-medium text-primary hover:underline"
          >See all your tasks</a
        >
      </div>

      @if (gate.failed() && tasks().length === 0) {
        <pc-load-failed
          message="We couldn’t load your tasks."
          [compact]="true"
          [reason]="gate.failedReason()"
          [busy]="gate.active()"
          (retry)="load()"
        />
      } @else if (tasks().length > 0) {
        <ul class="pc-phone-rows">
          @for (task of tasks(); track task.id) {
            <li class="border-line md:border-b md:last:border-0">
              <a
                [routerLink]="['/tasks', task.id]"
                class="-mx-2 flex items-center gap-3 rounded-md px-2 py-2.5 text-xs hover:bg-base-200 max-md:mx-0 max-md:min-h-15 max-md:rounded-none max-md:px-3.5"
              >
                <pc-icon name="document-check" [size]="4" class="shrink-0 text-base-content/50"></pc-icon>
                <span class="flex min-w-0 flex-1 gap-3 max-md:flex-col max-md:gap-0">
                  <span class="min-w-0 truncate font-medium text-base-content max-md:text-sm md:flex-1">{{
                    task.name
                  }}</span>
                  @if (dueText(task); as due) {
                    <span
                      class="shrink-0"
                      [class.text-error]="task.overdue"
                      [class.text-base-content/65]="!task.overdue"
                      >{{ due }}</span
                    >
                  }
                </span>
                <pc-icon name="chevron-right" [size]="4" class="shrink-0 text-base-content/60 md:hidden"></pc-icon>
              </a>
            </li>
          }
        </ul>
      } @else if (gate.visible()) {
        <div class="skeleton h-24 w-full rounded-lg" aria-hidden="true"></div>
      } @else if (gate.loaded()) {
        <pc-empty-state icon="document-check" [bordered]="false" title="No open tasks are assigned to you">
          <a
            routerLink="/tasks"
            [queryParams]="{ tab: 'unassigned' }"
            class="text-xs font-semibold text-primary underline underline-offset-2"
            >See unassigned tasks</a
          >
        </pc-empty-state>
      }
    </section>
  `,
})
export class YourTasksCard {
  private readonly dates = inject(DateFormatService);
  private readonly alerts = inject(AlertService);
  private readonly auth = inject(AuthService);
  private readonly tasksSvc = inject(TasksService);

  protected readonly gate = createLoadingGate();
  protected readonly tasks = signal<MyTask[]>([]);
  protected readonly total = signal(0);

  private readonly user = this.auth.getUserSignal();
  private readonly userId = computed(() => this.user()?.id ?? null);
  private newest = 0;

  constructor() {
    // The user can arrive after the page, and a task can be changed elsewhere while it is kept open.
    effect(() => {
      this.tasksSvc.refreshCount();
      if (this.userId()) untracked(() => void this.load());
    });
  }

  protected dueText(task: MyTask): string {
    return dueLabel(task.due, this.dates);
  }

  public async load(): Promise<void> {
    const userId = this.userId();
    if (!userId) return;
    const request = ++this.newest;
    using _ = this.gate.begin();
    try {
      const [{ rows }, counts] = await Promise.all([
        this.tasksSvc.getAll(
          {
            limit: SHOWN_TASKS,
            columns: ['id', 'name', 'status', 'due_at'],
            filterModel: { assigned_to: { value: String(userId) } },
            sortModel: [
              { colId: TASK_OPEN_FIRST_SORT, sort: 'asc' },
              { colId: 'due_at', sort: 'asc' },
              { colId: 'created_at', sort: 'desc' },
            ],
          },
          { skipErrorHandler: true },
        ),
        this.tasksSvc.getSummaryCounts(),
      ]);
      if (request !== this.newest) return;
      this.tasks.set(rows.filter((row) => !isTaskClosed(String(row['status']))).map(toMyTask));
      this.total.set(counts.assignedToMe);
    } catch (err) {
      if (request !== this.newest) return;
      this.gate.fail(loadFailureReason(err));
      if (this.tasks().length) this.alerts.showError(getUserErrorMessage(err, 'We couldn’t refresh your tasks.'));
    }
  }
}

function toMyTask(row: Record<string, unknown>): MyTask {
  const raw = row['due_at'];
  const due: DueDateValue = typeof raw === 'string' || raw instanceof Date ? raw : null;
  return {
    id: String(row['id']),
    name: String(row['name'] || '(no name)'),
    due,
    overdue: isTaskOverdue({ due_at: due, status: String(row['status']) }),
  };
}
