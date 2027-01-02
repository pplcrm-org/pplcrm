import { Component, computed, inject, input } from '@angular/core';
import {
  ANNUAL_PRICE_MULTIPLIER,
  EXTRA_SEAT_MONTHLY_PRICE,
  PLANS_BY_KEY,
  bracketIndexForSubscribers,
  emailCapForQuantity,
  maxQuantity,
  subscriberCapForQuantity,
} from '@common';
import type { PlanDef } from '@common';

import { CurrencyService } from '../ui/currency.service';
import { PriceChoices } from './price-choices';
import { DONATION_FEE_PERCENT, planPrice } from './price-math';
import { monthlyPriceText, people } from './price-text';

const BYTES_PER_GB = 1024 ** 3;
const storage = (plan: PlanDef): string => `${Number(plan.storageBytes) / BYTES_PER_GB} GB of file storage`;
const { free, grassroots, movement } = PLANS_BY_KEY;

const DONATION_FEE = `${DONATION_FEE_PERCENT}% platform fee, plus Stripe’s fees`;

/* What each plan includes, besides its numbers. It mirrors GATED_FEATURES in plans.ts, so a feature
 * that changes plans changes here too (pplcrm-website-claims). */

/** The three plans side by side, priced for the visitor's list. */
@Component({
  selector: 'pc-plan-cards',
  host: { class: 'block' },
  template: `
    <div class="grid items-start gap-5 lg:grid-cols-3">
      @for (card of cards(); track card.plan.key) {
        <article
          class="flex flex-col rounded-[28px] p-[clamp(22px,2.4vw,30px)]"
          [class]="card.plan.key === 'grassroots' ? 'bg-mint ring-4 ring-night' : 'border-2 border-[#b9d3e6]'"
          [attr.data-plan]="card.plan.key"
        >
          <h3 class="text-2xl font-bold tracking-[-0.02em]">{{ card.plan.name }}</h3>
          <p class="mt-1 leading-snug lg:min-h-11">{{ card.forWhom }}</p>
          <p class="mt-3 flex flex-wrap items-baseline gap-x-2">
            <span class="text-[clamp(44px,4.6vw,60px)] font-extrabold leading-none tracking-[-0.045em] tabular-nums">{{
              card.price
            }}</span>
            <span>{{ card.cadence }}</span>
          </p>
          <p class="mt-2 min-h-6 text-[15px]">{{ card.priceNote }}</p>
          @if (card.warning) {
            <p class="mt-3 rounded-xl bg-warning/30 px-3.5 py-2.5 text-[15px] font-semibold">{{ card.warning }}</p>
          }
          <a
            [href]="signupUrl()"
            class="btn mt-4 rounded-[10px] text-base font-bold"
            [class]="
              card.plan.key === 'grassroots'
                ? 'border-night bg-night text-white hover:bg-night-soft'
                : 'btn-outline border-night text-night'
            "
            [attr.aria-label]="'Start free, then choose ' + card.plan.name"
            >Start free</a
          >
          <ul class="mt-4 text-[16px] leading-snug">
            @for (line of card.lines; track line) {
              <li class="border-t border-night/20 py-2.5">{{ line }}</li>
            }
          </ul>
          <details class="border-t border-night/20 pt-2.5">
            <summary class="cursor-pointer py-1 font-semibold">More about {{ card.plan.name }}</summary>
            <ul class="mt-2 flex list-disc flex-col gap-1.5 pl-5 text-[15px] leading-normal">
              @for (line of card.more; track line) {
                <li>{{ line }}</li>
              }
            </ul>
          </details>
        </article>
      }
    </div>
  `,
})
export class PlanCards {
  public readonly signupUrl = input.required<string>();

  private readonly choices = inject(PriceChoices);
  private readonly currency = inject(CurrencyService);

  private readonly extraUser = computed(() => {
    const yearly = this.choices.interval() === 'year';
    const usd = EXTRA_SEAT_MONTHLY_PRICE * (yearly ? ANNUAL_PRICE_MULTIPLIER : 1);
    return `${this.currency.format(usd)} a ${yearly ? 'year' : 'month'}`;
  });

  protected readonly cards = computed(() => [
    {
      plan: free,
      forWhom: 'For a small group getting its contacts into one place.',
      price: this.currency.format(0),
      cadence: 'with no end date',
      priceNote: 'No credit card needed.',
      warning: this.freeWarning(),
      lines: [
        `Up to ${people(free.contacts ?? 0)} contacts and ${this.subscriberLimit(free)} subscribers`,
        `${people(emailCapForQuantity('free', 1))} emails a month`,
        `${free.seats} staff accounts`,
        'Contacts, households, tasks and newsletters',
      ],
      more: [
        'Lists, forms, donations, automations, volunteers and events need a paid plan.',
        'CSV import and export, and merging of duplicates.',
        `${storage(free)}, and community support.`,
      ],
    },
    {
      plan: grassroots,
      forWhom: 'For groups that raise money and work with volunteers.',
      ...this.paidPrice('grassroots'),
      lines: [
        'Unlimited contacts',
        this.emails(grassroots),
        `${grassroots.seats} staff accounts, with no option to add more`,
        `Donation pages: ${DONATION_FEE}`,
        'Automations, lists, forms, volunteers and events',
      ],
      more: [
        'Everything in Free.',
        `Up to ${this.subscriberLimit(grassroots)} subscribers.`,
        'Donation receipts, API access and webhooks.',
        'No shared inbox. That comes with Movement.',
        `${storage(grassroots)}, and email support.`,
      ],
    },
    {
      plan: movement,
      forWhom: 'For offices and teams that answer email together.',
      ...this.paidPrice('movement'),
      lines: [
        'Everything in Grassroots, with unlimited contacts',
        'Shared inbox for Gmail and Microsoft mailboxes',
        this.emails(movement),
        `${movement.seats} staff accounts, then ${this.extraUser()} each`,
        `Donation pages: ${DONATION_FEE}`,
      ],
      more: [
        `Up to ${this.subscriberLimit(movement)} subscribers.`,
        `Riding and district maps, for ${movement.addressLookups} households you open each month.`,
        'Response-time targets for email.',
        `${storage(movement)}, and priority support.`,
      ],
    },
  ]);

  /** Why the visitor's list doesn't fit on Free, or nothing when it does. */
  private freeWarning(): string {
    const over = [
      ...(this.choices.contacts() > (free.contacts ?? Number.POSITIVE_INFINITY)
        ? [`${people(this.choices.contacts())} contacts`]
        : []),
      ...(bracketIndexForSubscribers('free', this.choices.subscribers()) === null
        ? [`${people(this.choices.subscribers())} subscribers`]
        : []),
    ];
    return over.length > 0 ? `Too small for ${over.join(' and ')}. You need a paid plan.` : '';
  }

  private paidPrice(plan: 'grassroots' | 'movement'): {
    price: string;
    cadence: string;
    priceNote: string;
    warning: string;
  } {
    const [subscribers, interval] = [this.choices.subscribers(), this.choices.interval()];
    const price = planPrice(plan, subscribers, interval);
    const text = monthlyPriceText(this.currency, plan, subscribers, interval);
    if (!price || !text) {
      const limit = this.subscriberLimit(PLANS_BY_KEY[plan]);
      return {
        price: 'Too small',
        cadence: '',
        priceNote: `${PLANS_BY_KEY[plan].name} ends at ${limit} subscribers.`,
        warning: '',
      };
    }
    return {
      price: text,
      cadence: 'a month',
      priceNote:
        interval === 'year'
          ? `${this.currency.format(price.perYear)} for the year, paid up front`
          : `For ${people(subscribers)} subscribers, billed monthly`,
      warning: '',
    };
  }

  private emails(plan: PlanDef): string {
    const quantity = bracketIndexForSubscribers(plan.key, this.choices.subscribers());
    if (quantity === null) return `${plan.pricing?.emailsPerSubscriber} emails a month for each subscriber`;
    return `${people(emailCapForQuantity(plan.key, quantity))} emails a month`;
  }

  private subscriberLimit(plan: PlanDef): string {
    return people(subscriberCapForQuantity(plan.key, maxQuantity(plan.key)));
  }
}
