import { toNamedOption, type NamedOption } from '../../../../shared/named-option';
import { Component, computed, inject, input, signal, viewChild } from '@angular/core';
import { form, FormField, validateStandardSchema } from '@angular/forms/signals';
import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ModalShell } from '@uxcommon/components/modal-shell/modal-shell';
import { RichTextEditor } from '@uxcommon/components/rich-text-editor/rich-text-editor';
import { createLoadingGate } from '@uxcommon/loading-gate';

import {
  AddTaskObj,
  TASK_BOARD_STATUSES,
  TASK_STATUS_LABELS,
  TaskBoardStatus,
  escapeHtml,
} from '../../../../../../../../libs/common/src';
import type { IAuthUser } from '../../../../../../../../libs/common/src/lib/auth';
import type { EmailType } from '../../../../../../../../libs/common/src/lib/models';
import { UserService } from '../../../../services/user.service';
import { TeamsService } from '../../../teams/services/teams-service';
import { TasksService } from '../../../tasks/services/tasks-service';
import { dateKeyToUtcDate, formatDueDate } from '../../../tasks/services/task-due-date';
import { DateFormatService } from '../../../../shared/services/date-format.service';
import { getUserErrorMessage } from '../../../../services/api/user-message';

@Component({
  selector: 'pc-email-create-task-dialog',
  imports: [FormField, Icon, ModalShell, RichTextEditor],
  templateUrl: './email-create-task-dialog.html',
})
export class EmailCreateTaskDialog {
  private readonly dates = inject(DateFormatService);
  private readonly alertSvc = inject(AlertService);
  private readonly tasksSvc = inject(TasksService);
  private readonly userService = inject(UserService);
  private readonly teamsSvc = inject(TeamsService);

  private readonly _loading = createLoadingGate();
  private readonly dlgRef = viewChild.required<ModalShell>('dlg');

  public readonly email = input.required<EmailType>();
  /** The person in the CRM who sent the email, if there is one. */
  public readonly person = input<{ id: string; first_name?: string | null; last_name?: string | null } | null>(null);

  /** The sender when the window was opened, and whether the task will be linked to them. */
  protected readonly sender = signal<{ id: string; name: string } | null>(null);
  protected readonly linkSender = signal(true);

  /** True while the window is open. The details editor exists only then. */
  protected readonly isOpen = signal(false);

  protected readonly users = signal<IAuthUser[]>([]);
  protected readonly teamsList = signal<NamedOption[]>([]);
  protected readonly submitting = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly isLoading = this._loading.visible;

  protected readonly priorities = ['low', 'medium', 'high', 'urgent'];
  protected readonly statuses = TASK_BOARD_STATUSES;
  protected readonly statusLabels = TASK_STATUS_LABELS;

  protected readonly payload = signal({
    name: '',
    details: '',
    status: 'todo' as TaskBoardStatus,
    priority: 'medium' as 'low' | 'medium' | 'high' | 'urgent',
    due_at: '',
    assigned_to: '',
    team_id: '',
  });

  protected readonly form = form(this.payload, (p) => {
    validateStandardSchema(p, AddTaskObj);
  });

  /** What the window was opened with. */
  private readonly initial = signal(this.payload());
  protected readonly changed = computed(
    () => JSON.stringify(this.payload()) !== JSON.stringify(this.initial()) || (!this.linkSender() && !!this.sender()),
  );

  public async open() {
    const em = this.email();
    const person = this.person();
    this.sender.set(
      person && {
        id: String(person.id),
        name: [person.first_name, person.last_name].filter(Boolean).join(' ') || em.from_email || 'the sender',
      },
    );
    this.linkSender.set(true);

    const date = em.date_sent ? new Date(em.date_sent) : new Date(em.updated_at);
    const datePart = `${this.dates.format(date, 'shortWeekday')}, ${this.dates.formatDateTime(date, 'compact')}`;
    // The sender controls the name, address and subject, and the task view renders details as
    // HTML (img, style and links survive its sanitizer), so every one of them is escaped here.
    const fromPart = em.from_name
      ? `${escapeHtml(em.from_name)} &lt;${escapeHtml(em.from_email ?? '')}&gt;`
      : escapeHtml(em.from_email ?? '');
    const subject = em.subject || '(no subject)';
    const safeSubject = escapeHtml(subject);
    const url = `/inbox?email=${encodeURIComponent(em.id)}`;
    const details =
      `<p><a href="${url}">View email thread: ${safeSubject}</a></p>` +
      `<p>From: ${fromPart}<br>Date: ${escapeHtml(datePart)}<br>Subject: ${safeSubject}</p>`;

    this.payload.set({
      // Prefill a sensible title so the task reads as a follow-up on this thread (§3).
      name: `Follow up: ${subject}`,
      details,
      status: 'todo',
      priority: 'medium',
      due_at: '',
      assigned_to: '',
      team_id: '',
    });
    this.initial.set(this.payload());
    this.error.set(null);

    if (!this.users().length || !this.teamsList().length) {
      using _ = this._loading.begin();
      try {
        const [us, ts] = await Promise.all([this.userService.getUsers(), this.teamsSvc.getAll({ limit: 1000 })]);
        this.users.set(us ?? []);
        this.teamsList.set((ts?.rows ?? []).map(toNamedOption));
      } catch {
        // non-critical; proceed without users/teams
      }
    }

    this.isOpen.set(true);
    this.dlgRef().show();
  }

  public close() {
    this.dlgRef().close();
  }

  protected async submit() {
    this.form().markAsTouched();
    if (this.form().invalid()) return;

    this.submitting.set(true);
    this.error.set(null);
    using _ = this._loading.begin();

    try {
      const raw = this.payload();
      const name = raw.name.trim();
      await this.tasksSvc.add({
        name,
        details: raw.details.trim() || undefined,
        status: raw.status,
        priority: raw.priority,
        due_at: raw.due_at ? dateKeyToUtcDate(raw.due_at) : undefined,
        assigned_to: raw.assigned_to || null,
        team_id: raw.team_id || null,
        person_id: (this.linkSender() && this.sender()?.id) || null,
      });
      this.tasksSvc.triggerRefresh();
      // Toast repeats all three facts the user chose: title, owner, and due date (§3).
      this.alertSvc.showSuccess(
        `Task “${name}” created: ${this.ownerFact(raw.assigned_to, raw.team_id)}, ${this.dueFact(raw.due_at)}.`,
      );
      this.close();
    } catch (err) {
      const msg = getUserErrorMessage(err, 'We couldn’t create the task. Try again.');
      this.error.set(msg);
      this.alertSvc.showError(msg);
    } finally {
      this.submitting.set(false);
    }
  }

  // "assigned to Jane Smith" / "assigned to the Canvass team" / "waiting for an owner".
  private ownerFact(assignedTo: string, teamId: string): string {
    if (assignedTo) {
      const user = this.users().find((u) => String(u.id) === String(assignedTo));
      const name = user ? [user.first_name, user.last_name].filter(Boolean).join(' ').trim() : '';
      if (name) return `assigned to ${name}`;
    }
    if (teamId) {
      const team = this.teamsList().find((t) => t.id === String(teamId));
      const teamName = team?.name;
      if (teamName) return `assigned to the ${teamName} team`;
    }
    return 'waiting for an owner';
  }

  // "due May 3, 2026" / "no due date".
  private dueFact(dueAt: string): string {
    const date = formatDueDate(dueAt, this.dates);
    return date ? `due ${date}` : 'no due date';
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
