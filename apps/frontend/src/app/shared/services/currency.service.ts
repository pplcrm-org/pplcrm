import { computed, inject, Service } from '@angular/core';
import { type WorkspaceCurrency, formatMoney, toWorkspaceCurrency } from '@common';

import { SettingsService } from '../../experiences/settings/services/settings-service';

/** An amount in cents with the currency stored next to it. */
export interface CurrencyAmount {
  currency?: string | null;
  cents: number;
}

/**
 * Resolves the workspace transaction currency (Workspace → Organization) and formats money with
 * it. The sibling of {@link DateFormatService}, and for the same reason: money and dates are both
 * workspace facts, not viewer preferences.
 *
 * Before this existed, donations were charged in hardcoded `cad` while every grid formatted the
 * same numbers as `USD` — the app quoted one currency and billed another.
 */
@Service()
export class WorkspaceCurrencyService {
  private readonly settings = inject(SettingsService);

  /** The configured ISO-4217 code, falling back to the project default. */
  public readonly currency = computed<WorkspaceCurrency>(() =>
    toWorkspaceCurrency(this.settings.snapshotSignal()['organization.currency']),
  );

  /**
   * Format a minor-unit (cents) amount. Pass the currency stored with a gift, pledge or receipt: it
   * stays what the donor was charged in when the workspace setting changes. Without one, the amount
   * is a workspace amount.
   */
  public format(amountCents: number | null | undefined, currency?: string | null): string {
    return formatMoney(amountCents ?? 0, currency ? toWorkspaceCurrency(currency) : this.currency());
  }

  /** Add up stored amounts per currency, for example "$50.00 + US$7.00". */
  public formatTotals(amounts: readonly CurrencyAmount[]): string {
    const totals = new Map<string, number>();
    for (const { currency, cents } of amounts) {
      const code = currency ? toWorkspaceCurrency(currency) : this.currency();
      totals.set(code, (totals.get(code) ?? 0) + cents);
    }
    const shown = [...totals].filter(([, cents]) => cents !== 0);
    if (shown.length > 0) return shown.map(([currency, cents]) => this.format(cents, currency)).join(' + ');
    return this.format(0, totals.size === 1 ? [...totals.keys()][0] : null);
  }

  /** Format a major-unit (dollars) amount — for totals already divided down. */
  public formatUnits(amount: number | null | undefined): string {
    return formatMoney(Math.round((amount ?? 0) * 100), this.currency());
  }
}
