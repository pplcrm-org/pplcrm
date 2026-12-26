import { SentenceLabelPipe } from '@uxcommon/pipes/sentence-label.pipe';
import { Component, DestroyRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router, RouterModule } from '@angular/router';
import { RecordActivities } from '@experiences/activity/ui/record-activities/record-activities';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { DetailLayout } from '@uxcommon/components/detail-layout/detail-layout';
import type { PcBreadcrumb } from '@uxcommon/components/breadcrumbs/breadcrumbs';
import { DetailRow } from '@uxcommon/components/detail-row/detail-row';
import { ProfileCard } from '@uxcommon/components/profile-card/profile-card';
import { StatCard } from '@uxcommon/components/stat-card/stat-card';
import { StatusBadge } from '@uxcommon/components/status-badge/status-badge';
import { PcTabOption, TabPanel, Tabs } from '@uxcommon/components/tabs/tabs';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { createRequestGuard } from '@uxcommon/request-guard';
import type { IAuthUser } from '../../../../../../../libs/common/src';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { UserService } from '../../../services/user.service';
import { TasksService } from '../../tasks/services/tasks-service';
import { TaskPriorityBadge } from '../../tasks/ui/task-priority-badge';
import { TeamsService } from '../services/teams-service';
import { injectRecordNavigation } from '@frontend/services/record-navigation.service';
import { getUserErrorMessage } from '@frontend/services/api/user-message';
import { deleteTitle } from '@frontend/shared/delete-title';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { injectTabInAddress } from '../../../shared/tab-in-address';
import { PcDatePipe } from '../../../shared/pipes/pc-date.pipe';
import { PcDayPipe } from '../../../shared/pipes/pc-day.pipe';

/** The page shows its own message, and only while the record is still wanted. */
const QUIET = { skipErrorHandler: true };

@Component({
  selector: 'pc-team-view',
  imports: [
    SentenceLabelPipe,
    EmptyState,
    RouterModule,
    RecordActivities,
    DetailLayout,
    StatCard,
    Tabs,
    TabPanel,
    StatusBadge,
    ProfileCard,
    DetailRow,
    TaskPriorityBadge,
    PcDatePipe,
    PcDayPipe,
  ],
  templateUrl: './team-view.html',
})
export class TeamViewComponent {
  readonly id = input.required<string>();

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

  protected readonly teamTasks = signal<any[]>([]);
  protected readonly volunteers = computed(() => this.team()?.volunteers ?? []);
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
    { id: 'tasks', label: 'Team tasks', badge: this.teamTasks().length },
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
    const match = this.users().find((u) => String(u.id) === String(leadId));
    return match ? `${match.first_name} ${match.last_name || ''}`.trim() : '—';
  });

  protected readonly activeTasksCount = computed(() => {
    return this.teamTasks().filter((t) => t.status !== 'done' && t.status !== 'archived').length;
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

  protected async loadAllData(id: string) {
    const isCurrent = this._requestGuard.begin();
    const end = this._loading.begin();
    try {
      // 1. Load team detail
      const data = await this.teamsSvc.getById(id, QUIET);
      if (!isCurrent()) return; // superseded — do not land stale data
      if (this.recordId() !== id) this.teamTasks.set([]); // never the previous team's tasks
      this.team.set(data);

      // 2. Load associated tasks
      const res = await this.tasksSvc.getAll({
        filterModel: { team_id: { value: id } },
      } as any);
      if (!isCurrent()) return;
      this.teamTasks.set(res?.rows ?? []);
    } catch (err) {
      if (!isCurrent()) return;
      // The address already names this record, so the previous one must not stay on screen.
      if (this.recordId() !== id) this.team.set(null);
      this.alertSvc.showError(getUserErrorMessage(err, 'Could not load the team. Please try again.'));
    } finally {
      end();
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
      message: 'Are you sure you want to delete this team? This action cannot be undone.',
      variant: 'danger',
      confirmText: 'Delete',
    });
    if (!confirmed) return;
    const end = this._loading.begin();
    try {
      await this.teamsSvc.delete(id);
      this.teamsSvc.triggerRefresh();
      this.alertSvc.showSuccess('Team deleted');
      await this.router.navigate(['/teams']);
    } catch (err) {
      const message =
        err instanceof Error && err.message
          ? err.message
          : isRecord(err) &&
              isRecord(err['data']) &&
              typeof err['data']['message'] === 'string' &&
              err['data']['message']
            ? err['data']['message']
            : 'Unable to delete team';
      this.alertSvc.showError(message);
    } finally {
      end();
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

  protected getStatusType(status: string | null | undefined): any {
    const s = String(status || '').toLowerCase();
    switch (s) {
      case 'done':
        return 'success';
      case 'in_progress':
        return 'info';
      case 'waiting':
        return 'error';
      case 'archived':
        return 'neutral';
      default:
        return 'ghost';
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
