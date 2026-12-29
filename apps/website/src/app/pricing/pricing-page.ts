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
import type { BillingInterval, FeatureMatrixRow, PlanDef } from '@common';

import { AudienceBar } from '../story/audience-bar';
import { ClosingBand } from '../story/closing-band';
import { NetworkHero } from '../story/network-hero';
import { CurrencyService } from '../ui/currency.service';
import { CurrencySwitcher } from '../ui/currency-switcher';
import { SiteFooter } from '../ui/site-footer';
import { SiteHeader } from '../ui/site-header';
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

/** The lowest plan that has the feature, or null for a limit that every plan states in words. */
function firstPlanWith(row: FeatureMatrixRow): MatrixPlanKey | null {
  const { free, grassroots, movement } = row.values;
  if (free === true) return 'free';
  if (grassroots === true) return 'grassroots';
  return movement === true ? 'movement' : null;
}

const MATRIX_ROWS: readonly FeatureMatrixRow[] = FEATURE_MATRIX.flatMap((group) => group.rows);
/** No verified custom report builder, code editor or conditional content editor. */
const NOT_ADVERTISED = ['Custom reports', 'Custom-coded templates', 'Dynamic content'];

/** Plainer names for some of the shared matrix rows. */
const FEATURE_LABELS: Readonly<Record<string, string>> = {
  'AI deliverability check on every send': 'Newsletter content checks',
  'People CRM': 'Contact records',
  'CSV import/export': 'CSV import and export',
  'Send from your own verified domain': 'Send from your own domain',
  'Pre-built templates': 'Newsletter templates',
  'Email scheduling': 'Scheduled sending',
  'Role-based access': 'Staff permissions',
  'Demo workspace': 'Sample workspace',
  'Unlimited contacts & households': 'Unlimited contacts and households',
  'Shared inbox (Gmail & Microsoft mailbox sync)': 'Shared inbox for Gmail and Outlook',
  'Volunteer management (teams & events)': 'Volunteers, teams and events',
  'Lists (segments)': 'Lists',
  'Canvassing companion app': 'Canvassing app for volunteers',
  'Turf cutting': 'Dividing up the doors',
  'Walk lists & routes': 'Walk lists and routes',
  'Deliveries companion app': 'Delivery app for volunteers',
  'Route optimization': 'Delivery route planning',
  'Delivery monitoring': 'Delivery progress',
  'Companion volunteer access & monitoring': 'Volunteer access controls',
  'Emailable subscribers': 'Email subscribers',
  'Emails / month': 'Emails per month',
  'Companion volunteers': 'Volunteers using the app',
};

/** One-line summary per plan. Mirrors the GATED_FEATURES split in plans.ts; if a feature moves
 * between tiers, update this wording too (pplcrm-website-claims). */
const STEP_UP_LABELS: Readonly<Record<string, string>> = {
  free: 'Keep track of people and households, import CSV files and send newsletters.',
  grassroots: 'Adds the shared inbox, forms, donations and volunteer shifts.',
  movement: 'Adds canvassing, deliveries and an app that works offline for your volunteers.',
};

/** The colors of a plan's top border. */
const PLAN_BORDERS: Readonly<Record<string, string>> = {
  free: 'border-sky',
  grassroots: 'border-primary',
  movement: 'border-mint',
};

@Component({
  selector: 'pc-pricing-page',
  imports: [RouterLink, SiteHeader, SiteFooter, CurrencySwitcher, AudienceBar, NetworkHero, ClosingBand],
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

  /** What each plan adds to the one before it. */
  protected readonly included = [
    { title: 'Every plan', key: 'free', card: 'bg-mist', chip: 'bg-white' },
    { title: 'Grassroots adds', key: 'grassroots', card: 'bg-night-soft text-white', chip: 'bg-night' },
    { title: 'Movement adds', key: 'movement', card: 'bg-night text-white', chip: 'bg-night-soft' },
  ].map((card) => ({
    ...card,
    features: MATRIX_ROWS.filter((row) => firstPlanWith(row) === card.key && !NOT_ADVERTISED.includes(row.label)).map(
      (row) => this.featureLabel(row.label),
    ),
  }));

  /** The comparison table: the limits, which the plans state in words. */
  protected readonly limits = MATRIX_ROWS.filter((row) => firstPlanWith(row) === null);
  protected readonly closing = {
    heading: 'Try the paid features first',
    body: 'Try them with sample data. You can choose a plan when you’re ready to send email or connect your accounts.',
  };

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

  protected featureLabel(label: string): string {
    return FEATURE_LABELS[label] ?? label;
  }

  protected planBorder(plan: PlanDef): string {
    return PLAN_BORDERS[plan.key] ?? 'border-sky';
  }

  /** The card's "what this tier adds" one-liner. */
  protected stepUpLabel(plan: PlanDef): string {
    return STEP_UP_LABELS[plan.key] ?? plan.blurb;
  }

  /** One cell of the limits table. */
  protected limitValue(row: FeatureMatrixRow, plan: PlanDef): string {
    const value = isMatrixPlanKey(plan.key) ? row.values[plan.key] : '';
    return value === 'Choose your region' ? 'Canada (US and EU requests recorded only)' : String(value);
  }
}
