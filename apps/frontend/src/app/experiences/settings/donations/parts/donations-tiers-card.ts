import { Component, computed, inject, signal } from '@angular/core';
import { FormField, form, max, min } from '@angular/forms/signals';
import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { Table } from '@uxcommon/components/table/table';

import { WorkspaceCurrencyService } from '../../../../shared/services/currency.service';
import { DonationsSettingsState } from '../donations-settings.state';

/**
 * The "Tax Credit Tiers" card of the donations settings page: the table of tiers, the
 * plain-language summary of them, and the form that adds a tier.
 *
 * The tiers are in `DonationsSettingsState`: adding or deleting one here changes that list, and
 * the page's Save and Reset read and reload it there. Nothing in this card makes a request.
 *
 * The host element is a block with no styling of its own, so it takes the place of the card as a
 * child of the page's `space-y-8` container and receives the same spacing the card had.
 *
 * `donations-settings.css` hides the native spinner arrows on this card's two number fields. The
 * stylesheet is loaded here because a component's styles do not reach markup in another component.
 */
@Component({
  selector: 'pc-donations-tiers-card',
  imports: [FormField, Icon, Table],
  templateUrl: './donations-tiers-card.html',
  styleUrl: '../donations-settings.css',
  host: { class: 'block' },
})
export class DonationsTiersCardComponent {
  private readonly alerts = inject(AlertService);
  private readonly state = inject(DonationsSettingsState);
  protected readonly money = inject(WorkspaceCurrencyService);

  protected readonly taxCreditTiers = this.state.taxCreditTiers;

  // Tiers editing inputs
  protected readonly newLimit = signal<number | null>(null);
  protected readonly newLimitForm = form(this.newLimit, (p) => {
    min(p, 1);
  });
  protected readonly newRate = signal<number | null>(null);
  protected readonly newRateForm = form(this.newRate, (p) => {
    min(p, 0);
    max(p, 100);
  });

  // Plain-language calculation summary
  protected readonly taxCreditSummary = computed(() => {
    const sorted = [...this.taxCreditTiers()].sort((a, b) => a.limit - b.limit);
    if (sorted.length === 0) {
      return ['No tax credit tiers defined. Donations will not receive any tax credit.'];
    }

    const lines: string[] = [];
    let previousLimit = 0;

    for (let i = 0; i < sorted.length; i++) {
      const tier = sorted[i]!;
      const ratePct = this.formatRatePercent(tier.rate);

      if (i === 0) {
        lines.push(`${ratePct}% credit on the first ${this.money.formatUnits(tier.limit)} donated.`);
      } else {
        const range = `${this.money.formatUnits(previousLimit + 1)} to ${this.money.formatUnits(tier.limit)}`;
        lines.push(
          `${ratePct}% credit on the next ${this.money.formatUnits(tier.limit - previousLimit)} donated (amounts from ${range}).`,
        );
      }
      previousLimit = tier.limit;
    }

    lines.push(`0% credit on any amounts exceeding ${this.money.formatUnits(previousLimit)}.`);
    return lines;
  });

  /** Formats a stored fractional rate (e.g. 0.145) as a percentage, rounded to hundredths of a
   * percent — avoids IEEE-754 remainders like "14.499999999999998" from a plain `rate * 100`
   * while (unlike a whole-number `Math.round`) still showing a 14.5% tier as 14.5%, not 14%. */
  protected formatRatePercent(rate: number): string {
    return `${Math.round(rate * 10000) / 100}`;
  }

  protected addTier() {
    const limit = this.newLimit();
    const rateInput = this.newRate();

    if (limit === null || limit <= 0) {
      this.alerts.showError('Limit must be greater than 0');
      return;
    }
    if (rateInput === null || rateInput < 0 || rateInput > 100) {
      this.alerts.showError('Rate must be between 0% and 100%');
      return;
    }

    const rate = rateInput / 100;

    const current = this.taxCreditTiers();
    if (current.some((t) => t.limit === limit)) {
      this.alerts.showError('A tier with this limit already exists');
      return;
    }

    const updated = [...current, { limit, rate }].sort((a, b) => a.limit - b.limit);
    this.taxCreditTiers.set(updated);

    this.newLimit.set(null);
    this.newRate.set(null);
  }

  protected removeTier(index: number) {
    const updated = this.taxCreditTiers().filter((_, i) => i !== index);
    this.taxCreditTiers.set(updated);
  }
}
