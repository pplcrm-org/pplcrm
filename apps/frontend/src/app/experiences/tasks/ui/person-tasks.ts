import { Component, inject, input, output, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { IAuthUser } from '@common';
import { getUserErrorMessage } from '@frontend/services/api/user-message';
import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { SentenceLabelPipe } from '@uxcommon/pipes/sentence-label.pipe';
import { CanWriteDirective, ReadOnlyDirective } from '@uxcommon/write-access';

import { dueDateKey, dueLabel, localDateKey } from '../services/task-due-date';
import { TasksService } from '../services/tasks-service';

export interface PersonTask {
  id: string;
  name: string;
  status: string;
  priority: string | null;
  assigned_to: string | null;
  due_at: string | Date | null;
}

/** A row of `tasks.getAll` as this list shows it. */
export function toPersonTask(row: Record<string, unknown>): PersonTask {
  const { priority, assigned_to, due_at } = row;
  return {
    id: String(row['id']),
    name: String(row['name'] || '(no name)'),
    status: String(row['status'] ?? 'todo'),
    priority: typeof priority === 'string' ? priority : null,
    assigned_to: assigned_to == null ? null : String(assigned_to),
    due_at: typeof due_at === 'string' || due_at instanceof Date ? due_at : null,
  };
}

/** The tasks about one person, with a button on each to finish or reopen it. */
@Component({
  selector: 'pc-person-tasks',
  imports: [Icon, RouterLink, EmptyState, SentenceLabelPipe, CanWriteDirective, ReadOnlyDirective],
  template: `
    @if (tasks().length === 0) {
      <pc-empty-state
        [bordered]="false"
        icon="clipboard-document-list"
        title="No tasks for this person"
        hint="A task you create on this page or from one of their emails is listed here."
      />
    } @else {
      <ul class="pc-panel divide-y divide-base-200">
        @for (task of tasks(); track task.id) {
          @let done = task.status === 'done';
          <li class="hover:bg-base-300/40 flex items-center gap-3 px-4 py-3 text-xs">
            <span
              *pcReadOnly
              class="flex h-6 w-6 shrink-0 items-center justify-center"
              [class.text-success]="done"
              [class.text-base-content/30]="!done"
              role="img"
              [attr.aria-label]="done ? 'Done' : 'Not done'"
            >
              <pc-icon name="check-circle" [size]="4" />
            </span>
            <button
              *pcCanWrite
              type="button"
              class="btn btn-ghost btn-xs btn-circle shrink-0"
              [class.text-success]="done"
              [class.text-base-content/50]="!done"
              [disabled]="savingId() !== null"
              [attr.aria-label]="(done ? 'Reopen ' : 'Mark as done: ') + task.name"
              [attr.title]="done ? 'Reopen task' : 'Mark as done'"
              (click)="toggleDone(task)"
            >
              <pc-icon name="check-circle" [size]="4" />
            </button>
            <div class="min-w-0 flex-1">
              <a
                class="block truncate font-medium hover:underline"
                [class.line-through]="done"
                [class.opacity-50]="done"
                [routerLink]="['/tasks', task.id]"
                >{{ task.name }}</a
              >
              <p class="text-base-content/60 mt-0.5 truncate">
                {{ assignee(task) }}
                @if (task.due_at) {
                  <span aria-hidden="true"> · </span>
                  <span class="tabular-nums" [class.text-error]="isOverdue(task)">{{ dueLabel(task.due_at) }}</span>
                }
              </p>
            </div>
            @if (task.priority) {
              <span class="badge badge-xs shrink-0" [class]="priorityClass(task.priority)">{{
                task.priority | sentenceLabel
              }}</span>
            }
          </li>
        }
      </ul>
    }
  `,
})
export class PersonTasks {
  public readonly tasks = input.required<readonly PersonTask[]>();
  /** The workspace's users by id, for the name of who each task is assigned to. */
  public readonly users = input.required<ReadonlyMap<string, IAuthUser>>();

  /** A task was finished or reopened, so the list must be read again. */
  public readonly changed = output<void>();

  private readonly svc = inject(TasksService);
  private readonly alerts = inject(AlertService);

  protected readonly savingId = signal<string | null>(null);
  protected readonly dueLabel = dueLabel;

  protected assignee(task: PersonTask): string {
    if (!task.assigned_to) return 'Unassigned';
    const user = this.users().get(task.assigned_to);
    return user ? `${user.first_name} ${user.last_name ?? ''}`.trim() : 'Assigned';
  }

  protected isOverdue(task: PersonTask): boolean {
    const due = dueDateKey(task.due_at);
    return task.status !== 'done' && due !== '' && due < localDateKey();
  }

  protected priorityClass(priority: string): string {
    switch (priority) {
      case 'urgent':
        return 'badge-error';
      case 'high':
        return 'badge-warning';
      case 'medium':
        return 'badge-info';
      default:
        return 'badge-neutral';
    }
  }

  protected async toggleDone(task: PersonTask): Promise<void> {
    if (this.savingId() !== null) return;
    const status = task.status === 'done' ? 'todo' : 'done';
    this.savingId.set(task.id);
    try {
      await this.svc.update(task.id, { status });
      this.svc.triggerRefresh();
      this.alerts.showSuccess(status === 'done' ? `"${task.name}" is done` : `"${task.name}" is open again`);
      this.changed.emit();
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'Could not update the task. Please try again.'));
    } finally {
      this.savingId.set(null);
    }
  }
}
