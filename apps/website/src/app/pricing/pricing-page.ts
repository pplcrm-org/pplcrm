import { Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  ANNUAL_MONTHS_FREE,
  annualPriceForQuantity,
  bracketIndexForSubscribers,
  cadenceLabel,
  emailCapForQuantity,
  CAMPAIGN_ADDON,
  EXTRA_SEAT_MONTHLY_PRICE,
  PLANS,
  PLANS_BY_KEY,
  maxQuantity,
  subscriberCapForQuantity,
  priceForQuantity,
} from '@common';
import type { BillingInterval, PlanDef } from '@common';

import { AudienceBar } from '../story/audience-bar';
import { ClosingBand } from '../story/closing-band';
import { NetworkHero } from '../story/network-hero';
import { CurrencyService } from '../ui/currency.service';
import { CurrencySwitcher } from '../ui/currency-switcher';
import { SiteFooter } from '../ui/site-footer';
import { SiteHeader } from '../ui/site-header';
import { SIGNUP_URL } from '../ui/site-nav';
import {
  CONTACT_CHOICES,
  DOOR_ROWS,
  INBOX_USERS,
  MAX_COMPARED_CONTACTS,
  needRows,
  PRICES_CHECKED_ON,
  PRICE_SOURCES,
} from './separate-tools-content';

// Price the same subscriber brackets as checkout, including the largest Movement tier.
const SLIDER_STOPS = [
  ...new Set(
    PLANS.flatMap((plan) => (plan.displayed ? (plan.pricing?.brackets.map((bracket) => bracket.upTo) ?? []) : [])),
  ),
].sort((a, b) => a - b);

/** Ridings and districts come from mapped addresses, and mapping one takes a lookup. The boundary
 * maps themselves come with Movement or the Campaign add-on. */
const LOOKUPS_LINE = `Riding or district for ${PLANS_BY_KEY.movement.addressLookups} new addresses a month`;

/** What each plan card lists. The staff users come from plans.ts; the rest mirrors GATED_FEATURES
 * there, so a feature that changes plans changes here too (pplcrm-website-claims). */
const CARD_LINES: Readonly<Record<string, readonly string[]>> = {
  grassroots: ['Newsletters and automations', 'Lists, forms and donations', 'Volunteers and events'],
  movement: ['Everything in Grassroots', 'Shared inbox for your team', LOOKUPS_LINE],
};

const BYTES_PER_GB = 1024 ** 3;

/** The contacts the comparison starts with. Most lists hold more people than those who subscribe. */
const FIRST_CONTACTS = 10_000;

@Component({
  selector: 'pc-pricing-page',
  imports: [RouterLink, SiteHeader, SiteFooter, CurrencySwitcher, AudienceBar, NetworkHero, ClosingBand],
  templateUrl: './pricing-page.html',
  styleUrl: './pricing-page.css',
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

  /** The plans on sale. The add-on goes with either of them, and Free has a card of its own. */
  protected readonly tiers: readonly PlanDef[] = PLANS.filter((plan) => plan.displayed && plan.purchasable);
  protected readonly free = PLANS_BY_KEY.free;
  protected readonly movement = PLANS_BY_KEY.movement;
  protected readonly grassroots = PLANS_BY_KEY.grassroots;
  protected readonly addon = CAMPAIGN_ADDON;
  protected readonly extraUserPrice = computed(() => this.currency.format(EXTRA_SEAT_MONTHLY_PRICE));
  protected readonly addonPrice = computed(() => this.currency.format(CAMPAIGN_ADDON.monthlyPrice));

  protected readonly contactChoices = computed(() =>
    CONTACT_CHOICES.filter((contacts) => contacts >= this.subscribers()),
  );
  private readonly chosenContacts = signal(FIRST_CONTACTS);
  /** At least as many contacts as subscribers, whatever was chosen before the slider moved. */
  protected readonly contacts = computed(() => Math.max(this.chosenContacts(), this.subscribers()));
  /** Whether the list chosen for the comparison fits in the Free plan. */
  protected readonly freeCovers = computed(
    () => !this.overMax(this.free) && this.contacts() <= (this.free.contacts ?? Number.POSITIVE_INFINITY),
  );
  /** The prices of each job. Null for a list longer than the other companies publish prices for. */
  protected readonly needs = computed(() =>
    this.subscribers() > MAX_COMPARED_CONTACTS ? null : needRows(this.subscribers(), this.contacts()),
  );
  /** "$60, $150, $259 and $349": the separate tools with only the subscribers in Mailchimp. */
  protected readonly lowerPrices = computed(() => {
    const prices = (this.needs() ?? []).map((row) => this.price(row.toolsPriceSubscribersOnly));
    return `${prices.slice(0, -1).join(', ')} and ${prices.at(-1)}`;
  });
  protected readonly maxCompared = MAX_COMPARED_CONTACTS.toLocaleString('en-US');
  protected readonly freeEmails = emailCapForQuantity('free', 1).toLocaleString('en-US');
  protected readonly doorRows = DOOR_ROWS;
  protected readonly sources = PRICE_SOURCES;
  protected readonly inboxUsers = INBOX_USERS;
  protected readonly checkedOn = PRICES_CHECKED_ON;
  protected readonly closing = {
    heading: 'Try the paid features first',
    body: 'Try them with sample data. You can choose a plan when you’re ready to send email or connect your accounts.',
  };

  /** Billing interval the plan cards price at. Monthly first, because the add-on, the extra users
   * and the comparison below are monthly prices and have to add up with the cards. */
  protected readonly interval = signal<BillingInterval>('month');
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

  protected onContacts(event: Event): void {
    if (event.target instanceof HTMLSelectElement) this.chosenContacts.set(Number(event.target.value));
  }

  protected storage(plan: PlanDef): string {
    return `${Number(plan.storageBytes) / BYTES_PER_GB} GB`;
  }

  protected cardLines(plan: PlanDef): readonly string[] {
    return CARD_LINES[plan.key] ?? [];
  }

  protected price(usd: number): string {
    return this.currency.format(usd);
  }

  protected count(value: number | null): string {
    return (value ?? 0).toLocaleString('en-US');
  }

  protected setInterval(interval: BillingInterval): void {
    this.interval.set(interval);
  }

  /** Live price at the slider's subscriber count, formatted in the active display currency.
   * On annual, paid tiers show the rounded monthly-equivalent of the annual total (`$24` —
   * the exact total renders alongside via `annualNote`, with the rounding disclaimer below
   * the cards). */
  protected priceLabel(plan: PlanDef): string {
    const index = bracketIndexForSubscribers(plan.key, this.subscribers());
    if (index === null) return 'Contact us';
    if (this.interval() === 'year' && plan.purchasable) {
      return this.currency.formatMonthlyEquivalent(annualPriceForQuantity(plan.key, index));
    }
    return this.currency.format(priceForQuantity(plan.key, index));
  }

  /** The card's cadence line ('per month' / 'per month, billed annually'). */
  protected cadence(plan: PlanDef): string {
    return cadenceLabel(plan, this.interval());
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

  /** The slider sits past this tier's largest bracket (Grassroots above 100,000). */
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
}
