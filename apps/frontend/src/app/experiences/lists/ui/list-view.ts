import { formatNumber } from '@uxcommon/number-text';
import { Component, OnDestroy, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ListsService } from '@experiences/lists/services/lists-service';
import { buildDeleteConfirmMessage, deletionRefusal } from '@experiences/lists/services/list-consumers';
import { ListsType, hasUnfinishedRule } from '../../../../../../../libs/common/src';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { createRequestGuard } from '@uxcommon/request-guard';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { Icon } from '@icons/icon';
import type { PcBreadcrumb } from '@uxcommon/components/breadcrumbs/breadcrumbs';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { DateFormatService } from '../../../shared/services/date-format.service';
import { getServerErrorCode, getUserErrorMessage, loadFailureReason } from '@frontend/services/api/user-message';

import { RecordActivities } from '@experiences/activity/ui/record-activities/record-activities';
import { PersonsGrid } from '@experiences/persons/ui/persons-grid';
import { HouseholdsGrid } from '@experiences/households/ui/households-grid';
import { StatCard } from '@uxcommon/components/stat-card/stat-card';
import { Tabs, TabPanel, PcTabOption } from '@uxcommon/components/tabs/tabs';
import { CanWriteDirective } from '@uxcommon/write-access';
import { injectTabInAddress } from '../../../shared/tab-in-address';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { LoadingBlock } from '@uxcommon/components/loading-block/loading-block';
import { Notice } from '@uxcommon/components/notice/notice';
import { PcNumberPipe } from '@uxcommon/pipes/number.pipe';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { DetailHeader } from '@uxcommon/components/detail-header/detail-header';
import { StatusBadge } from '@uxcommon/components/status-badge/status-badge';

/** Refresh status: every 1.5 s for the first minute, then every 10 s. */
const QUICK_POLL_MS = 1500;
const QUICK_POLL_LIMIT = 40;
const SLOW_POLL_MS = 10_000;

/** For the calls whose failure this page shows itself. */
const QUIET = { skipErrorHandler: true };

@Component({
  selector: 'pc-list-view',
  imports: [
    StatusBadge,
    DetailHeader,
    EmptyState,
    LoadFailed,
    LoadingBlock,
    Notice,
    PcNumberPipe,
    CanWriteDirective,
    Icon,
    RouterLink,
    RecordActivities,
    PersonsGrid,
    HouseholdsGrid,
    StatCard,
    Tabs,
    TabPanel,
  ],
  templateUrl: './list-view.html',
})
export class ListView implements OnDestroy {
  readonly id = input.required<string>();

  private readonly alerts = inject(AlertService);
  private readonly lists = inject(ListsService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly dates = inject(DateFormatService);
  protected readonly loading = createLoadingGate();
  /** For the number of members and the newsletters, which are read after the list itself. */
  protected readonly numbersLoading = createLoadingGate();
  protected readonly deleting = signal<boolean>(false);
  /** The server answered that there is no such list. */
  protected readonly missing = signal<boolean>(false);
  protected refreshing = signal<boolean>(false);
  /** Null until it is read, and when it could not be read. */
  protected readonly memberCount = signal<number | null>(null);
  protected object = signal<'people' | 'households' | null>(null);
  protected listData = signal<ListsType | null>(null);
  /** Null until they are read, and when they could not be read. */
  protected stats = signal<Awaited<ReturnType<ListsService['getListStats']>> | null>(null);

  protected readonly memberCountText = computed(() => {
    const count = this.memberCount();
    return count === null ? '—' : formatNumber(count);
  });

  /** An average over nothing delivered is no average, not 0%. */
  protected readonly averages = computed(() => {
    const stats = this.stats();
    return {
      open: this.formatRate(stats?.avgOpenRate, stats?.totalDelivered),
      click: this.formatRate(stats?.avgClickRate, stats?.totalDelivered),
    };
  });

  /** The open tab, kept in the address. */
  protected readonly tabs = injectTabInAddress(['members', 'newsletters', 'activity']);

  protected readonly listTabs = computed<PcTabOption[]>(() => [
    { id: 'members', label: 'Members', badge: this.memberCount() ?? undefined },
    { id: 'newsletters', label: 'Newsletters', badge: this.stats()?.newsletters?.length },
    // Activity is the record's history — last tab in every view.
    { id: 'activity', label: 'Activity' },
  ]);

  protected readonly crumbs = computed<PcBreadcrumb[]>(() => [
    { label: 'Lists', route: '/lists' },
    { label: this.listData()?.name || 'List' },
  ]);

  private readonly history = viewChild(RecordActivities);

  protected isPeople = computed(() => this.object() === 'people');

  /** Built-in lists (§8) — product-owned, so undeletable and unrenameable. */
  protected readonly isSystem = computed(() => this.listData()?.system_key != null);

  /** Whose members can be removed by hand. A smart list picks its own. */
  protected readonly staticListName = computed(() => {
    const list = this.listData();
    return list && !list.is_dynamic ? list.name : null;
  });

  /** Stored before such rules were refused. A static list keeps its saved members, whatever its rules. */
  protected readonly hasUnfinishedRule = computed(() => {
    const list = this.listData();
    return list?.is_dynamic === true && hasUnfinishedRule(list.definition);
  });

  /** A newsletter goes to people only, and the server refuses a list with an unfinished rule. */
  protected readonly canSendNewsletter = computed(() => this.isPeople() && !this.hasUnfinishedRule());

  constructor() {
    effect(() => {
      const currentId = this.id();
      untracked(() => {
        this.stopPolling();
        // Nothing of the list that was open before may stand under the next one.
        this.listData.set(null);
        this.object.set(null);
        this.memberCount.set(null);
        this.stats.set(null);
        this.missing.set(false);
        if (currentId) void this.loadListDetails();
      });
    });
  }

  private readonly loadGuard = createRequestGuard();

  protected async loadListDetails(id = this.id()): Promise<void> {
    const isCurrent = this.loadGuard.begin();
    const end = this.loading.begin();
    try {
      const list = (await this.lists.getById(id, QUIET)) as ListsType | undefined;
      if (!isCurrent()) return; // the user has moved to another list
      this.missing.set(!list);
      if (!list) return;
      this.listData.set(list);
      this.object.set(list.object as 'people' | 'households');
    } catch (e) {
      if (!isCurrent()) return;
      if (getServerErrorCode(e) === 'NOT_FOUND') {
        this.listData.set(null);
        this.missing.set(true);
      } else if (this.listData()) {
        this.alerts.showError(getUserErrorMessage(e, 'We couldn’t update this list. Refresh the page to try again.'));
      } else {
        this.loading.fail(loadFailureReason(e));
      }
      return;
    } finally {
      end();
    }
    await this.loadNumbers();
  }

  private readonly numbersGuard = createRequestGuard();

  /** The number of members, and the newsletters with their averages. One can fail without the other. */
  protected async loadNumbers(id = this.id()): Promise<void> {
    const isCurrent = this.numbersGuard.begin();
    using _ = this.numbersLoading.begin();
    const [count, stats] = await Promise.allSettled([
      this.lists.getMemberCount(id, QUIET),
      this.lists.getListStats(id, QUIET),
    ]);
    if (!isCurrent()) return;
    if (count.status === 'fulfilled') this.memberCount.set(count.value);
    if (stats.status === 'fulfilled') this.stats.set(stats.value);
    if (count.status === 'rejected' || stats.status === 'rejected') this.numbersLoading.fail();
  }

  /** Members were removed in the grid, which shows that itself. */
  protected async onMembersChanged(): Promise<void> {
    const id = this.id();
    this.history()?.loadActivities();
    try {
      const count = await this.lists.getMemberCount(id, QUIET);
      if (id === this.id()) this.memberCount.set(count);
    } catch {
      // The list did change, and that was said. The number is right again when the page is next opened.
    }
  }

  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private pollCount = 0;

  protected async refreshList() {
    try {
      this.refreshing.set(true);
      await this.lists.refreshList(this.id(), QUIET);
      this.alerts.showSuccess('Refreshing this list. New members appear shortly.');
      this.pollRefreshStatus();
    } catch (e) {
      this.alerts.showError(getUserErrorMessage(e, 'We couldn’t refresh the list. Try again.'));
      this.refreshing.set(false);
    }
  }

  private pollRefreshStatus() {
    this.stopPolling();
    this.refreshing.set(true);
    this.scheduleNextPoll();
  }

  /** Asks often at first, because most refreshes finish in seconds, then rarely for a long one. */
  private scheduleNextPoll(): void {
    const delay = this.pollCount < QUICK_POLL_LIMIT ? QUICK_POLL_MS : SLOW_POLL_MS;
    this.pollCount++;
    this.pollTimer = setTimeout(() => void this.pollStep(this.id()), delay);
  }

  private stopPolling(): void {
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = null;
    this.pollCount = 0;
    this.refreshing.set(false);
  }

  private async pollStep(id: string): Promise<void> {
    const timer = this.pollTimer;
    // The page was closed, moved to another list, or started a new refresh meanwhile.
    const superseded = () => this.pollTimer !== timer;
    try {
      const list = (await this.lists.getById(id)) as ListsType;
      if (superseded()) return;
      this.listData.set(list);
      if (list.status === 'refreshing') {
        this.scheduleNextPoll();
        return;
      }
      this.stopPolling();
      if (list.status === 'failed') {
        this.alerts.showError('We couldn’t refresh the list. Try again.');
      } else {
        this.alerts.showSuccess('List refreshed.');
      }
      await this.loadListDetails();
    } catch (_e) {
      if (!superseded()) this.stopPolling();
    }
  }

  public ngOnDestroy() {
    this.stopPolling();
  }

  protected editList() {
    void this.router.navigate(['edit'], { relativeTo: this.route });
  }

  protected async deleteList() {
    const id = this.id();
    if (!id || this.isSystem()) return;
    // Taken now: the page can move to another list while the requests and the question are open.
    const listName = this.listData()?.name ?? '';
    let consumers: unknown = null;
    try {
      consumers = await this.lists.getConsumers(id);
    } catch {
      // Fall back to the generic body if consumers can't be loaded.
    }
    const refusal = deletionRefusal(consumers);
    if (refusal !== null) {
      this.alerts.showError(refusal);
      return;
    }
    const confirmed = await this.dialogs.confirm({
      title: 'Delete list',
      message: buildDeleteConfirmMessage(listName, consumers),
      variant: 'danger',
      confirmText: 'Delete list',
      // Safe action styled primary (§8): "Keep list" is the reassuring default.
      cancelText: 'Keep list',
    });
    if (!confirmed) return;
    this.deleting.set(true);
    try {
      await this.lists.delete(id);
      this.lists.triggerRefresh();
      this.alerts.showSuccess('List deleted');
      // A user who has opened another list meanwhile stays on it.
      if (this.id() === id) await this.router.navigate(['/lists']);
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t delete the list. Try again.'));
    } finally {
      this.deleting.set(false);
    }
  }

  protected formatDate(value: Date | string | null | undefined): string {
    if (!value) return '—';
    const date = value instanceof Date ? value : new Date(value);
    if (isNaN(date.getTime())) return '—';
    return this.dates.formatDateTime(date, 'compact');
  }

  /** A rate of what was delivered. With nothing delivered there is no rate. */
  protected formatRate(rate: unknown, delivered: unknown): string {
    if (rate == null || !(Number(delivered) > 0)) return '—';
    return `${Number(rate).toFixed(1)}%`;
  }
}
