import { Component, OnInit, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';

import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { GridHeaderComponent } from '@uxcommon/components/grid-header/grid-header';
import { StatusBadge } from '@uxcommon/components/status-badge/status-badge';
import type { PcStatusType } from '@uxcommon/components/status-badge/status-badge';
import { Table } from '@uxcommon/components/table/table';
import { SortHeader, TableFilter, TableNoMatch } from '@uxcommon/components/table/table-controls';
import { createTableView } from '@uxcommon/components/table/table-view';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { countOf, formatNumber } from '@uxcommon/number-text';

import type { CompanionVolunteerRow, CompanionVolunteerStatus } from '../../../../../../../libs/common/src';
import { getUserErrorMessage, loadFailureReason } from '../../../services/api/user-message';
import { JoinCodePanel } from './join-code-panel';
import { VolunteerAccessService } from '../services/volunteer-access-service';
import { DateFormatService } from '../../../shared/services/date-format.service';

const STATUS_LABELS: Record<CompanionVolunteerStatus, string> = {
  invited: 'Invited',
  verified: 'Awaiting approval',
  approved: 'Approved',
  revoked: 'Revoked',
};

const STATUS_TYPES: Record<CompanionVolunteerStatus, PcStatusType> = {
  invited: 'ghost',
  verified: 'warning',
  approved: 'success',
  revoked: 'error',
};

/**
 * The Approvals page (COMPANION-APPS-PLAN.md §4 A3). Companion links
 * are personal: the volunteer verifies a code sent to their contact on file,
 * then an admin approves them here — once per volunteer, revocable anytime.
 * A bespoke `pc-table` (not the datagrid): four statuses, two actions.
 */
@Component({
  selector: 'pc-volunteer-access-page',
  imports: [
    EmptyState,
    Icon,
    LoadFailed,
    StatusBadge,
    Table,
    SortHeader,
    TableFilter,
    TableNoMatch,
    GridHeaderComponent,
    JoinCodePanel,
    RouterLink,
  ],
  templateUrl: './volunteer-access-page.html',
})
export class VolunteerAccessPage implements OnInit {
  /**
   * `?campaign=`: which campaign's join links to show, set by the "link is full" notification. The link
   * may belong to another campaign than the one being worked in. 'none' means a link without a campaign.
   */
  public readonly campaign = input<string>();
  protected readonly campaignId = computed(() => (this.campaign() === 'none' ? null : this.campaign()));

  private readonly dates = inject(DateFormatService);
  private readonly alerts = inject(AlertService);
  private readonly confirmDlg = inject(ConfirmDialogService);
  private readonly svc = inject(VolunteerAccessService);

  private readonly joinCodes = viewChild(JoinCodePanel);

  protected readonly busyId = signal<string | null>(null);
  protected readonly flashedId = signal<string | null>(null);
  protected readonly loading = createLoadingGate();
  protected readonly refreshing = signal(false);
  protected readonly rows = signal<CompanionVolunteerRow[]>([]);

  /** The server sends every volunteer at once, so the filter and the headings work on the whole list. */
  protected readonly view = createTableView({
    rows: this.rows,
    search: (row) => [this.displayName(row), row.email, row.mobile, this.statusLabel(row.status), row.approved_by_name],
    sort: {
      volunteer: (row) => this.displayName(row),
      contact: (row) => row.email || row.mobile,
      status: (row) => this.statusLabel(row.status),
      verified: (row) => (row.verified_at ? new Date(row.verified_at) : null),
      approved: (row) => (row.approved_at ? row.approved_by_name : null),
      turfAccess: (row) => (row.status === 'approved' ? this.roamLabel(row) : null),
    },
  });

  /** "Review" in the toast about a waiting volunteer, pressed while this page is already open. */
  private seenReload = this.svc.reloadRequests();
  protected readonly reloadOnRequest = effect(() => {
    const request = this.svc.reloadRequests();
    if (request === this.seenReload) return;
    this.seenReload = request;
    untracked(() => void this.refreshAll());
  });

  public ngOnInit(): void {
    void this.refresh();
  }

  /**
   * This page is a waiting room — an organizer sits on it while volunteers verify on
   * their phones, and nothing pushes those arrivals in. So the refresh is explicit,
   * and it re-reads the join code counts alongside the table for one consistent answer.
   */
  protected async reloadAll(): Promise<void> {
    this.refreshing.set(true);
    try {
      await this.refreshAll();
    } finally {
      this.refreshing.set(false);
    }
  }

  protected async approve(row: CompanionVolunteerRow): Promise<void> {
    this.busyId.set(row.id);
    try {
      await this.svc.approve(row.id);
      this.alerts.showSuccess(`Approved ${this.displayName(row)}. Their link works now`);
      this.flash(row.id);
      await this.refreshAll();
    } catch {
      this.alerts.showError('We couldn’t approve that volunteer. Try again.');
    } finally {
      this.busyId.set(null);
    }
  }

  /**
   * Declining a volunteer who is waiting. Same endpoint as Revoke (it has no status
   * precondition), different copy: nothing to sign out yet, and the decision is reversible.
   */
  protected async decline(row: CompanionVolunteerRow): Promise<void> {
    const confirmed = await this.confirmDlg.confirm({
      title: `Decline ${this.displayName(row)}?`,
      message:
        'Their link stops working and they leave the waiting list. You can approve them later if you change your mind.',
      variant: 'danger',
      confirmText: 'Decline',
    });
    if (!confirmed) return;
    this.busyId.set(row.id);
    try {
      await this.svc.revoke(row.id);
      this.alerts.showSuccess(`Declined ${this.displayName(row)}. You can approve them later`);
      await this.refreshAll();
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t decline that volunteer. Try again.'));
    } finally {
      this.busyId.set(null);
    }
  }

  protected contactLine(row: CompanionVolunteerRow): string {
    return [row.email, row.mobile].filter(Boolean).join(' · ') || '—';
  }

  /** Overrides the workspace roam setting for one person; 'default' hands them back to it. */
  protected readonly roamOptions = [
    { label: 'Workspace default', value: 'default' },
    { label: 'Any turf in campaign', value: 'roam' },
    { label: 'Only assigned turfs', value: 'assigned' },
  ];

  protected roamValue(row: CompanionVolunteerRow): string {
    if (row.can_roam == null) return 'default';
    return row.can_roam ? 'roam' : 'assigned';
  }

  private roamLabel(row: CompanionVolunteerRow): string | undefined {
    return this.roamOptions.find((option) => option.value === this.roamValue(row))?.label;
  }

  protected async onRoamChange(row: CompanionVolunteerRow, event: Event): Promise<void> {
    const target = event.target;
    if (!(target instanceof HTMLSelectElement)) return;
    const canRoam = target.value === 'default' ? null : target.value === 'roam';
    this.busyId.set(row.id);
    try {
      await this.svc.setRoam(row.id, canRoam);
      this.alerts.showSuccess(`Updated turf access for ${this.displayName(row)}`);
      this.flash(row.id);
      await this.refresh();
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t change turf access. Try again.'));
      await this.refresh();
      // Re-reading the rows is not enough: when the row comes back unchanged Angular has no
      // reason to touch the DOM, so the refused choice would sit there looking saved. Put
      // the select back to what the server actually holds.
      const current = this.rows().find((r) => r.id === row.id) ?? row;
      target.value = this.roamValue(current);
    } finally {
      this.busyId.set(null);
    }
  }

  protected displayName(row: CompanionVolunteerRow): string {
    return [row.first_name, row.last_name].filter(Boolean).join(' ') || 'Unnamed volunteer';
  }

  protected pendingSentence(): string | null {
    const pending = this.rows().filter((r) => r.status === 'verified').length;
    const total = this.rows().length;
    if (total === 0) return null;
    const volunteers = countOf(total, 'volunteer');
    return pending > 0 ? `${volunteers} · ${formatNumber(pending)} awaiting approval` : volunteers;
  }

  /** Sign-up sheet entries this volunteer's tablets last said they hold. Unknown counts as none. */
  private async waitingSignups(volunteerId: string): Promise<number> {
    try {
      return await this.svc.waitingSignups(volunteerId);
    } catch {
      return 0;
    }
  }

  protected async revoke(row: CompanionVolunteerRow): Promise<void> {
    const waiting = await this.waitingSignups(row.id);
    const held =
      waiting > 0
        ? ` Their tablet last reported ${waiting} sign-up sheet ${waiting === 1 ? 'entry' : 'entries'} waiting to upload. Those go to the Needs review list of the form instead of becoming responses.`
        : '';
    const confirmed = await this.confirmDlg.confirm({
      title: `Revoke ${this.displayName(row)}'s access?`,
      message: `Every device they verified stops working on their next request. You can approve them again later.${held}`,
      variant: 'danger',
      confirmText: 'Revoke access',
    });
    if (!confirmed) return;
    this.busyId.set(row.id);
    try {
      await this.svc.revoke(row.id);
      this.alerts.showSuccess(`Revoked ${this.displayName(row)}. Their devices are signed out`);
      await this.refreshAll();
    } catch {
      this.alerts.showError('We couldn’t revoke that access. Try again.');
    } finally {
      this.busyId.set(null);
    }
  }

  protected statusLabel(status: CompanionVolunteerStatus): string {
    return STATUS_LABELS[status];
  }

  protected statusType(status: CompanionVolunteerStatus): PcStatusType {
    return STATUS_TYPES[status];
  }

  protected verifiedLine(row: CompanionVolunteerRow): string {
    if (!row.verified_at) return '—';
    const channel = row.verify_channel === 'sms' ? 'text' : row.verify_channel === 'email' ? 'email' : '';
    const date = this.dates.format(row.verified_at, 'short');
    return channel ? `via ${channel} · ${date}` : date;
  }

  private flash(id: string): void {
    this.flashedId.set(id);
    setTimeout(() => this.flashedId.set(null), 1500);
  }

  /** Approving changes both surfaces: the table row and the join code's waiting-for-you count. */
  private async refreshAll(): Promise<void> {
    await Promise.all([this.refresh(), this.joinCodes()?.reload()]);
  }

  protected async refresh(): Promise<void> {
    using _ = this.loading.begin();
    try {
      this.rows.set(await this.svc.getAll());
    } catch (err) {
      this.loading.fail(loadFailureReason(err));
      // Without any volunteers on screen the table says it.
      if (this.rows().length > 0) {
        this.alerts.showError(getUserErrorMessage(err, 'We couldn’t refresh the volunteers. Try again.'));
      }
    }
  }
}
