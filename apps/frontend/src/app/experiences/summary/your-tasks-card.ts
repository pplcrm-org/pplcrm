import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TASK_OPEN_FIRST_SORT } from '@common';
import { Icon } from '@icons/icon';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { createLoadingGate } from '@uxcommon/loading-gate';

import { AuthService } from '../../auth/auth-service';
import { dueDateKey, dueLabel, localDateKey, type DueDateValue } from '../tasks/services/task-due-date';
import { TasksService } from '../tasks/services/tasks-service';
import { DateFormatService } from '../../shared/services/date-format.service';

const SHOWN_TASKS = 5;
const CLOSED_STATUSES: ReadonlySet<string> = new Set(['done', 'archived']);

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
  imports: [EmptyState, Icon, RouterLink],
  template: `
    <section class="pc-panel p-5" aria-labelledby="your-tasks-title">
      <div class="mb-3 flex items-baseline justify-between gap-3">
        <h2 id="your-tasks-title" class="text-sm font-semibold text-base-content">
          Your tasks
          @if (total(); as count) {
            <span class="ml-1 text-xs font-medium tabular-nums text-base-content/65">{{ count }} open</span>
          }
        </h2>
        <a
          routerLink="/tasks"
          [queryParams]="{ tab: 'mine' }"
          class="text-xs font-medium text-primary underline underline-offset-2"
          >See all your tasks</a
        >
      </div>

      @if (failed()) {
        <div role="alert" class="flex flex-wrap items-center gap-2 text-xs text-base-content/70">
          <span>We couldn’t load your tasks.</span>
          <button type="button" class="btn btn-outline btn-primary btn-xs" (click)="load()">Try again</button>
        </div>
      } @else if (tasks().length > 0) {
        <ul>
          @for (task of tasks(); track task.id) {
            <li class="border-b border-line last:border-0">
              <a
                [routerLink]="['/tasks', task.id]"
                class="-mx-2 flex items-center gap-3 rounded-md px-2 py-2 text-xs transition-colors hover:bg-base-200"
              >
                <pc-icon name="document-check" [size]="4" class="shrink-0 text-primary"></pc-icon>
                <span class="min-w-0 flex-1 truncate font-medium text-base-content">{{ task.name }}</span>
                @if (dueText(task); as due) {
                  <span
                    class="shrink-0"
                    [class.font-semibold]="task.overdue"
                    [class.text-error]="task.overdue"
                    [class.text-base-content/65]="!task.overdue"
                    >{{ due }}</span
                  >
                }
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
  private readonly auth = inject(AuthService);
  private readonly tasksSvc = inject(TasksService);

  protected readonly gate = createLoadingGate();
  protected readonly tasks = signal<MyTask[]>([]);
  protected readonly total = signal(0);
  protected readonly failed = signal(false);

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
    const end = this.gate.begin();
    try {
      const [{ rows }, counts] = await Promise.all([
        this.tasksSvc.getAll({
          limit: SHOWN_TASKS,
          columns: ['id', 'name', 'status', 'due_at'],
          filterModel: { assigned_to: { value: String(userId) } },
          sortModel: [
            { colId: TASK_OPEN_FIRST_SORT, sort: 'asc' },
            { colId: 'due_at', sort: 'asc' },
            { colId: 'created_at', sort: 'desc' },
          ],
        }),
        this.tasksSvc.getSummaryCounts(),
      ]);
      if (request !== this.newest) return;
      this.tasks.set(rows.filter((row) => !CLOSED_STATUSES.has(String(row['status']))).map(toMyTask));
      this.total.set(counts.assignedToMe);
      this.failed.set(false);
    } catch {
      if (request === this.newest) this.failed.set(true);
    } finally {
      end();
    }
  }
}

function toMyTask(row: Record<string, unknown>): MyTask {
  const raw = row['due_at'];
  const due: DueDateValue = typeof raw === 'string' || raw instanceof Date ? raw : null;
  const key = dueDateKey(due);
  return {
    id: String(row['id']),
    name: String(row['name'] || '(no name)'),
    due,
    overdue: key !== '' && key < localDateKey(),
  };
}
