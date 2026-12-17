import { Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  ANNUAL_MONTHS_FREE,
  annualPriceForQuantity,
  bracketIndexForSubscribers,
  cadenceLabel,
  emailCapForQuantity,
  FEATURE_MATRIX,
  PLANS,
  PLANS_BY_KEY,
  maxQuantity,
  subscriberCapForQuantity,
  priceForQuantity,
} from '@common';
import type { BillingInterval, FeatureMatrixGroup, FeatureMatrixRow, PlanDef } from '@common';

import { CurrencyService } from '../ui/currency.service';
import { CurrencySwitcher } from '../ui/currency-switcher';
import { SiteFooter } from '../ui/site-footer';
import { SiteHeader } from '../ui/site-header';
import { SiteIcon } from '../ui/site-icon';
import { SIGNUP_URL } from '../ui/site-nav';

// Price the same subscriber brackets as checkout, including the largest Movement tier.
const SLIDER_STOPS = [
  ...new Set(
    PLANS.flatMap((plan) => (plan.displayed ? (plan.pricing?.brackets.map((bracket) => bracket.upTo) ?? []) : [])),
  ),
].sort((a, b) => a - b);

/** The plan keys `FEATURE_MATRIX` carries values for (exactly the displayed plans). */
type MatrixPlanKey = keyof FeatureMatrixRow['values'];

function isMatrixPlanKey(key: string): key is MatrixPlanKey {
  return key === 'free' || key === 'grassroots' || key === 'movement';
}

/** A matrix row is "table stakes" when every displayed plan simply has it (all-true checks).
 * Those rows render as the compact included-everywhere strip, not as table rows. */
function isAllTrueRow(row: FeatureMatrixRow): boolean {
  return row.values.free === true && row.values.grassroots === true && row.values.movement === true;
}

/** One-line "what this tier adds" summary per plan card. Mirrors the GATED_FEATURES split in
 * plans.ts; if a feature moves between tiers, update this wording too (pplcrm-website-claims). */
const STEP_UP_LABELS: Readonly<Record<string, string>> = {
  free: 'Manage people and households, import CSV files and send newsletters.',
  grassroots: 'Adds the shared inbox, forms, donations and volunteer management.',
  movement: 'Adds canvassing, deliveries and offline companion apps.',
};

@Component({
  selector: 'pc-pricing-page',
  imports: [RouterLink, SiteHeader, SiteFooter, SiteIcon, CurrencySwitcher],
  templateUrl: './pricing-page.html',
})
export class PricingPage {
  protected readonly signupUrl = SIGNUP_URL;
  protected readonly mailto = 'mailto:hello@pplcrm.com';

  private readonly currency = inject(CurrencyService);
  protected readonly conversionNote = computed<string>(() => {
    const selected = this.currency.currency();
    if (selected === 'USD') return '';
    return this.currency.isConverted() ? `${selected} prices are estimates.` : 'Conversion unavailable. Showing USD.';
  });

  /** The self-service plans available through checkout. */
  protected readonly tiers: readonly PlanDef[] = PLANS.filter((plan) => plan.displayed);

  /** Features every plan includes (all-true matrix rows), shown once as a strip instead of
   * spending a table row on three identical checkmarks. */
  protected readonly includedEverywhere: readonly string[] = FEATURE_MATRIX.flatMap((group) =>
    group.rows
      .filter(
        (row) =>
          isAllTrueRow(row) &&
          // No verified custom report builder, code editor or conditional content editor.
          !['Custom reports', 'Custom-coded templates', 'Dynamic content'].includes(row.label),
      )
      .map((row) => row.label),
  );

  /** The comparison table: only groups and rows where plans actually differ. */
  protected readonly diffMatrix: readonly FeatureMatrixGroup[] = FEATURE_MATRIX.map((group) => ({
    category: group.category,
    rows: group.rows.filter((row) => !isAllTrueRow(row)),
  })).filter((group) => group.rows.length > 0);

  /** Billing interval the cards and comparison table price at. The marketing page defaults to
   * Annual (the in-app billing page keeps Monthly — see the plans.ts decision log). */
  protected readonly interval = signal<BillingInterval>('year');
  protected readonly annualBadge = `${ANNUAL_MONTHS_FREE} months free`;

  protected readonly maxStopIndex = SLIDER_STOPS.length - 1;
  protected readonly stopIndex = signal(0);
  protected readonly firstStop = this.maxSubscribersLabel(PLANS_BY_KEY.free);
  protected readonly lastStop = this.maxSubscribersLabel(PLANS_BY_KEY.movement);
  protected readonly subscribers = computed<number>(
    () => SLIDER_STOPS[this.stopIndex()] ?? subscriberCapForQuantity('free', 1),
  );
  protected readonly subscribersLabel = computed<string>(() => this.subscribers().toLocaleString('en-US'));

  protected onSlide(event: Event): void {
    const target = event.target;
    if (target instanceof HTMLInputElement) {
      this.stopIndex.set(Number(target.value));
    }
  }

  protected setInterval(interval: BillingInterval): void {
    this.interval.set(interval);
  }

  /** Live price at the slider's subscriber count, formatted in the active display currency.
   * On annual, paid tiers show the rounded monthly-equivalent of the annual total (`$24` —
   * the exact total renders alongside via `annualNote`, with the rounding disclaimer below
   * the cards); Free keeps its plain `$0` (nothing to bill annually). */
  protected priceLabel(plan: PlanDef): string {
    const index = bracketIndexForSubscribers(plan.key, this.subscribers());
    if (index === null) return 'Contact us';
    if (this.interval() === 'year' && plan.purchasable) {
      return this.currency.formatMonthlyEquivalent(annualPriceForQuantity(plan.key, index));
    }
    return this.currency.format(priceForQuantity(plan.key, index));
  }

  /** The card's cadence line ('per month' / 'per month, billed annually' / 'forever'). */
  protected cadence(plan: PlanDef): string {
    return plan.key === 'free' ? 'No subscription charge' : cadenceLabel(plan, this.interval());
  }

  /** "$290 per year" under an annual paid-tier price; null whenever
   * the plain monthly presentation applies (monthly interval, Free, out-of-ladder). */
  protected annualNote(plan: PlanDef): string | null {
    if (this.interval() !== 'year' || !plan.purchasable) return null;
    const index = bracketIndexForSubscribers(plan.key, this.subscribers());
    if (index === null) return null;
    const total = this.currency.format(annualPriceForQuantity(plan.key, index));
    return `${total} per year`;
  }

  /** The Free tier's $0, formatted in the active currency (shown when the slider sits above 1,000). */
  protected zeroPrice(): string {
    return this.currency.format(0);
  }

  /** The slider sits past this tier's largest bracket (Free above 1,000; Grassroots above 100,000). */
  protected overMax(plan: PlanDef): boolean {
    return bracketIndexForSubscribers(plan.key, this.subscribers()) === null;
  }

  protected monthlyAllowance(plan: PlanDef): string | undefined {
    const quantity = bracketIndexForSubscribers(plan.key, this.subscribers());
    return quantity == null ? undefined : emailCapForQuantity(plan.key, quantity).toLocaleString('en-US');
  }

  protected maxSubscribersLabel(plan: PlanDef): string {
    return subscriberCapForQuantity(plan.key, maxQuantity(plan.key)).toLocaleString('en-US');
  }

  // Keep the feature flags from the shared matrix while describing availability accurately.
  protected featureLabel(label: string): string {
    switch (label) {
      case 'API access & 300+ integrations':
        return 'API access and integrations';
      case 'AI deliverability check on every send':
        return 'Newsletter content checks';
      default:
        return label;
    }
  }

  /** The card's "what this tier adds" one-liner. */
  protected stepUpLabel(plan: PlanDef): string {
    return STEP_UP_LABELS[plan.key] ?? plan.blurb;
  }

  /** One matrix cell: true = included, false = not included, string = text value. */
  protected matrixValue(row: FeatureMatrixRow, plan: PlanDef): boolean | string {
    if (!isMatrixPlanKey(plan.key)) return false;
    const value = row.values[plan.key];
    return value === 'Choose your region' ? 'Canada (US and EU requests recorded only)' : value;
  }
}
