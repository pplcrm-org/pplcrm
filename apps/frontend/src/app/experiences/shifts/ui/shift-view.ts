import type { RouterOutputs } from '../../../services/api/trpc-types';
import { Component, DestroyRef, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { RecordActivities } from '@experiences/activity/ui/record-activities/record-activities';
import { ShiftsService } from '../services/shifts-service';
import { VolunteerService } from '../../../services/api/volunteer-service';
import { AuthService } from '../../../auth/auth-service';
import { PcDateTimePipe } from '../../../shared/pipes/pc-date-time.pipe';
import { framedPageEmbed } from '../../../shared/embed-code';
import { publicPageUrl } from '../../../shared/public-pages';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { Tabs, TabPanel, PcTabOption } from '@uxcommon/components/tabs/tabs';
import { StatusBadge } from '@uxcommon/components/status-badge/status-badge';
import { StatCard } from '@uxcommon/components/stat-card/stat-card';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { DetailLayout } from '@uxcommon/components/detail-layout/detail-layout';
import type { PcBreadcrumb } from '@uxcommon/components/breadcrumbs/breadcrumbs';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { countOf } from '@uxcommon/number-text';
import { PcNumberPipe } from '@uxcommon/pipes/number.pipe';
import { createRequestGuard } from '@uxcommon/request-guard';
import { injectRecordNavigation } from '@frontend/services/record-navigation.service';
import { getServerErrorCode, getUserErrorMessage, loadFailureReason } from '@frontend/services/api/user-message';
import { confirmDiscard } from '@frontend/services/unsaved-changes-guard';
import { deleteTitle } from '@frontend/shared/delete-title';
import { injectTabInAddress } from '../../../shared/tab-in-address';
import { type RosterRow, ShiftRoster, toRosterRow } from './shift-roster';
import { RecordColumns } from '@uxcommon/components/record-columns/record-columns';
import { Section } from '@uxcommon/components/section/section';
import { DetailItem } from '@uxcommon/components/detail-item/detail-item';
import { PublicLinkPanel } from '@uxcommon/components/public-link-panel/public-link-panel';

/** The page shows its own message, and only while the record is still wanted. */
const QUIET = { skipErrorHandler: true };
const LOAD_FAILED_TEXT = 'We couldn’t load this shift.';
const ROSTER_FAILED_TEXT = 'We couldn’t load the volunteers of this shift.';

@Component({
  selector: 'pc-shift-view',
  imports: [
    PublicLinkPanel,
    DetailItem,
    Section,
    RecordColumns,
    PcDateTimePipe,
    PcNumberPipe,
    ShiftRoster,
    LoadFailed,
    RecordActivities,
    DetailLayout,
    Tabs,
    TabPanel,
    StatusBadge,
    StatCard,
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
  protected readonly event = signal<RouterOutputs['volunteer']['getById'] | null>(null);

  /** The shift on screen. While the next one loads, `id()` already names that next one. */
  protected readonly recordId = computed<string | null>(() => {
    const record = this.event();
    return record?.id == null ? null : String(record.id);
  });

  protected readonly loadFailedText = signal(LOAD_FAILED_TEXT);
  protected readonly roster = signal<RosterRow[]>([]);
  /** True once the volunteers of the shift on screen have been read. Until then no number is claimed. */
  protected readonly rosterRead = signal(false);
  protected readonly rosterGate = createLoadingGate();
  protected readonly rosterFailedText = signal(ROSTER_FAILED_TEXT);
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

  protected readonly signedUp = computed(() => (this.rosterRead() ? this.activeRoster().length : undefined));

  protected readonly eventTabs = computed<PcTabOption[]>(() => [
    { id: 'roster', label: 'Volunteer roster', badge: this.signedUp() },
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
    const count = this.signedUp();
    return count === undefined ? '—' : Math.max(0, detail.capacity - count);
  });

  protected readonly publicUrl = computed(() => {
    const slug = this.event()?.slug;
    if (!slug) return '';
    return publicPageUrl(this.auth.getUser()?.tenant_slug, `v/${slug}`);
  });
  /** The code that puts the public page on another website. */
  protected readonly embedCodes = computed(() =>
    framedPageEmbed(this.publicUrl(), this.event()?.name || 'Volunteer shift', 'The sign-up page', 'the shift'),
  );

  constructor() {
    effect(() => {
      const currentId = this.id();
      void untracked(() => this.loadAllData(currentId));
    });
  }

  protected async loadAllData(id: string): Promise<void> {
    const isCurrent = this._requestGuard.begin();
    const end = this._loading.begin();
    try {
      const detail = await this.volunteerEventsSvc.getById(id, QUIET);
      if (!isCurrent()) return;
      if (this.recordId() !== id) {
        this.roster.set([]); // never the previous shift's volunteers
        this.rosterRead.set(false);
      }
      this.event.set(detail);
    } catch (err) {
      if (!isCurrent()) return;
      // The address already names this record, so the previous one must not stay on screen.
      if (this.recordId() !== id) this.event.set(null);
      if (getServerErrorCode(err) !== 'NOT_FOUND') this._loading.fail(loadFailureReason(err));
      this.loadFailedText.set(getUserErrorMessage(err, LOAD_FAILED_TEXT));
      if (this.event()) {
        this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t load the shift. Refresh the page to try again.'));
      }
      return;
    } finally {
      end();
    }
    await this.loadRoster();
  }

  protected async loadRoster(): Promise<void> {
    const id = this.recordId();
    if (!id) return;
    using _ = this.rosterGate.begin();
    try {
      const rows = await this.volunteerSvc.getShiftsForEvent(id, QUIET);
      if (this.recordId() !== id) return;
      this.roster.set((rows || []).map(toRosterRow));
      this.rosterRead.set(true);
    } catch (err) {
      if (this.recordId() !== id) return;
      this.rosterGate.fail(loadFailureReason(err));
      this.rosterFailedText.set(getUserErrorMessage(err, ROSTER_FAILED_TEXT));
      if (this.rosterRead()) {
        this.alertSvc.showError(
          getUserErrorMessage(
            err,
            'We couldn’t refresh the volunteers of this shift. Refresh the page to see the latest.',
          ),
        );
      }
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
    const people = countOf(unsaved, 'volunteer');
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
    using _ = this._loading.begin();
    try {
      await this.volunteerEventsSvc.delete(id);
      this.volunteerEventsSvc.triggerRefresh();
      this.alertSvc.showSuccess('Shift deleted');
      // The sign-ups are gone too, so leaving must not ask about them.
      this.rosterTab()?.discardTyped();
      await this.router.navigate(['/shifts']);
    } catch (err) {
      const message = getUserErrorMessage(err, 'We couldn’t delete the shift. Try again.');
      this.alertSvc.showError(message);
    }
  }
}
