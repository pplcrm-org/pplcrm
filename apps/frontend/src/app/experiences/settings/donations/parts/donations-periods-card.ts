import { Component, computed, inject, signal } from '@angular/core';
import { FormField, form, min } from '@angular/forms/signals';
import { DEFAULT_DONATION_LIMIT_DOLLARS } from '@common';
import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { StatusBadge } from '@uxcommon/components/status-badge/status-badge';

import { CampaignContextService } from '../../../../services/campaign-context.service';
import { DonationsService } from '../../../../services/api/donations-service';
import { ConfirmDialogService } from '../../../../services/shared-dialog.service';
import { dollarsToCents } from '../../../../shared/dollars-to-cents';
import { WorkspaceCurrencyService } from '../../../../shared/services/currency.service';
import type { DonationPeriod } from '../donations-settings.model';
import { DonationsSettingsState } from '../donations-settings.state';

/**
 * The "Donation Limit Periods" card of the donations settings page: the list of periods with
 * their enable switch and delete button, the form that adds a period, and the fallback calendar
 * year limit.
 *
 * Adding, enabling, disabling and deleting a period each make their own request and are not part
 * of the page's Save. The fallback limit is: this card writes it to `DonationsSettingsState`, and
 * the page's Save and Reset read and reload it there.
 *
 * The period list and its load-failed flag are also in that state, because the page's first load
 * fetches them. This card reloads them through the same state after each of its own changes.
 *
 * The host element is `display: contents`, so the card is still the grid item of the page's
 * two-column grid, as it was before it had a component of its own.
 *
 * `donations-settings.css` hides the native spinner arrows on this card's two amount fields. The
 * stylesheet is loaded here because a component's styles do not reach markup in another component.
 */
@Component({
  selector: 'pc-donations-periods-card',
  imports: [EmptyState, FormField, Icon, StatusBadge],
  templateUrl: './donations-periods-card.html',
  styleUrl: '../donations-settings.css',
  host: { class: 'contents' },
})
export class DonationsPeriodsCardComponent {
  private readonly alerts = inject(AlertService);
  private readonly donationsSvc = inject(DonationsService);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly state = inject(DonationsSettingsState);
  private readonly campaignContext = inject(CampaignContextService);
  protected readonly money = inject(WorkspaceCurrencyService);

  /** Each campaign has its own limits, so with more than one the card says whose limit a period is. */
  protected readonly hasSeveralCampaigns = computed(() => this.campaignContext.campaigns().length > 1);
  protected readonly openCampaigns = computed(() =>
    this.campaignContext.campaigns().filter((c) => c.status !== 'archived'),
  );
  private readonly pickedCampaignId = signal<string | null>(null);
  /** The campaign a new period is for: the one picked, or else the one being worked in. */
  protected readonly newPeriodCampaignId = computed(
    () => this.pickedCampaignId() ?? this.campaignContext.activeCampaignId(),
  );

  protected readonly donationLimit = this.state.donationLimit;

  // Donation periods
  protected readonly donationPeriods = this.state.donationPeriods;
  protected readonly periodsLoadFailed = this.state.periodsLoadFailed;
  protected readonly showAddPeriod = signal(false);
  protected readonly newPeriodName = signal('');
  protected readonly newPeriodStartDate = signal('');
  protected readonly newPeriodEndDate = signal('');
  protected readonly newPeriodLimit = signal<number | null>(DEFAULT_DONATION_LIMIT_DOLLARS);
  /** Binds the period-limit number input; native number parsing yields null when cleared. */
  protected readonly newPeriodLimitForm = form(this.newPeriodLimit, (p) => {
    min(p, 1);
  });
  protected readonly isSavingPeriod = signal(false);

  /** True when the fallback annual limit is cleared, zero, or negative — Number('') === 0, which
   * would otherwise save a $0 limit that refuses every donation. */
  protected readonly donationLimitInvalid = computed(() => {
    const limit = Number(this.donationLimit());
    return !Number.isFinite(limit) || limit <= 0;
  });

  protected pickCampaign(id: string): void {
    this.pickedCampaignId.set(id);
  }

  protected campaignName(period: DonationPeriod): string {
    return this.campaignContext.campaigns().find((c) => c.id === String(period.campaign_id))?.name ?? '';
  }

  /** Template-facing retry for the failed-load empty state. */
  protected retryLoadPeriods(): void {
    void this.state.loadPeriods();
  }

  protected async addPeriod() {
    const name = this.newPeriodName().trim();
    const start = this.newPeriodStartDate().trim();
    const limit = Number(this.newPeriodLimit());

    if (!name) {
      this.alerts.showError('Period name is required');
      return;
    }
    if (!start) {
      this.alerts.showError('Start date is required');
      return;
    }
    if (!limit || limit <= 0) {
      this.alerts.showError('Limit amount must be greater than 0');
      return;
    }

    const endDate = this.newPeriodEndDate().trim() || null;
    if (endDate && endDate <= start) {
      this.alerts.showError('End date must be after start date');
      return;
    }

    const campaignId = this.newPeriodCampaignId();
    this.isSavingPeriod.set(true);
    try {
      await this.donationsSvc.createDonationPeriod({
        name,
        start_date: start,
        end_date: endDate,
        limit_amount: dollarsToCents(limit),
        ...(campaignId ? { campaign_id: campaignId } : {}),
      });
      this.alerts.showSuccess(`Donation period "${name}" created`);
      this.newPeriodName.set('');
      this.newPeriodStartDate.set('');
      this.newPeriodEndDate.set('');
      this.newPeriodLimit.set(DEFAULT_DONATION_LIMIT_DOLLARS);
      this.showAddPeriod.set(false);
      await this.state.loadPeriods();
    } catch (err) {
      this.alerts.showError(err instanceof Error && err.message ? err.message : 'Failed to create donation period');
    } finally {
      this.isSavingPeriod.set(false);
    }
  }

  protected async togglePeriodActive(period: DonationPeriod, event: Event) {
    const toggle = event.target as HTMLInputElement;
    try {
      const changed = { ...period, is_active: !period.is_active };
      await this.donationsSvc.updateDonationPeriod({ id: changed.id, is_active: changed.is_active });
      // Kept here too, because the read below can fail, and the next change would then send this same value again.
      this.state.donationPeriods.update((periods) => periods.map((p) => (p.id === changed.id ? changed : p)));
      await this.state.loadPeriods();
    } catch (err) {
      // The period did not change, so Angular sees nothing to draw: put the switch back here.
      toggle.checked = period.is_active;
      this.alerts.showError(err instanceof Error && err.message ? err.message : 'Failed to update period');
    }
  }

  protected async deletePeriod(period: DonationPeriod) {
    const confirmed = await this.dialogs.confirm({
      title: `Delete period "${period.name}"?`,
      message: 'This cannot be undone. Existing donations collected during this period will not be affected.',
      confirmText: 'Delete',
      cancelText: 'Cancel',
      variant: 'danger',
    });
    if (!confirmed) return;
    try {
      await this.donationsSvc.deleteDonationPeriod(period.id);
      this.alerts.showSuccess('Period deleted');
      await this.state.loadPeriods();
    } catch (err) {
      this.alerts.showError(err instanceof Error && err.message ? err.message : 'Failed to delete period');
    }
  }

  protected formatDate(dateStr: string | null): string {
    if (!dateStr) return 'No end date';
    return this.parseDateOnly(dateStr).toLocaleDateString('en-CA', { year: 'numeric', month: 'short', day: 'numeric' });
  }

  /**
   * Parses a plain `YYYY-MM-DD` date (no time or zone, as `donation_periods.start_date`/
   * `end_date` are) as a local calendar date. `new Date(dateStr)` parses that same string as
   * UTC midnight, and formatting it back with `toLocaleDateString` re-renders it in the viewer's
   * timezone — for anyone west of UTC that shows the previous day.
   */
  private parseDateOnly(dateStr: string): Date {
    const [year, month, day] = dateStr.split('-').map(Number);
    return new Date(year ?? 1970, (month ?? 1) - 1, day ?? 1);
  }

  /** Today's calendar date as `YYYY-MM-DD` in the viewer's local timezone. `toISOString` (used
   * previously) gives the UTC date instead, which can be a day ahead of local near midnight. */
  private todayDateOnly(): string {
    const now = new Date();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    return `${now.getFullYear()}-${month}-${day}`;
  }

  protected isPeriodActive(period: DonationPeriod): boolean {
    const today = this.todayDateOnly();
    return period.is_active && period.start_date <= today && (!period.end_date || period.end_date >= today);
  }
}
