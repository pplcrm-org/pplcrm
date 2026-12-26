import { SlicePipe } from '@angular/common';
import {
  Component,
  CUSTOM_ELEMENTS_SCHEMA,
  DestroyRef,
  WritableSignal,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { CdkDrag, CdkDragHandle, CdkDragPlaceholder, CdkDropList } from '@angular/cdk/drag-drop';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { createLoadingGate, type loadingGate } from '@uxcommon/loading-gate';
import { createRequestGuard } from '@uxcommon/request-guard';
import { Router, RouterModule } from '@angular/router';
import {
  IAuthUser,
  TASK_BOARD_STATUSES,
  TASK_STATUS_LABELS,
  isSafeRedirectUrl,
  isTaskStatus,
} from '../../../../../../../libs/common/src';
import { TasksService, type TaskPatch } from '@experiences/tasks/services/tasks-service';
import { type DueDateValue, dueDateKey } from '@experiences/tasks/services/task-due-date';
import { TeamsService } from '../../teams/services/teams-service';

import type { RouterOutputs } from '../../../services/api/trpc-types';
import { AuthService } from '../../../auth/auth-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { taskDetailsHtml } from '@common';
import { confirmDiscard, joinWithAnd, warnBeforeTabCloses } from '../../../services/unsaved-changes-guard';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { PcBreadcrumb } from '@uxcommon/components/breadcrumbs/breadcrumbs';
import { DetailLayout } from '@uxcommon/components/detail-layout/detail-layout';
import { injectRecordNavigation } from '@frontend/services/record-navigation.service';
import { Icon } from '@icons/icon';
import { SanitizeHtmlPipe } from '@uxcommon/pipes/sanitize-html.pipe';
import { RichTextEditor } from '@uxcommon/components/rich-text-editor/rich-text-editor';
import { MentionifyPipe } from '@uxcommon/pipes/mention.pipe';
import { TimeAgoPipe } from '@uxcommon/pipes/timeago.pipe';
import { MentionController, userDisplay } from '@uxcommon/mentions/mention-controller';
import { RecordActivities } from '@experiences/activity/ui/record-activities/record-activities';
import { UserService } from '../../../services/user.service';

import { UserAvatarComponent } from '@uxcommon/components/user-avatar/user-avatar';
import { getServerErrorCode, getUserErrorMessage, loadFailureReason } from '@frontend/services/api/user-message';
import { type ItemMove, createOrderSaver } from '@frontend/shared/components/move-buttons/item-move';
import { MoveButtons } from '@frontend/shared/components/move-buttons/move-buttons';
import { CAN_WRITE, CanWriteDirective, ReadOnlyDirective, WriteFieldsDirective } from '@uxcommon/write-access';
import { MOD_KEY_WORD } from '../../../shared/platform-keys';
import { TaskPriorityBadge } from './task-priority-badge';
import { PcDatePipe } from '../../../shared/pipes/pc-date.pipe';
import { PcDateTimePipe } from '../../../shared/pipes/pc-date-time.pipe';
import { PcDayPipe } from '../../../shared/pipes/pc-day.pipe';
import { DateFormatService } from '../../../shared/services/date-format.service';
import { RecordColumns } from '@uxcommon/components/record-columns/record-columns';
import { Section } from '@uxcommon/components/section/section';
import { SystemMetadata } from '@uxcommon/components/system-metadata/system-metadata';

/** The task as shown. A due date just picked is still the picker's text, not yet a Date from the server. */
type TaskDetail = Omit<NonNullable<RouterOutputs['tasks']['getById']>, 'due_at' | 'details'> & {
  due_at: DueDateValue;
  details?: string | null;
};
type TaskComment = RouterOutputs['tasks']['getComments'][number];
type TaskAttachment = RouterOutputs['tasks']['getAttachments'][number];
type TaskSubtask = RouterOutputs['tasks']['getSubtasks'][number];

const TASK_PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const;

function isTaskPriority(value: string): value is (typeof TASK_PRIORITIES)[number] {
  return TASK_PRIORITIES.some((priority) => priority === value);
}

/** This page shows every failure itself, so the shared request code must not show it as well. */
const QUIET = { context: { skipErrorHandler: true } };

const LOAD_FAILED_TEXT = 'We couldn’t load this task.';

/** One of the lists below the task. It is read apart from the task and has its own Try again. */
interface TaskPart {
  gate: loadingGate;
  /** What to say while the list could not be read and none of it is on screen. */
  failure: WritableSignal<string>;
}

function createTaskPart(): TaskPart {
  return { gate: createLoadingGate(), failure: signal('') };
}

/** "example.org" for a web address; '' when it is not one that can be opened. */
function siteName(url: string): string {
  return isSafeRedirectUrl(url) ? new URL(url).hostname.replace(/^www\./, '') : '';
}

@Component({
  selector: 'pc-task-view',
  imports: [
    SystemMetadata,
    Section,
    RecordColumns,
    WriteFieldsDirective,
    ReadOnlyDirective,
    CanWriteDirective,
    SlicePipe,
    DetailLayout,
    RouterModule,
    RichTextEditor,
    Icon,
    SanitizeHtmlPipe,
    MentionifyPipe,
    TimeAgoPipe,
    RecordActivities,
    UserAvatarComponent,
    CdkDropList,
    CdkDrag,
    CdkDragHandle,
    CdkDragPlaceholder,
    MoveButtons,
    LoadFailed,
    TaskPriorityBadge,
    PcDatePipe,
    PcDateTimePipe,
    PcDayPipe,
  ],
  templateUrl: './task-view.html',
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
})
export class TaskView {
  private readonly dates = inject(DateFormatService);
  /** For `timeAgo`, which writes a date once a week has passed. */
  protected readonly writeDate = (date: Date): string => this.dates.format(date, 'compact');
  /** False for a Viewer, who sees the values but may not change them. */
  protected readonly canWrite = inject(CAN_WRITE);
  readonly id = input.required<string>();

  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly tasks = inject(TasksService);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly alertSvc = inject(AlertService);
  private readonly teams = inject(TeamsService);
  private readonly userService = inject(UserService);

  /** Comment-box hint, worded for the platform the browser reports (the handler takes either). */
  protected readonly submitComboHint = `${MOD_KEY_WORD}+Enter`;

  protected readonly task = signal<TaskDetail | null>(null);

  /** The task on screen. While the next one loads, `id()` already names that next one. */
  protected readonly recordId = computed<string | null>(() => {
    const record = this.task();
    return record?.id == null ? null : String(record.id);
  });
  protected readonly comments = signal<TaskComment[]>([]);
  protected readonly attachments = signal<TaskAttachment[]>([]);
  protected readonly subtasks = signal<TaskSubtask[]>([]);
  private readonly saveSubtaskOrder = createOrderSaver(this.subtasks);
  protected readonly _loading = createLoadingGate();
  private readonly _requestGuard = createRequestGuard(inject(DestroyRef));
  /** What to say when the task itself could not be read. */
  protected readonly loadFailedText = signal(LOAD_FAILED_TEXT);
  protected readonly subtasksPart = createTaskPart();
  protected readonly commentsPart = createTaskPart();
  protected readonly linksPart = createTaskPart();
  protected readonly isLoading = this._loading.visible;
  protected readonly users = signal<IAuthUser[]>([]);
  protected readonly assignedTo = signal<string>('');
  protected readonly teamsList = signal<{ id: string; name: string }[]>([]);
  protected readonly teamId = signal<string>('');

  /** "N of M filtered" pager + J/K keys when the grid handed off a filtered set. */
  protected readonly recordNav = injectRecordNavigation('task', this.id);

  /** Entity noun while loading; the record's real name once loaded. */
  protected readonly pageTitle = computed(() => {
    const task = this.task();
    if (!task) return 'Task';
    return task.name || '(No name)';
  });

  protected readonly crumbs = computed<PcBreadcrumb[]>(() => [
    { label: 'Tasks', route: '/tasks' },
    { label: this.pageTitle() },
  ]);

  // Form Fields & Inline Editing State
  protected isEditingDetails = signal(false);
  protected isEditingDueDate = signal(false);
  protected tempDetails = signal('');
  protected readonly isSavingDetails = signal(false);
  /** The description as HTML. It is stored as plain text when it was not written in the editor of this page. */
  protected readonly detailsHtml = computed(() => taskDetailsHtml(this.task()?.details));

  protected readonly defaultDetails = '<p class="text-base-content/50">No description yet. Click here to add one.</p>';
  private readonly activityHistory = viewChild<RecordActivities>('activityHistory');

  private refreshActivities() {
    const component = this.activityHistory();
    if (component) {
      void component.loadActivities();
    }
  }

  protected newComment = signal('');
  protected attName = signal('');
  protected attUrl = signal('');
  /** The person has finished typing the address, or tried to add the link, so a mistake in it is shown. */
  protected readonly linkChecked = signal(false);
  protected readonly linkError = computed(() =>
    this.linkChecked() && !isSafeRedirectUrl(this.attUrl().trim())
      ? 'Enter an address that starts with http:// or https://.'
      : '',
  );
  protected subtaskName = signal('');

  // Expand / collapse sections
  protected showComments = signal(true);
  protected showSubtasks = signal(true);
  protected showAttachments = signal(true);

  // Autocomplete mentions (shared controller)
  private readonly taskComposer = viewChild<{ nativeElement: HTMLTextAreaElement }>('taskComposer');
  public mc = new MentionController(() => this.users());

  // Priority classes and options for display/inputs
  protected readonly priorities = TASK_PRIORITIES;
  protected readonly statuses = TASK_BOARD_STATUSES;
  protected readonly statusLabels = TASK_STATUS_LABELS;

  /** What was typed for this task and is not stored, in words the user reads. */
  private readonly unsavedText = computed(() => {
    const parts: string[] = [];
    if (this.isEditingDetails() && this.tempDetails() !== this.detailsHtml()) parts.push('description');
    if (this.newComment().trim()) parts.push('comment');
    if (this.subtaskName().trim()) parts.push('subtask');
    if (this.attName().trim() || this.attUrl().trim()) parts.push('link');
    return parts;
  });

  /**
   * Route-level leave check (unsavedChangesGuard). The router also asks it before it shows another
   * task on this same page: the next and previous buttons and keys, and any link to a task.
   */
  public canDeactivate(): boolean | Promise<boolean> {
    const parts = this.unsavedText();
    if (parts.length === 0) return true;
    return confirmDiscard(this.dialogs, `The ${joinWithAnd(parts)} you typed for ${this.pageTitle()} will be lost.`);
  }

  constructor() {
    warnBeforeTabCloses(() => this.unsavedText().length > 0);
    // Track id() so record navigation (prev/next reuses this component) reloads the task.
    effect(() => {
      const currentId = this.id();
      untracked(() => {
        this.discardTypedText();
        void this.load(currentId);
      });
    });
  }

  /**
   * An editor left open on the previous task must not save its text onto the next one, nor may a
   * comment, subtask or link typed for the previous task be added to the next one.
   */
  private discardTypedText(): void {
    this.isEditingDetails.set(false);
    this.isEditingDueDate.set(false);
    this.newComment.set('');
    this.subtaskName.set('');
    this.attName.set('');
    this.attUrl.set('');
    this.linkChecked.set(false);
    this.mc.updateFromInput('', 0);
  }

  /** Put another task on screen, or none, without anything that belongs to the one shown until now. */
  private replaceTask(next: TaskDetail | null): void {
    // The previous task stays on screen while the next one loads, so text can be typed for it until now.
    this.discardTypedText();
    this.comments.set([]);
    this.attachments.set([]);
    this.subtasks.set([]);
    this.task.set(next);
  }

  // Load task and its children
  protected async load(id: string): Promise<void> {
    const isCurrent = this._requestGuard.begin();
    const end = this._loading.begin();
    try {
      // Users and teams are workspace-wide reference data, and record navigation (prev/next)
      // reuses this component instance — so they are fetched once and kept, not refetched on
      // every task the user walks to. (A workspace with zero teams re-asks each time; harmless.)
      const [t, us, ts] = await Promise.all([
        this.tasks.getById(id),
        this.users().length > 0 ? null : this.userService.getUsers(QUIET.context),
        this.teamsList().length > 0 ? null : this.teams.getAll({ limit: 1000 }, QUIET.context),
      ]);
      if (!isCurrent()) return; // superseded — do not land stale data
      if (!t) {
        this.replaceTask(null); // the page then says that it may have been deleted
        return;
      }
      if (this.recordId() === id) this.task.set(t);
      else this.replaceTask(t);
      if (us) this.users.set(us);
      if (ts) this.teamsList.set(ts.rows.map((team) => ({ id: String(team['id']), name: String(team['name'] ?? '') })));
      this.assignedTo.set(t.assigned_to ?? '');
      this.teamId.set(t.team_id ?? '');
    } catch (err) {
      if (!isCurrent()) return;
      // The address already names this task, so the previous one must not stay on screen.
      if (this.recordId() !== id) this.replaceTask(null);
      if (getServerErrorCode(err) !== 'NOT_FOUND') this._loading.fail(loadFailureReason(err));
      this.loadFailedText.set(getUserErrorMessage(err, LOAD_FAILED_TEXT));
      if (this.task()) {
        this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t load the task. Refresh the page to try again.'));
      }
      return;
    } finally {
      end();
    }
    await Promise.all([this.loadComments(), this.loadAttachments(), this.loadSubtasks()]);
  }

  protected loadComments(): Promise<void> {
    return this.loadPart(this.commentsPart, this.comments, 'comments', (id) =>
      this.tasks.api.tasks.getComments.query(id, QUIET),
    );
  }

  protected loadAttachments(): Promise<void> {
    return this.loadPart(this.linksPart, this.attachments, 'links', (id) =>
      this.tasks.api.tasks.getAttachments.query(id, QUIET),
    );
  }

  protected loadSubtasks(): Promise<void> {
    return this.loadPart(this.subtasksPart, this.subtasks, 'subtasks', (id) =>
      this.tasks.api.tasks.getSubtasks.query(id, QUIET),
    );
  }

  /**
   * Read one list of the task on screen. Never rejects: a list that cannot be read says so in its own place,
   * and neither the task nor a change that was just saved is reported as failed. An answer that arrives when
   * another task is on screen is dropped.
   */
  private async loadPart<T>(
    part: TaskPart,
    rows: WritableSignal<T[]>,
    what: string,
    query: (id: string) => Promise<T[]>,
  ): Promise<void> {
    const id = this.recordId();
    if (!id) return;
    const end = part.gate.begin();
    try {
      const list = await query(id);
      if (this.recordId() === id) rows.set(list);
    } catch (err) {
      if (this.recordId() !== id) return;
      part.gate.fail(loadFailureReason(err));
      part.failure.set(getUserErrorMessage(err, `We couldn’t load the ${what}.`));
      if (rows().length) {
        // Not the reason: right after a save, "try again" would read as if the save had failed.
        this.alertSvc.showError(`We couldn’t refresh the ${what}. Refresh the page to see the latest.`);
      }
    } finally {
      end();
    }
  }

  protected asDate(v: DueDateValue): Date | null {
    return v ? new Date(v) : null;
  }

  protected dateOnly(v: DueDateValue): string {
    return dueDateKey(v);
  }

  /** Save a change to this task. Resolves false, after showing the error, when it was not saved. */
  protected async update(patch: TaskPatch): Promise<boolean> {
    const id = this.recordId();
    if (!id) return false;
    try {
      await this.tasks.update(id, patch);
      this.tasks.triggerRefresh();
      // The person may have moved to another task while this was saving; leave that one alone.
      if (this.recordId() !== id) return true;
      this.task.update((t) => t && { ...t, ...patch });
      if ('assigned_to' in patch) this.assignedTo.set(patch.assigned_to ?? '');
      if ('team_id' in patch) this.teamId.set(patch.team_id ?? '');
      this.alertSvc.showSuccess('Saved');
      this.refreshActivities();
      return true;
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t update the task. Try again.'));
      return false;
    }
  }

  /**
   * Save the choice made in a dropdown or the calendar. If it was not saved, the control goes back
   * to `savedValue()`, so it never shows a choice the task does not have.
   */
  private async updateFromControl(
    control: { value: string } | null | undefined,
    patch: TaskPatch,
    savedValue: () => string,
  ): Promise<void> {
    const id = this.recordId();
    const saved = await this.update(patch);
    if (!saved && control && this.recordId() === id) control.value = savedValue();
  }

  protected onTeamChange(event: Event) {
    const control = event.target as HTMLSelectElement;
    void this.updateFromControl(control, { team_id: control.value || null }, () => this.teamId());
  }

  /** Take the task off the person's page. The person and the task both stay. */
  protected async removePerson(): Promise<void> {
    await this.update({ person_id: null });
  }

  /** Rename via prompt dialog — the header owns the title, so there is no in-body name field. */
  protected async renameTask() {
    const id = this.recordId();
    if (!id) return;
    let message = 'Enter a new name for this task.';
    let draft: string = this.task()?.name || '';
    // The dialog closes as soon as it is confirmed, so a failed save opens it again with the typed name.
    while (this.recordId() === id) {
      const name = await this.dialogs.prompt({
        title: 'Rename task',
        message,
        defaultValue: draft,
        inputPlaceholder: 'Task name',
        confirmText: 'Rename',
      });
      const nextName = name?.trim();
      if (!nextName || nextName === this.task()?.name || this.recordId() !== id) return;
      if (await this.update({ name: nextName })) return;
      draft = nextName;
      message = 'The new name was not saved. Try again, or cancel to keep the old name.';
    }
  }

  // Inline details (rich-text description) editing trigger & save
  protected startEditingDetails() {
    this.tempDetails.set(this.detailsHtml());
    this.isEditingDetails.set(true);
  }

  protected async saveDetails() {
    if (this.isSavingDetails()) return;
    const id = this.recordId();
    const details = this.tempDetails();
    this.isSavingDetails.set(true);
    try {
      const saved = await this.update({ details });
      // Keep the editor, and the text in it, until the text is stored: also what was typed during this save.
      if (saved && this.recordId() === id && this.tempDetails() === details) this.isEditingDetails.set(false);
    } finally {
      this.isSavingDetails.set(false);
    }
  }

  protected cancelEditingDetails() {
    this.isEditingDetails.set(false);
  }

  /** The add actions on their way. The buttons are not disabled at once, so a double click added twice. */
  private readonly adding = new Set<'subtask' | 'comment' | 'attachment'>();

  /** Empty a text box after its text was saved, unless something else was typed in it meanwhile. */
  private clearIfUnchanged(box: WritableSignal<string>, saved: string): void {
    if (box() === saved) box.set('');
  }

  // Subtask Actions
  protected async addSubtask() {
    const id = this.recordId();
    const typed = this.subtaskName();
    const name = typed.trim();
    if (!id || !name || this.adding.has('subtask')) return;
    this.adding.add('subtask');
    const end = this._loading.begin();
    try {
      await this.tasks.api.tasks.addSubtask.mutate({ task_id: id, name }, QUIET);
      // The person may have moved to another task while this was saving; leave that one alone.
      if (this.recordId() !== id) return;
      this.clearIfUnchanged(this.subtaskName, typed);
      await this.loadSubtasks();
      this.refreshActivities();
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t add the subtask. Try again.'));
    } finally {
      this.adding.delete('subtask');
      end();
    }
  }

  /**
   * Reorders the subtasks, by drag or by the Move up and Move down buttons. The list changes at once and
   * the full new order is saved in one transaction; a failure puts the last saved order back.
   */
  protected async onSubtaskDrop(move: ItemMove): Promise<void> {
    const id = this.recordId();
    if (!id) return;
    try {
      const saved = await this.saveSubtaskOrder(move, (subtasks) =>
        this.tasks.reorderSubtasks(
          id,
          subtasks.map((s) => String(s.id)),
        ),
      );
      if (saved) this.refreshActivities();
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t reorder the subtasks. Try again.'));
    }
  }

  protected async toggleSubtask(s: TaskSubtask, checkbox: { checked: boolean }) {
    const isDone = checkbox.checked;
    const end = this._loading.begin();
    try {
      await this.tasks.api.tasks.updateSubtask.mutate(
        { id: String(s.id), data: { status: isDone ? 'done' : 'todo' } },
        QUIET,
      );
    } catch (err) {
      checkbox.checked = !isDone;
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t update the subtask. Try again.'));
      return;
    } finally {
      end();
    }
    // Shown at once, so that the change stays on screen also when the list cannot be read again.
    const status = isDone ? 'done' : 'todo';
    this.subtasks.update((list) => list.map((row) => (row.id === s.id ? { ...row, status } : row)));
    this.refreshActivities();
    await this.loadSubtasks();
  }

  // Comment Actions
  protected async addComment() {
    const id = this.recordId();
    const typed = this.newComment();
    const plain = typed.trim();
    if (!id || !plain || this.adding.has('comment')) return;
    this.adding.add('comment');
    const end = this._loading.begin();
    try {
      await this.tasks.api.tasks.addComment.mutate({ task_id: id, comment: plain }, QUIET);
      if (this.recordId() !== id) return;
      this.clearIfUnchanged(this.newComment, typed);
      await this.loadComments();
      this.refreshActivities();
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t add the comment. Try again.'));
    } finally {
      this.adding.delete('comment');
      end();
    }
  }

  // Links. The server stores them as attachments that have an address and no file.
  protected async addAttachment() {
    const id = this.recordId();
    const typedName = this.attName();
    const typedUrl = this.attUrl();
    const url = typedUrl.trim();
    if (!id || this.adding.has('attachment')) return;
    this.linkChecked.set(true);
    if (this.linkError()) return;
    // Without a name the site's own name is used.
    const name = typedName.trim() || siteName(url);
    this.adding.add('attachment');
    const end = this._loading.begin();
    try {
      await this.tasks.api.tasks.addAttachment.mutate({ task_id: id, filename: name, url }, QUIET);
      if (this.recordId() !== id) return;
      this.clearIfUnchanged(this.attName, typedName);
      this.clearIfUnchanged(this.attUrl, typedUrl);
      if (!this.attUrl()) this.linkChecked.set(false);
      await this.loadAttachments();
      this.refreshActivities();
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t add the link. Try again.'));
    } finally {
      this.adding.delete('attachment');
      end();
    }
  }

  /** The address of a stored link, when it is one that can be opened. Older entries can have none. */
  protected linkUrl(row: { url?: string | null }): string | null {
    return row.url && siteName(row.url) ? row.url : null;
  }

  protected readonly siteName = siteName;

  // Status and Priority Dropdown Handlers
  protected onStatusChange(event: Event) {
    const control = event.target as HTMLSelectElement;
    if (!isTaskStatus(control.value)) return;
    void this.updateFromControl(control, { status: control.value }, () => this.task()?.status || 'todo');
  }

  protected onPriorityChange(event: Event) {
    const control = event.target as HTMLSelectElement;
    if (!isTaskPriority(control.value)) return;
    void this.updateFromControl(control, { priority: control.value }, () => this.task()?.priority || 'medium');
  }

  protected onDueDateChange(event: Event) {
    const calendar = event.target as (EventTarget & { value: string }) | null;
    void this.updateFromControl(calendar, { due_at: this.calendarDate(calendar?.value) }, () =>
      this.dateOnly(this.task()?.due_at),
    );
  }

  protected async removeDueDate(): Promise<void> {
    const id = this.recordId();
    const saved = await this.update({ due_at: null });
    if (saved && this.recordId() === id) this.isEditingDueDate.set(false);
  }

  protected onAssignedChange(event: Event) {
    const control = event.target as HTMLSelectElement;
    void this.updateFromControl(control, { assigned_to: control.value || null }, () => this.assignedTo());
  }

  protected assignToMe() {
    const me = this.auth.getUser();
    if (!me?.id) return;
    void this.update({ assigned_to: me.id });
  }

  protected isArchived() {
    return (this.task()?.status || '') === 'archived';
  }

  protected async archiveTask() {
    await this.update({ status: 'archived' });
  }

  protected async unarchiveTask() {
    await this.update({ status: 'todo' });
  }

  protected async deleteTask() {
    // Read before the question: the page can move to another task while it is open.
    const id = this.recordId();
    if (!id) return;
    const confirmed = await this.dialogs.confirm({
      title: this.task()?.name ? `Delete “${this.task()?.name}”?` : 'Delete this task?',
      message: 'You can’t undo this.',
      variant: 'danger',
      confirmText: 'Delete',
    });

    if (confirmed) {
      const end = this._loading.begin();
      try {
        const deleted = await this.tasks.delete(id);
        if (deleted) {
          this.tasks.triggerRefresh();
          this.alertSvc.showSuccess('Task deleted.');
          // Text typed for the deleted task can no longer be saved, so leaving must not ask about it.
          if (this.recordId() === id) this.discardTypedText();
          void this.router.navigate(['/tasks']);
        } else {
          this.alertSvc.showError('We couldn’t delete this task.');
        }
      } catch (err) {
        this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t delete this task.'));
      } finally {
        end();
      }
    }
  }

  // User display name helpers
  protected userName(id: string | null | undefined): string {
    if (!id) return 'Unknown';
    const uid = String(id);
    const u = this.users().find((x) => String(x.id) === uid);
    return u ? `${u.first_name} ${u.last_name || ''}`.trim() : 'Unknown';
  }

  protected userAvatar(id: string | null | undefined): string | null {
    if (!id) return null;
    const uid = String(id);
    const u = this.users().find((x) => String(x.id) === uid);
    return u ? this.userService.resolveAvatarUrl(u.avatar_url) : null;
  }

  protected myUserId(): string | null {
    return this.auth.getUser()?.id ?? null;
  }

  // Mention autocomplete text area inputs
  protected onComposerInput(ev: Event) {
    const el = ev.target as HTMLTextAreaElement;
    this.newComment.set(el.value);
    const caret = el.selectionStart ?? this.newComment().length;
    this.mc.updateFromInput(this.newComment(), caret);
  }

  protected onComposerClick(ev: Event) {
    const el = ev.target as HTMLTextAreaElement;
    const caret = el.selectionStart ?? 0;
    this.mc.updateFromInput(this.newComment(), caret);
  }

  protected onComposerKeydown(ev: KeyboardEvent) {
    if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) {
      ev.preventDefault();
      ev.stopPropagation();
      void this.addComment();
      return;
    }
    this.mc.handleKeydown(ev, (u) => this.selectMention(u));
  }

  protected selectMention(u: IAuthUser, ev?: Event) {
    ev?.preventDefault();
    const res = this.mc.select(u, this.newComment());
    this.newComment.set(res.text);
    const el = this.taskComposer()?.nativeElement as HTMLTextAreaElement | undefined;
    setTimeout(() => {
      if (el) {
        el.focus();
        el.setSelectionRange(res.caret, res.caret);
      }
    });
  }

  protected userDisplay = userDisplay;

  /** The picked day as YYYY-MM-DD; null when there is none. */
  private calendarDate(value: string | undefined): string | null {
    const text = value?.trim();
    if (!text) return null;
    if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);
    const parsed = new Date(text);
    if (Number.isNaN(parsed.getTime())) return null;
    return parsed.toISOString().slice(0, 10);
  }

  protected statusLabel(status: string): string {
    return isTaskStatus(status) ? TASK_STATUS_LABELS[status] : this.toTitleCase(status);
  }

  // Styling helper classes
  protected getStatusBadgeClass(status: string): string {
    if (!isTaskStatus(status)) return 'badge-ghost'; // unrecognized/corrupt data — neutral, not a crash
    switch (status) {
      case 'done':
        return 'badge-success';
      case 'in_progress':
        return 'badge-info';
      case 'waiting':
        return 'badge-error';
      case 'archived':
        return 'badge-neutral';
      case 'todo':
        return 'badge-ghost';
      default: {
        const _exhaustive: never = status;
        return _exhaustive;
      }
    }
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
