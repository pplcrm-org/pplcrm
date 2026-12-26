import { Injectable, computed, inject, signal } from '@angular/core';
import { form, validateStandardSchema } from '@angular/forms/signals';
import { AddTaskObj, type IAuthUser, type TaskBoardStatus } from '@common';
import { getUserErrorMessage } from '@frontend/services/api/user-message';
import { AlertService } from '@uxcommon/components/alerts/alert-service';

import { AuthService } from '../../../auth/auth-service';
import { UserService } from '../../../services/user.service';
import type { PickedPerson } from '../../../shared/components/person-picker/person-picker';
import { DateFormatService } from '../../../shared/services/date-format.service';
import { TeamsService } from '../../teams/services/teams-service';
import { dateKeyToUtcDate, dueLabel } from '../services/task-due-date';
import type { TASK_PRIORITIES } from '../services/task-filters';
import { TasksService } from '../services/tasks-service';

interface TaskDraftValues extends Record<string, unknown> {
  name: string;
  details: string;
  status: TaskBoardStatus;
  priority: (typeof TASK_PRIORITIES)[number];
  /** YYYY-MM-DD, or '' for no due date. */
  due_at: string;
  assigned_to: string;
  team_id: string;
}

/** What a new task starts with. The rest is empty, "To do" and "Medium". */
export type TaskStart = Partial<TaskDraftValues> & {
  person?: PickedPerson | null;
  /** The task starts assigned to the user. */
  mine?: boolean;
};

const EMPTY: TaskDraftValues = {
  name: '',
  details: '',
  status: 'todo',
  priority: 'medium',
  due_at: '',
  assigned_to: '',
  team_id: '',
};

/**
 * One new task that is being written: its values, and saving it. The New task page and the New task
 * window (a person's page, an email) each provide their own, and both show it with `pc-task-fields`.
 */
@Injectable()
export class TaskDraft {
  private readonly alerts = inject(AlertService);
  private readonly auth = inject(AuthService);
  private readonly dates = inject(DateFormatService);
  private readonly tasks = inject(TasksService);
  private readonly teamsSvc = inject(TeamsService);
  private readonly usersSvc = inject(UserService);

  public readonly payload = signal<TaskDraftValues>(EMPTY);
  public readonly form = form(this.payload, (p) => {
    validateStandardSchema(p, AddTaskObj);
  });
  /** The person the task is about. */
  public readonly person = signal<PickedPerson | null>(null);
  public readonly saving = signal(false);
  public readonly error = signal<string | null>(null);

  private readonly users = signal<IAuthUser[]>([]);
  public readonly teams = signal<{ id: string; name: string }[]>([]);
  /** Who the task can be assigned to. "Me" stands in while the list is not there. */
  public readonly userOptions = computed(() => {
    const options = this.users().map((user) => ({ id: String(user.id), name: fullName(user) }));
    const me = this.auth.getUser();
    if (me && !options.some(({ id }) => id === String(me.id))) options.unshift({ id: String(me.id), name: 'Me' });
    return options;
  });

  /** What the task started with, so that a change is known. */
  private readonly opened = signal<{ values: TaskDraftValues; personId: string | null }>({
    values: EMPTY,
    personId: null,
  });
  /** The changes the form itself does not know of, because they were not made in one of its fields. */
  public readonly changedOutsideForm = computed<string[]>(() => {
    const { values, personId } = this.opened();
    return [
      ...(this.payload().due_at === values.due_at || this.form.due_at().dirty() ? [] : ['due date']),
      ...((this.person()?.id ?? null) === personId ? [] : ['person']),
    ];
  });
  public readonly changed = computed(
    () =>
      JSON.stringify(this.payload()) !== JSON.stringify(this.opened().values) ||
      (this.person()?.id ?? null) !== this.opened().personId,
  );

  public begin({ person = null, mine = false, ...start }: TaskStart): void {
    const values = { ...EMPTY, ...(mine && { assigned_to: String(this.auth.getUser()?.id ?? '') }), ...start };
    this.payload.set(values);
    this.person.set(person);
    this.markUnchanged();
    this.error.set(null);
  }

  /** The person was read after the task was begun. It is not a change of the user. */
  public startWithPerson(person: PickedPerson): void {
    if (this.person()) return;
    this.person.set(person);
    this.opened.update((o) => ({ ...o, personId: person.id }));
  }

  public async loadChoices(): Promise<void> {
    try {
      const [users, teams] = await Promise.all([this.usersSvc.getUsers(), this.teamsSvc.getAll({ limit: 1000 })]);
      this.users.set(users ?? []);
      this.teams.set((teams?.rows ?? []).map((team) => ({ id: String(team['id']), name: String(team['name'] ?? '') })));
    } catch (err) {
      this.alerts.showError(
        getUserErrorMessage(err, 'We couldn’t load your teammates and teams. You can assign the task later.'),
      );
    }
  }

  /** Creates the task. Null when a field is wrong or the server refused; both are shown to the user. */
  public async save(): Promise<{ id: string } | null> {
    if (this.saving()) return null;
    this.form().markAsTouched();
    if (this.form().invalid()) return null;
    const { name, details, due_at, assigned_to, team_id, status, priority } = this.payload();
    this.saving.set(true);
    this.error.set(null);
    try {
      const created = await this.tasks.add({
        name: name.trim(),
        details: details.trim() || undefined,
        status,
        priority,
        due_at: due_at ? dateKeyToUtcDate(due_at) : undefined,
        assigned_to: assigned_to || null,
        team_id: team_id || null,
        person_id: this.person()?.id ?? null,
      });
      this.tasks.triggerRefresh();
      const due = due_at ? `, ${dueLabel(due_at, this.dates).replace(/^Due/, 'due')}` : '';
      this.alerts.showSuccess(`Task created: "${name.trim()}", ${this.ownerText()}${due}.`);
      this.markUnchanged();
      return { id: String(created?.id ?? '') };
    } catch (err) {
      const message = getUserErrorMessage(err, 'We couldn’t create the task. Try again.');
      this.error.set(message);
      this.alerts.showError(message);
      return null;
    } finally {
      this.saving.set(false);
    }
  }

  private markUnchanged(): void {
    this.form().reset();
    this.opened.set({ values: this.payload(), personId: this.person()?.id ?? null });
  }

  /** "assigned to Jane Smith", "assigned to the Canvass team" or "waiting for an owner". */
  private ownerText(): string {
    const { assigned_to, team_id } = this.payload();
    if (assigned_to) {
      const name = this.users().find((user) => String(user.id) === assigned_to);
      return `assigned to ${name ? fullName(name) : 'you'}`;
    }
    const team = this.teams().find(({ id }) => id === team_id);
    return team ? `assigned to the ${team.name} team` : 'waiting for an owner';
  }
}

function fullName(user: Pick<IAuthUser, 'first_name' | 'last_name'>): string {
  return `${user.first_name} ${user.last_name ?? ''}`.trim();
}
