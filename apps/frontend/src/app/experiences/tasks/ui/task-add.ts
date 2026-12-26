import { toNamedOption, type NamedOption } from '../../../shared/named-option';
import { Component, ElementRef, OnInit, computed, inject, signal } from '@angular/core';
import { form, FormField, validateStandardSchema } from '@angular/forms/signals';
import { ActivatedRoute, Router } from '@angular/router';
import {
  IAuthUser,
  AddTaskObj,
  TASK_BOARD_STATUSES,
  TASK_STATUSES,
  TASK_STATUS_LABELS,
} from '../../../../../../../libs/common/src';
import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { FormActions } from '@uxcommon/components/form-actions/form-actions';

import { UserService } from '../../../services/user.service';
import { TasksService } from '../services/tasks-service';
import { DUE_QUICK_PICKS, dateKeyInDays, dateKeyToUtcDate, dueDateKey, dueLabel } from '../services/task-due-date';
import { PersonsService } from '../../persons/services/persons-service';
import { DateFormatService } from '../../../shared/services/date-format.service';
import {
  PersonPicker,
  type PickedPerson,
  toPickedPerson,
} from '../../../shared/components/person-picker/person-picker';
import { TeamsService } from '../../teams/services/teams-service';
import { getUserErrorMessage } from '@frontend/services/api/user-message';
import { focusFirstInvalidField } from '@frontend/services/focus-first-invalid-field';
import { injectUnsavedChanges } from '@frontend/services/unsaved-changes-guard';

@Component({
  selector: 'pc-task-add',
  imports: [FormField, Icon, FormActions, PersonPicker],
  templateUrl: './task-add.html',
})
export class TaskAddComponent implements OnInit {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly alertSvc = inject(AlertService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly tasks = inject(TasksService);
  private readonly userService = inject(UserService);
  private readonly teams = inject(TeamsService);
  private readonly persons = inject(PersonsService);
  private readonly dates = inject(DateFormatService);

  private _loading = createLoadingGate();

  protected readonly error = signal<string | null>(null);
  protected readonly submitting = signal(false);
  protected readonly isLoading = this._loading.visible;

  protected readonly users = signal<IAuthUser[]>([]);
  protected readonly teamsList = signal<NamedOption[]>([]);

  // Autocomplete lists for priority and (advanced) status
  protected readonly priorities = ['low', 'medium', 'high', 'urgent'];
  protected readonly statuses = TASK_BOARD_STATUSES;
  protected readonly statusLabels = TASK_STATUS_LABELS;

  protected readonly picks = DUE_QUICK_PICKS;
  protected readonly dateIn = dateKeyInDays;

  /** The person the task is about. */
  protected readonly person = signal<PickedPerson | null>(null);
  /** The due date and the person this page opened with, so that a change of them is known. */
  private readonly opened = signal<{ due: string; personId: string | null }>({ due: '', personId: null });

  protected readonly payload = signal({
    name: '',
    details: '',
    status: 'todo' as (typeof TASK_STATUSES)[number],
    priority: 'medium' as 'low' | 'medium' | 'high' | 'urgent',
    due_at: '',
    assigned_to: '',
    team_id: '',
  });

  protected readonly form = form(this.payload, (p) => {
    validateStandardSchema(p, AddTaskObj);
  });

  /** Asks before this page, or the tab, is left with a task half written. */
  private readonly unsavedChanges = injectUnsavedChanges(
    this.form,
    this.payload,
    // Neither is a field of the form, so the form does not know that they changed.
    computed(() => [
      ...(this.payload().due_at === this.opened().due ? [] : ['due date']),
      ...((this.person()?.id ?? null) === this.opened().personId ? [] : ['person']),
    ]),
  );

  public ngOnInit(): void {
    void this.loadOnInit();
    void this.loadPersonInAddress();
  }

  /** `/tasks/add?person_id=…` starts a task about that person. */
  private async loadPersonInAddress(): Promise<void> {
    const id = this.route.snapshot.queryParamMap.get('person_id');
    if (!id) return;
    try {
      const row = await this.persons.getById(id, { skipErrorHandler: true });
      if (!row || this.person()) return;
      this.person.set(toPickedPerson({ ...row, id }));
      this.opened.update((o) => ({ ...o, personId: id }));
    } catch (err) {
      this.alertSvc.showError(
        getUserErrorMessage(err, 'We couldn’t load the person this task is about. Search for them below.'),
      );
    }
  }

  private async loadOnInit(): Promise<void> {
    using _ = this._loading.begin();
    try {
      const [us, ts] = await Promise.all([this.userService.getUsers(), this.teams.getAll({ limit: 1000 })]);
      this.users.set(us || []);
      this.teamsList.set((ts?.rows ?? []).map(toNamedOption));

      const queryTeamId = this.route.snapshot.queryParamMap.get('team_id');
      if (queryTeamId) {
        this.payload.update((p) => ({
          ...p,
          team_id: queryTeamId,
        }));
      }

      const state = window.history.state;
      if (state && state.cloneData) {
        const data = state.cloneData;
        this.payload.set({
          name: data.name ? `${data.name} (Copy)` : '',
          details: data.details || '',
          status: data.status || 'todo',
          priority: data.priority || 'medium',
          due_at: dueDateKey(data.due_at),
          assigned_to: data.assigned_to ? String(data.assigned_to) : '',
          team_id: data.team_id ? String(data.team_id) : '',
        });
        this.opened.update((o) => ({ ...o, due: dueDateKey(data.due_at) }));
      }
    } catch (err) {
      this.alertSvc.showError(
        getUserErrorMessage(err, 'We couldn’t load teammates and teams. Refresh the page to try again.'),
      );
    }
  }

  public canDeactivate(): Promise<boolean> {
    return this.unsavedChanges.confirmDiscardIfDirty(this.payload().name || 'this new task', () =>
      // A no-op `done`: the router is already leaving, so the save must not navigate as well.
      this.submit(() => undefined),
    );
  }

  protected cancel() {
    void this.router.navigate(['../'], { relativeTo: this.route });
  }

  /** A second press on the chosen day removes the due date. */
  protected pickDue(date: string): void {
    this.setDue(this.payload().due_at === date ? '' : date);
  }

  protected setDue(date: string): void {
    this.payload.update((p) => ({ ...p, due_at: date }));
  }

  /** @returns whether the task was created. */
  protected async submit(done?: (() => void) | Event): Promise<boolean> {
    if (done instanceof Event) {
      done.preventDefault();
    }
    if (this.submitting()) return false;

    this.form().markAsTouched();
    if (this.form().invalid()) {
      focusFirstInvalidField(this.host.nativeElement);
      return false;
    }

    this.submitting.set(true);
    this.error.set(null);
    using _ = this._loading.begin();

    try {
      const taskData = this.toPayload();
      const created = await this.tasks.add(taskData);
      this.tasks.triggerRefresh();
      this.alertSvc.showSuccess(this.createdToastMessage(taskData));
      // Saved, so leaving must not ask.
      this.form().reset();
      this.opened.set({ due: this.payload().due_at, personId: this.person()?.id ?? null });
      if (typeof done === 'function') {
        done();
      } else {
        // New card lands in To do with a flash (spec §4) — the list picks this up on init.
        await this.router.navigate(['../'], { relativeTo: this.route, state: { flashId: created?.id } });
      }
      return true;
    } catch (err) {
      const msg = getUserErrorMessage(err, 'We couldn’t create the task. Try again.');
      this.error.set(msg);
      this.alertSvc.showError(msg);
      return false;
    } finally {
      this.submitting.set(false);
    }
  }

  /** "Task created — "{title}" assigned to {name} / waiting for an owner, due today." (spec §4) */
  private createdToastMessage(taskData: ReturnType<typeof this.toPayload>): string {
    const assigneePart = taskData.assigned_to
      ? `assigned to ${this.userName(taskData.assigned_to)}`
      : 'waiting for an owner';
    const duePart = taskData.due_at ? `, ${dueLabel(taskData.due_at, this.dates).replace(/^Due/, 'due')}` : '';
    return `Task created: "${taskData.name}" ${assigneePart}${duePart}.`;
  }

  private userName(id: string): string {
    const u = this.users().find((x) => String(x.id) === id);
    return u ? `${u.first_name} ${u.last_name || ''}`.trim() : 'them';
  }

  private toPayload() {
    const raw = this.payload();
    return {
      name: raw.name.trim(),
      details: raw.details.trim() || undefined,
      status: raw.status,
      priority: raw.priority,
      due_at: raw.due_at ? dateKeyToUtcDate(raw.due_at) : undefined,
      assigned_to: raw.assigned_to ? String(raw.assigned_to) : null,
      team_id: raw.team_id ? String(raw.team_id) : null,
      person_id: this.person()?.id ?? null,
    };
  }

  protected toTitleCase(s: string): string {
    if (!s) return '';
    return s
      .replace(/[_-]+/g, ' ')
      .split(' ')
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
      .join(' ');
  }
}
