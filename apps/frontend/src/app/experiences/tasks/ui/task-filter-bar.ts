import { Component, computed, inject, input, linkedSignal, DestroyRef } from '@angular/core';
import { SEARCH_TYPING_PAUSE_MS } from '@frontend/services/api/search-service';
import { Icon } from '@icons/icon';
import { SentenceLabelPipe } from '@uxcommon/pipes/sentence-label.pipe';

import { type TaskFilterControl, TASK_PRIORITIES, UNASSIGNED } from '../services/task-filters';

const MAX_TYPED_LENGTH = 200;

/** The search box and the two dropdowns above the task list and the board. */
@Component({
  selector: 'pc-task-filter-bar',
  imports: [Icon, SentenceLabelPipe],
  template: `
    <div class="flex flex-wrap items-center gap-2" role="search" aria-label="Filter tasks">
      <label class="input input-bordered input-sm w-full gap-2 sm:w-64">
        <pc-icon name="magnifying-glass" [size]="4" class="text-base-content/50" />
        <input
          type="search"
          aria-label="Search tasks"
          placeholder="Search tasks"
          [attr.maxlength]="maxLength"
          [value]="typed()"
          (input)="onType($event)"
          (keydown.enter)="searchNow()"
        />
      </label>
      <select
        class="select select-bordered select-sm min-w-32 flex-1 sm:w-44 sm:flex-none"
        aria-label="Assignee"
        (change)="onAssignee($event)"
      >
        <option value="" [selected]="!values().assignee">Any assignee</option>
        <option [value]="unassigned" [selected]="values().assignee === unassigned">Unassigned</option>
        @for (user of userOptions(); track user.id) {
          <option [value]="user.id" [selected]="values().assignee === user.id">{{ user.name }}</option>
        }
      </select>
      <select
        class="select select-bordered select-sm min-w-32 flex-1 sm:w-36 sm:flex-none"
        aria-label="Priority"
        (change)="onPriority($event)"
      >
        <option value="" [selected]="!values().priority">Any priority</option>
        @for (priority of priorities; track priority) {
          <option [value]="priority" [selected]="values().priority === priority">{{ priority | sentenceLabel }}</option>
        }
      </select>
      @if (filters().active()) {
        <button type="button" class="btn btn-ghost btn-sm" (click)="clear()">Clear filters</button>
      }
    </div>
  `,
})
export class TaskFilterBar {
  public readonly filters = input.required<TaskFilterControl>();
  /** Each user's id and full name. */
  public readonly users = input.required<ReadonlyMap<string, string>>();

  protected readonly priorities = TASK_PRIORITIES;
  protected readonly unassigned = UNASSIGNED;
  protected readonly maxLength = MAX_TYPED_LENGTH;

  protected readonly values = computed(() => this.filters().values());
  protected readonly userOptions = computed(() => {
    const options = Array.from(this.users(), ([id, name]) => ({ id, name }));
    const { assignee } = this.values();
    // Somebody who left the workspace: without an option the dropdown would read "Any assignee".
    if (assignee && assignee !== UNASSIGNED && this.users().size > 0 && !this.users().has(assignee)) {
      options.push({ id: assignee, name: 'Former user' });
    }
    return options;
  });
  /** The box as typed. The applied search has no spaces around it, and must not take them out of the box. */
  protected readonly typed = linkedSignal<string, string>({
    source: () => this.values().search,
    computation: (search, previous) => (previous?.value.trim() === search ? previous.value : search),
  });

  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.timer));
  }

  protected onType(event: Event): void {
    this.typed.set((event.target as HTMLInputElement).value);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.searchNow(), SEARCH_TYPING_PAUSE_MS);
  }

  protected searchNow(): void {
    clearTimeout(this.timer);
    this.filters().change({ search: this.typed().trim() });
  }

  protected onAssignee(event: Event): void {
    this.filters().change({ assignee: (event.target as HTMLSelectElement).value });
  }

  protected onPriority(event: Event): void {
    this.filters().change({ priority: (event.target as HTMLSelectElement).value });
  }

  protected clear(): void {
    clearTimeout(this.timer);
    this.typed.set('');
    this.filters().clear();
  }
}
