import { Component, inject, input } from '@angular/core';
import { TASK_BOARD_STATUSES, TASK_STATUS_LABELS } from '@common';
import { FormField } from '@angular/forms/signals';
import { Input } from '@uxcommon/components/input/input';
import { Notice } from '@uxcommon/components/notice/notice';
import { RichTextEditor } from '@uxcommon/components/rich-text-editor/rich-text-editor';
import { Select } from '@uxcommon/components/select/select';
import { Textarea } from '@uxcommon/components/textarea/textarea';
import { SentenceLabelPipe } from '@uxcommon/pipes/sentence-label.pipe';

import { PersonPicker } from '../../../shared/components/person-picker/person-picker';
import { DUE_QUICK_PICKS, dateKeyInDays } from '../services/task-due-date';
import { TASK_PRIORITIES } from '../services/task-filters';
import { TaskDraft } from './task-draft';

/** The fields of a new task, the same on the New task page and in the New task window. */
@Component({
  selector: 'pc-task-fields',
  imports: [FormField, Input, Notice, PersonPicker, RichTextEditor, Select, SentenceLabelPipe, Textarea],
  host: { class: 'block' },
  template: `
    @let f = draft.form;
    <div class="flex flex-col gap-4">
      <pc-input id="task_name" label="Task name" placeholder="Call back about the lawn sign" [formField]="f.name" />

      @if (richDetails()) {
        <div class="flex flex-col gap-1">
          <span class="pl-1 text-xs font-semibold text-base-content/70">Description</span>
          <pc-rich-text-editor
            class="pc-panel h-48 overflow-hidden"
            toolbar="email"
            label="Description"
            placeholder="What has to be done?"
            [showFontControls]="false"
            [value]="f.details().value()"
            (valueChange)="f.details().value.set($event)"
          />
          @if (f.details().invalid()) {
            <p class="pl-1 text-xs text-error" role="alert">
              The description is too long. Shorten the text or remove pictures.
            </p>
          }
        </div>
      } @else {
        <pc-textarea
          id="task_details"
          label="Description"
          placeholder="What has to be done?"
          [rows]="4"
          [formField]="f.details"
        />
      }

      <fieldset class="min-w-0">
        <legend class="mb-1 pl-1 text-xs font-semibold text-base-content/70">Due date</legend>
        <div class="flex flex-wrap items-center gap-2">
          @for (pick of picks; track pick.days) {
            @let date = dateIn(pick.days);
            <button
              type="button"
              class="btn btn-outline btn-primary btn-sm"
              [class.btn-active]="draft.payload().due_at === date"
              [attr.aria-pressed]="draft.payload().due_at === date"
              (click)="pickDue(date)"
            >
              {{ pick.label }}
            </button>
          }
          <pc-input id="task_due" type="date" ariaLabel="Another due date" [formField]="f.due_at" />
        </div>
      </fieldset>

      <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <pc-select id="task_assignee" label="Assigned to" [formField]="f.assigned_to">
          <option value="">Unassigned</option>
          @for (user of draft.userOptions(); track user.id) {
            <option [value]="user.id">{{ user.name }}</option>
          }
        </pc-select>
        <pc-select id="task_team" label="Team" [formField]="f.team_id">
          <option value="">No team</option>
          @for (team of draft.teams(); track team.id) {
            <option [value]="team.id">{{ team.name }}</option>
          }
        </pc-select>
        <pc-select id="task_priority" label="Priority" [formField]="f.priority">
          @for (priority of priorities; track priority) {
            <option [value]="priority">{{ priority | sentenceLabel }}</option>
          }
        </pc-select>
        <pc-select id="task_status" label="Status" [formField]="f.status">
          @for (status of statuses; track status) {
            <option [value]="status">{{ statusLabels[status] }}</option>
          }
        </pc-select>
      </div>

      <div class="flex flex-col gap-1">
        <label class="pl-1 text-xs font-semibold text-base-content/70" for="task_person">Person (optional)</label>
        <pc-person-picker inputId="task_person" [(person)]="draft.person" />
        <p class="pl-1 text-xs text-base-content/60">The task is also listed on their page.</p>
      </div>

      @if (draft.error(); as message) {
        <pc-notice tone="error">{{ message }}</pc-notice>
      }
    </div>
  `,
})
export class TaskFields {
  /** For a task that starts with formatted text, such as one made from an email. */
  public readonly richDetails = input<boolean>(false);

  protected readonly draft = inject(TaskDraft);
  protected readonly picks = DUE_QUICK_PICKS;
  protected readonly dateIn = dateKeyInDays;
  protected readonly priorities = TASK_PRIORITIES;
  protected readonly statuses = TASK_BOARD_STATUSES;
  protected readonly statusLabels = TASK_STATUS_LABELS;

  /** A second press on the chosen day removes the due date. */
  protected pickDue(date: string): void {
    this.draft.payload.update((p) => ({ ...p, due_at: p.due_at === date ? '' : date }));
  }
}
