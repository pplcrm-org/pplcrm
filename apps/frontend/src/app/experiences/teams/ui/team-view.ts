import { SentenceLabelPipe } from '@uxcommon/pipes/sentence-label.pipe';
import { Component, DestroyRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router, RouterModule } from '@angular/router';
import { RecordActivities } from '@experiences/activity/ui/record-activities/record-activities';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { DetailLayout } from '@uxcommon/components/detail-layout/detail-layout';
import type { PcBreadcrumb } from '@uxcommon/components/breadcrumbs/breadcrumbs';
import { StatusBadge } from '@uxcommon/components/status-badge/status-badge';
import { PcTabOption, TabPanel, Tabs } from '@uxcommon/components/tabs/tabs';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { createRequestGuard } from '@uxcommon/request-guard';
import type { IAuthUser } from '../../../../../../../libs/common/src';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { UserService } from '../../../services/user.service';
import { isTaskClosed, isTaskOverdue } from '../../tasks/services/task-due-date';
import { TasksService } from '../../tasks/services/tasks-service';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { TaskPriorityBadge } from '../../tasks/ui/task-priority-badge';
import { TeamsService } from '../services/teams-service';
import { injectRecordNavigation } from '@frontend/services/record-navigation.service';
import { getServerErrorCode, getUserErrorMessage, loadFailureReason } from '@frontend/services/api/user-message';
import { deleteTitle } from '@frontend/shared/delete-title';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { injectTabInAddress } from '../../../shared/tab-in-address';
import { PcDatePipe } from '../../../shared/pipes/pc-date.pipe';
import { PcDayPipe } from '../../../shared/pipes/pc-day.pipe';
import { RecordColumns } from '@uxcommon/components/record-columns/record-columns';
import { Section } from '@uxcommon/components/section/section';
import { DetailItem } from '@uxcommon/components/detail-item/detail-item';
import { PeopleList, type PeopleListRow } from '@uxcommon/components/people-list/people-list';
import { PcNumberPipe } from '@uxcommon/pipes/number.pipe';
import { countOf } from '@uxcommon/number-text';
import { SystemMetadata } from '@uxcommon/components/system-metadata/system-metadata';

import { taskStatusType } from './task-status-type';

/** The page shows its own message, and only while the record is still wanted. */
const QUIET = { skipErrorHandler: true };
const LOAD_FAILED_TEXT = 'We couldn’t load this team.';
const TASKS_FAILED_TEXT = 'We couldn’t load the tasks of this team.';

@Component({
  selector: 'pc-team-view',
  imports: [
    SystemMetadata,
    DetailItem,
    Section,
    RecordColumns,
    SentenceLabelPipe,
    EmptyState,
    LoadFailed,
    PcNumberPipe,
    PeopleList,
    RouterModule,
    RecordActivities,
    DetailLayout,
    Tabs,
    TabPanel,
    StatusBadge,
    TaskPriorityBadge,
    PcDatePipe,
    PcDayPipe,
  ],
  templateUrl: './team-view.html',
})
export class TeamViewComponent {
  readonly id = input.required<string>();

  protected readonly countOf = countOf;
  protected readonly taskStatusType = taskStatusType;

  protected readonly recordNav = injectRecordNavigation('team', this.id);

  private readonly alertSvc = inject(AlertService);
  private readonly teamsSvc = inject(TeamsService);
  private readonly tasksSvc = inject(TasksService);
  private readonly router = inject(Router);
  private readonly userService = inject(UserService);
  private readonly dialogs = inject(ConfirmDialogService);

  protected readonly _loading = createLoadingGate();
  private readonly _requestGuard = createRequestGuard(inject(DestroyRef));
  protected readonly team = signal<any>(null);

  /** The team on screen. While the next one loads, `id()` already names that next one. */
  protected readonly recordId = computed<string | null>(() => {
    const record = this.team();
    return record?.id == null ? null : String(record.id);
  });

  protected readonly loadFailedText = signal(LOAD_FAILED_TEXT);
  /** Null until the tasks of this team have been read. They are read apart from the team. */
  protected readonly teamTasks = signal<any[] | null>(null);
  protected readonly tasksGate = createLoadingGate();
  protected readonly tasksFailedText = signal(TASKS_FAILED_TEXT);
  protected readonly isOverdue = isTaskOverdue;
  protected readonly volunteers = computed(() => this.team()?.volunteers ?? []);
  protected readonly volunteerRows = computed<PeopleListRow[]>(() =>
    this.volunteers().map((v: { id: unknown; first_name?: string; last_name?: string; email?: string }) => ({
      id: String(v.id),
      name: [v.first_name, v.last_name].filter(Boolean).join(' ') || v.email || 'Unnamed person',
      detail: v.email,
    })),
  );
  protected readonly users = signal<IAuthUser[]>([]);
  private readonly usersById = computed(() => new Map(this.users().map((user) => [String(user.id), user])));

  protected readonly crumbs = computed<PcBreadcrumb[]>(() => [
    { label: 'Teams', route: '/teams' },
    { label: this.team()?.name || 'Team' },
  ]);

  // Active tab state
  /** The open tab, kept in the address. */
  protected readonly tabs = injectTabInAddress(['volunteers', 'lists', 'tasks', 'activity']);

  /** Linked lists of campaigns this person may not open. The server counts them without naming them. */
  protected readonly otherCampaignListCount = computed<number>(() => this.team()?.other_campaign_list_count ?? 0);
  protected readonly listCount = computed<number>(
    () => (this.team()?.lists?.length ?? 0) + this.otherCampaignListCount(),
  );

  protected readonly teamTabs = computed<PcTabOption[]>(() => [
    { id: 'volunteers', label: 'Volunteers', badge: this.volunteers().length },
    { id: 'lists', label: 'Target lists', badge: this.listCount() },
    { id: 'tasks', label: 'Team tasks', badge: this.teamTasks()?.length },
    // Activity is the record's history — last tab in every view.
    { id: 'activity', label: 'Activity' },
  ]);

  protected readonly captainName = computed(() => {
    const captainId = this.team()?.team_captain_id;
    if (!captainId) return '—';
    const match = this.volunteers().find((v: any) => v.id === captainId);
    return match ? `${match.first_name} ${match.last_name || ''}`.trim() : '—';
  });

  protected readonly leadName = computed(() => {
    const leadId = this.team()?.team_lead_user_id;
    if (!leadId) return '—';
    const name: unknown = this.team()?.team_lead_user_name;
    if (typeof name === 'string' && name) return name;
    const match = this.users().find((u) => String(u.id) === String(leadId));
    return match ? `${match.first_name} ${match.last_name || ''}`.trim() : '—';
  });

  protected readonly activeTasksCount = computed(() => {
    return this.teamTasks()?.filter((t) => !isTaskClosed(t.status)).length;
  });

  constructor() {
    effect(() => {
      const currentId = this.id();
      void untracked(() => this.loadAllData(currentId));
    });

    // Load users
    this.userService
      .getUsers()
      .then((u) => this.users.set(u))
      .catch(() => void 0);
  }

  protected async loadAllData(id: string): Promise<void> {
    const isCurrent = this._requestGuard.begin();
    const end = this._loading.begin();
    try {
      const data = await this.teamsSvc.getById(id, QUIET);
      if (!isCurrent()) return; // superseded — do not land stale data
      if (this.recordId() !== id) this.teamTasks.set(null); // never the previous team's tasks
      this.team.set(data);
    } catch (err) {
      if (!isCurrent()) return;
      // The address already names this record, so the previous one must not stay on screen.
      if (this.recordId() !== id) this.team.set(null);
      if (getServerErrorCode(err) !== 'NOT_FOUND') this._loading.fail(loadFailureReason(err));
      this.loadFailedText.set(getUserErrorMessage(err, LOAD_FAILED_TEXT));
      if (this.team()) {
        this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t load the team. Refresh the page to try again.'));
      }
      return;
    } finally {
      end();
    }
    await this.loadTasks();
  }

  protected async loadTasks(): Promise<void> {
    const id = this.recordId();
    if (!id) return;
    using _ = this.tasksGate.begin();
    try {
      const res = await this.tasksSvc.getAll({ filterModel: { team_id: { value: id } } } as any, QUIET);
      if (this.recordId() === id) this.teamTasks.set(res?.rows ?? []);
    } catch (err) {
      if (this.recordId() !== id) return;
      this.tasksGate.fail(loadFailureReason(err));
      this.tasksFailedText.set(getUserErrorMessage(err, TASKS_FAILED_TEXT));
      if (this.teamTasks()) {
        this.alertSvc.showError(
          getUserErrorMessage(err, 'We couldn’t refresh the tasks of this team. Refresh the page to see the latest.'),
        );
      }
    }
  }

  protected editTeam() {
    this.recordNav.openEdit(this.recordId());
  }

  protected async deleteTeam() {
    // Read before the question: the page can move to another team while it is open.
    const id = this.recordId();
    if (!id) return;
    const confirmed = await this.dialogs.confirm({
      title: deleteTitle('team', this.team()?.name),
      message: 'Its volunteers, lists and tasks are kept. You can’t undo this.',
      variant: 'danger',
      confirmText: 'Delete',
    });
    if (!confirmed) return;
    using _ = this._loading.begin();
    try {
      await this.teamsSvc.delete(id);
      this.teamsSvc.triggerRefresh();
      this.alertSvc.showSuccess('Team deleted');
      await this.router.navigate(['/teams']);
    } catch (err) {
      const message = getUserErrorMessage(err, 'We couldn’t delete the team. Try again.');
      this.alertSvc.showError(message);
    }
  }

  protected getCreatedAt(): Date | null {
    const date = this.team()?.created_at;
    return date ? new Date(date) : null;
  }

  protected getUpdatedAt(): Date | null {
    const date = this.team()?.updated_at;
    return date ? new Date(date) : null;
  }

  protected getUserName(id: string | null | undefined): string {
    if (!id) return '?';
    return this.usersById().get(String(id))?.first_name ?? '?';
  }
}
