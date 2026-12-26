import { Component, computed, inject, input, output, signal } from '@angular/core';
import { form, FormField, validateStandardSchema } from '@angular/forms/signals';
import { AddTaskObj, type IAuthUser } from '@common';
import { getUserErrorMessage } from '@frontend/services/api/user-message';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ModalShell } from '@uxcommon/components/modal-shell/modal-shell';
import { SentenceLabelPipe } from '@uxcommon/pipes/sentence-label.pipe';

import { AuthService } from '../../../auth/auth-service';
import { DUE_QUICK_PICKS, dateKeyInDays, dateKeyToUtcDate, dueLabel } from '../services/task-due-date';
import { TASK_PRIORITIES } from '../services/task-filters';
import { TasksService } from '../services/tasks-service';
import { DateFormatService } from '../../../shared/services/date-format.service';

interface PersonTaskForm {
  name: string;
  details: string;
  /** YYYY-MM-DD, or '' for no due date. */
  due_at: string;
  priority: (typeof TASK_PRIORITIES)[number];
  assigned_to: string;
}

const EMPTY_FORM: PersonTaskForm = { name: '', details: '', due_at: '', priority: 'medium', assigned_to: '' };

/**
 * The short "New task" form of a person's page. The page opens it with `open()`. It must stand in the
 * page itself, not beside its button in the header: on a phone the header's buttons are in a menu, and
 * a window inside a menu disappears when the menu closes.
 */
@Component({
  selector: 'pc-add-person-task',
  // Only a dialog: out of the flow, so that a page's spacing does not count it as a block.
  host: { class: 'absolute' },
  imports: [FormField, ModalShell, SentenceLabelPipe],
  templateUrl: './add-person-task.html',
})
export class AddPersonTask {
  public readonly personId = input.required<string>();
  public readonly personName = input.required<string>();
  /** The people a task can be assigned to, by id. */
  public readonly users = input.required<ReadonlyMap<string, IAuthUser>>();

  /** A task was created for this person. */
  public readonly added = output<string>();

  private readonly dates = inject(DateFormatService);
  private readonly auth = inject(AuthService);
  private readonly tasks = inject(TasksService);
  private readonly alerts = inject(AlertService);

  protected readonly priorities = TASK_PRIORITIES;
  protected readonly picks = DUE_QUICK_PICKS.map((pick) => ({ label: pick.label, days: pick.days }));
  protected readonly dateIn = dateKeyInDays;

  /** The person the window was opened for. The page can move to the next person under an open window. */
  protected readonly target = signal<{ id: string; name: string } | null>(null);
  protected readonly saving = signal(false);
  private readonly initial = signal<PersonTaskForm>(EMPTY_FORM);
  protected readonly payload = signal<PersonTaskForm>(EMPTY_FORM);
  protected readonly form = form(this.payload, (p) => {
    validateStandardSchema(p, AddTaskObj);
  });

  protected readonly changed = computed(() => JSON.stringify(this.payload()) !== JSON.stringify(this.initial()));
  protected readonly userOptions = computed(() => {
    const options = Array.from(this.users().values(), (user) => ({ id: String(user.id), name: fullName(user) }));
    const me = this.auth.getUser();
    // The list may still be loading, and the task starts out assigned to the user.
    if (me && !options.some(({ id }) => id === String(me.id))) options.unshift({ id: String(me.id), name: 'Me' });
    return options;
  });

  public open(): void {
    const name = this.personName().replace(/\s+/g, ' ').trim();
    const values: PersonTaskForm = {
      ...EMPTY_FORM,
      name: name ? `Follow up with ${name}` : '',
      assigned_to: String(this.auth.getUser()?.id ?? ''),
    };
    this.initial.set(values);
    this.payload.set(values);
    this.form().reset();
    this.target.set({ id: this.personId(), name });
  }

  protected close(): void {
    this.target.set(null);
  }

  /** A second press on the chosen day removes the due date. */
  protected pickDue(date: string): void {
    this.payload.update((p) => ({ ...p, due_at: p.due_at === date ? '' : date }));
  }

  protected async save(): Promise<void> {
    const target = this.target();
    if (!target || this.saving()) return;
    this.form().markAsTouched();
    if (this.form().invalid()) return;
    const { name, details, due_at, priority, assigned_to } = this.payload();
    this.saving.set(true);
    try {
      await this.tasks.add({
        name: name.trim(),
        details: details.trim() || undefined,
        due_at: due_at ? dateKeyToUtcDate(due_at) : undefined,
        priority,
        assigned_to: assigned_to || null,
        person_id: target.id,
      });
      this.tasks.triggerRefresh();
      const due = due_at ? `, ${dueLabel(due_at, this.dates).replace(/^Due/, 'due')}` : '';
      this.alerts.showSuccess(`Task created: "${name.trim()}"${due}.`);
      this.close();
      this.added.emit(target.id);
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'Could not create the task. Please try again.'));
    } finally {
      this.saving.set(false);
    }
  }
}

function fullName(user: Pick<IAuthUser, 'first_name' | 'last_name'>): string {
  return `${user.first_name} ${user.last_name ?? ''}`.trim();
}
