import { Component, DestroyRef, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { Icon } from '@icons/icon';
import { RecordActivities } from '@experiences/activity/ui/record-activities/record-activities';
import { ShiftsService } from '../services/shifts-service';
import { VolunteerService } from '../../../services/api/volunteer-service';
import { AuthService } from '../../../auth/auth-service';
import { PcDateTimePipe } from '../../../shared/pipes/pc-date-time.pipe';
import { publicPageUrl } from '../../../shared/public-pages';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { Tabs, TabPanel, PcTabOption } from '@uxcommon/components/tabs/tabs';
import { StatusBadge } from '@uxcommon/components/status-badge/status-badge';
import { StatCard } from '@uxcommon/components/stat-card/stat-card';
import { ProfileCard } from '@uxcommon/components/profile-card/profile-card';
import { DetailLayout } from '@uxcommon/components/detail-layout/detail-layout';
import type { PcBreadcrumb } from '@uxcommon/components/breadcrumbs/breadcrumbs';
import { DetailRow } from '@uxcommon/components/detail-row/detail-row';
import { Card as PcCard } from '@uxcommon/components/card/card';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { createRequestGuard } from '@uxcommon/request-guard';
import { injectRecordNavigation } from '@frontend/services/record-navigation.service';
import { getUserErrorMessage } from '@frontend/services/api/user-message';
import { confirmDiscard } from '@frontend/services/unsaved-changes-guard';
import { deleteTitle } from '@frontend/shared/delete-title';
import { injectTabInAddress } from '../../../shared/tab-in-address';
import { type RosterRow, ShiftRoster, toRosterRow } from './shift-roster';

/** The page shows its own message, and only while the record is still wanted. */
const QUIET = { skipErrorHandler: true };

@Component({
  selector: 'pc-shift-view',
  imports: [
    PcDateTimePipe,
    ShiftRoster,
    Icon,
    RecordActivities,
    DetailLayout,
    Tabs,
    TabPanel,
    StatusBadge,
    StatCard,
    ProfileCard,
    DetailRow,
    PcCard,
  ],
  templateUrl: './shift-view.html',
  providers: [VolunteerService],
})
export class ShiftViewComponent {
  readonly id = input.required<string>();

  protected readonly recordNav = injectRecordNavigation('shift', this.id);

  private readonly alertSvc = inject(AlertService);
  private readonly auth = inject(AuthService);
  private readonly volunteerEventsSvc = inject(ShiftsService);
  private readonly volunteerSvc = inject(VolunteerService);
  private readonly router = inject(Router);
  private readonly dialogs = inject(ConfirmDialogService);
  protected readonly _loading = createLoadingGate();
  private readonly _requestGuard = createRequestGuard(inject(DestroyRef));
  protected readonly event = signal<any | null>(null);

  /** The shift on screen. While the next one loads, `id()` already names that next one. */
  protected readonly recordId = computed<string | null>(() => {
    const record = this.event();
    return record?.id == null ? null : String(record.id);
  });

  protected readonly roster = signal<RosterRow[]>([]);
  private readonly rosterTab = viewChild(ShiftRoster);

  protected readonly crumbs = computed<PcBreadcrumb[]>(() => [
    { label: 'Shifts', route: '/shifts' },
    { label: this.event()?.name || 'Shift' },
  ]);

  // Active tab state
  /** The open tab, kept in the address. */
  protected readonly tabs = injectTabInAddress(['roster', 'activity']);

  /**
   * A cancelled shift has given its spot back, so it is not one of the people coming.
   * The whole page counts volunteers this way — the tab badge, the "Signed up" tile and
   * "Remaining capacity" all read this, so they cannot disagree with each other or with
   * the public signup page's capacity check.
   */
  protected readonly activeRoster = computed(() => this.roster().filter((r) => r.status !== 'cancelled'));

  protected readonly eventTabs = computed<PcTabOption[]>(() => [
    { id: 'roster', label: 'Volunteer roster', badge: this.activeRoster().length },
    { id: 'activity', label: 'Activity' },
  ]);

  protected readonly eventPassed = computed(() => {
    const end = this.event()?.end_time;
    if (!end) return false;
    return new Date(end) < new Date();
  });

  protected readonly remainingCapacity = computed(() => {
    const detail = this.event();
    if (!detail || detail.capacity === null || detail.capacity === undefined) {
      return 'Unlimited';
    }
    const count = this.activeRoster().length;
    return Math.max(0, detail.capacity - count);
  });

  protected readonly publicUrl = computed(() => {
    const slug = this.event()?.slug;
    if (!slug) return '';
    return publicPageUrl(this.auth.getUser()?.tenant_slug, `v/${slug}`);
  });

  constructor() {
    effect(() => {
      const currentId = this.id();
      void untracked(() => this.loadAllData(currentId));
    });
  }

  protected async loadAllData(id: string) {
    const isCurrent = this._requestGuard.begin();
    const end = this._loading.begin();
    try {
      // 1. Load the shift's details
      const detail = await this.volunteerEventsSvc.getById(id, QUIET);
      if (!isCurrent()) return;
      if (this.recordId() !== id) this.roster.set([]); // never the previous shift's volunteers
      this.event.set(detail);

      // 2. Load associated shifts/roster
      const rosterData = await this.volunteerSvc.getShiftsForEvent(id);
      if (!isCurrent()) return;
      this.roster.set((rosterData || []).map(toRosterRow));
    } catch (err) {
      if (!isCurrent()) return;
      // The address already names this record, so the previous one must not stay on screen.
      if (this.recordId() !== id) this.event.set(null);
      this.alertSvc.showError(getUserErrorMessage(err, 'Could not load the shift. Please try again.'));
    } finally {
      end();
    }
  }

  /** Asks before leaving only when hours or notes could not be saved. */
  public canDeactivate(): boolean | Promise<boolean> {
    const roster = this.rosterTab();
    return !roster || roster.unsavedCount() === 0 || this.saveRosterThenLeave(roster);
  }

  private async saveRosterThenLeave(roster: ShiftRoster): Promise<boolean> {
    const unsaved = await roster.saveTyped();
    if (unsaved === 0) return true;
    const people = `${unsaved} volunteer${unsaved === 1 ? '' : 's'}`;
    return confirmDiscard(this.dialogs, `The hours or notes you typed for ${people} are not saved.`);
  }

  protected editEvent() {
    this.recordNav.openEdit(this.recordId());
  }

  protected async deleteEvent() {
    // Read before the question: the page can move to another shift while it is open.
    const id = this.recordId();
    if (!id) return;
    const confirmed = await this.dialogs.confirm({
      title: deleteTitle('shift', this.event()?.name),
      message: 'Everyone’s sign-ups for it are deleted too. You can’t undo this.',
      variant: 'danger',
      confirmText: 'Delete',
    });
    if (!confirmed) return;
    const end = this._loading.begin();
    try {
      await this.volunteerEventsSvc.delete(id);
      this.volunteerEventsSvc.triggerRefresh();
      this.alertSvc.showSuccess('Shift deleted');
      // The sign-ups are gone too, so leaving must not ask about them.
      this.rosterTab()?.discardTyped();
      await this.router.navigate(['/shifts']);
    } catch (err) {
      const message =
        err instanceof Error && err.message
          ? err.message
          : isRecord(err) &&
              isRecord(err['data']) &&
              typeof err['data']['message'] === 'string' &&
              err['data']['message']
            ? err['data']['message']
            : 'Unable to delete the shift';
      this.alertSvc.showError(message);
    } finally {
      end();
    }
  }

  protected copySnippet(): void {
    const url = this.publicUrl();
    if (!url) return;
    navigator.clipboard.writeText(url).then(
      () => this.alertSvc.showSuccess('Public signup link copied to clipboard!'),
      () => this.alertSvc.showError('Failed to copy to clipboard.'),
    );
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
