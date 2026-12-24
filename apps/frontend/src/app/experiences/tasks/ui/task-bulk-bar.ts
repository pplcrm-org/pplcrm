import { Component, input, output } from '@angular/core';
import { Icon } from '@icons/icon';

import { DUE_QUICK_PICKS, dateKeyInDays } from '../services/task-due-date';

/** What to change on every selected task. A due date is a calendar date (YYYY-MM-DD), null removes it. */
export type TaskBulkChange =
  { kind: 'assign'; userId: string | null } | { kind: 'due'; date: string | null } | { kind: 'done' };

const NOBODY = 'nobody';

/** The actions for the tasks selected in the list. */
@Component({
  selector: 'pc-task-bulk-bar',
  imports: [Icon],
  template: `
    <div
      class="pc-panel flex flex-wrap items-center gap-2 px-3 py-2 text-xs"
      role="group"
      aria-label="Change the selected tasks"
    >
      <span class="font-semibold tabular-nums" aria-live="polite">{{ count() }} selected</span>
      <button type="button" class="btn btn-outline btn-primary btn-sm gap-1.5" [disabled]="saving()" (click)="done()">
        <pc-icon name="check-circle" [size]="4" />
        Mark as done
      </button>
      <select
        class="select select-bordered select-sm w-auto"
        aria-label="Assign the selected tasks"
        [disabled]="saving()"
        (change)="onAssign($event)"
      >
        <option value="" selected>Assign to…</option>
        <option [value]="nobody">Nobody (unassigned)</option>
        @for (user of users(); track user[0]) {
          <option [value]="user[0]">{{ user[1] }}</option>
        }
      </select>
      <div class="flex flex-wrap items-center gap-1" role="group" aria-label="Due date of the selected tasks">
        <span class="text-base-content/60">Due</span>
        @for (pick of picks; track pick.days) {
          <button
            type="button"
            class="btn btn-outline btn-primary btn-sm"
            [disabled]="saving()"
            (click)="pickDays(pick.days)"
          >
            {{ pick.label }}
          </button>
        }
        <input
          type="date"
          class="input input-bordered input-sm w-auto"
          aria-label="Another due date"
          [disabled]="saving()"
          (change)="onDate($event)"
        />
        <button type="button" class="btn btn-ghost btn-sm" [disabled]="saving()" (click)="removeDue()">
          Remove due date
        </button>
      </div>
      <span class="flex-1"></span>
      <button type="button" class="btn btn-ghost btn-sm" [disabled]="saving()" (click)="cleared.emit()">
        Clear selection
      </button>
    </div>
  `,
})
export class TaskBulkBar {
  public readonly count = input.required<number>();
  /** Each user's id and full name. */
  public readonly users = input.required<ReadonlyMap<string, string>>();
  public readonly saving = input(false);

  public readonly changed = output<TaskBulkChange>();
  public readonly cleared = output<void>();

  protected readonly picks = DUE_QUICK_PICKS;
  protected readonly nobody = NOBODY;

  protected done(): void {
    this.changed.emit({ kind: 'done' });
  }

  protected onAssign(event: Event): void {
    const select = event.target as HTMLSelectElement;
    const { value } = select;
    // The dropdown is a menu of actions, so it goes back to its label.
    select.value = '';
    if (value) this.changed.emit({ kind: 'assign', userId: value === NOBODY ? null : value });
  }

  protected pickDays(days: number): void {
    this.changed.emit({ kind: 'due', date: dateKeyInDays(days) });
  }

  protected onDate(event: Event): void {
    const { value } = event.target as HTMLInputElement;
    if (value) this.changed.emit({ kind: 'due', date: value });
  }

  protected removeDue(): void {
    this.changed.emit({ kind: 'due', date: null });
  }
}
