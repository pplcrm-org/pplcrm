import { Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';

import { MAX_PUBLISHED_CONTACTS, PRICES_CHECKED_ON, SEPARATE_TOOL_SOURCES } from '../compare/vendor-prices';
import { CurrencyService } from '../ui/currency.service';
import { MAX_INBOX_USERS, PriceChoices } from './price-choices';
import {
  DONATION_FEE_PERCENT,
  MONTHS_IN_YEAR,
  fitsFree,
  ownCosts,
  sameNeeds,
  separateToolCosts,
  sumOf,
} from './price-math';
import type { CostLine, Needs } from './price-math';
import { conversionNote, people } from './price-text';

const NEWSLETTERS_ONLY: Needs = { newsletters: true, inbox: false, campaign: false };
/** The needs that the table always shows, from the smallest to all three. */
const USUAL_NEEDS: readonly Needs[] = [
  NEWSLETTERS_ONLY,
  { newsletters: true, inbox: true, campaign: false },
  { newsletters: true, inbox: false, campaign: true },
  { newsletters: true, inbox: true, campaign: true },
];

const NEED_CHOICES = [
  { key: 'newsletters', label: 'Newsletters' },
  { key: 'inbox', label: 'Shared inbox' },
  { key: 'campaign', label: 'Campaign tools' },
] as const satisfies readonly { key: keyof Needs; label: string }[];

const MAILCHIMP_CHOICES = [
  { value: 'subscribers', label: 'Only my newsletter subscribers' },
  { value: 'everyone', label: 'Everyone in my database' },
] as const;

function needLabel(needs: Needs): string {
  if (needs.newsletters && needs.inbox && needs.campaign) return 'Everything together';
  const parts = [
    ...(needs.newsletters ? ['newsletters and supporters'] : []),
    ...(needs.inbox ? ['shared inbox'] : []),
    ...(needs.campaign ? ['canvassing'] : []),
  ];
  const text = (needs.newsletters && parts.length > 1 ? ['newsletters', ...parts.slice(1)] : parts).join(' and ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

type Outcome =
  | { readonly kind: 'saves' | 'costs-more'; readonly amount: string }
  | { readonly kind: 'same' }
  | { readonly kind: 'no-own-price' }
  | { readonly kind: 'unknown'; readonly vendors: string };

/** What pplCRM costs beside separate tools for the same jobs, and what that comes to in a year. */
@Component({
  selector: 'pc-savings-comparison',
  imports: [RouterLink],
  templateUrl: './savings-comparison.html',
  styleUrl: './savings-comparison.css',
})
export class SavingsComparison {
  protected readonly choices = inject(PriceChoices);
  private readonly currency = inject(CurrencyService);

  protected readonly needChoices = NEED_CHOICES;
  protected readonly mailchimpChoices = MAILCHIMP_CHOICES;
  protected readonly maxInboxUsers = MAX_INBOX_USERS;
  protected readonly sources = SEPARATE_TOOL_SOURCES;
  protected readonly checkedOn = PRICES_CHECKED_ON.mailchimp;
  protected readonly feePercent = DONATION_FEE_PERCENT;
  protected readonly maxPublished = MAX_PUBLISHED_CONTACTS;
  protected readonly maxPublishedText = people(MAX_PUBLISHED_CONTACTS);
  protected readonly note = computed(() => conversionNote(this.currency));
  protected readonly contactsText = computed(() => people(this.choices.contacts()));
  protected readonly subscribersText = computed(() => people(this.choices.subscribers()));
  protected readonly yearly = computed(() => this.choices.interval() === 'year');
  protected readonly months = computed(() => {
    const months = this.choices.campaignMonths();
    if (months === MONTHS_IN_YEAR) return 'all year';
    return `for ${months} ${months === 1 ? 'month' : 'months'}`;
  });

  protected readonly nothingChosen = computed(() => {
    const needs = this.choices.needs();
    return !needs.newsletters && !needs.inbox && !needs.campaign;
  });

  /** The usual needs, after the visitor's own when those are not among them. */
  protected readonly rows = computed(() => {
    const chosen = this.choices.needs();
    const isUsual = this.nothingChosen() || USUAL_NEEDS.some((needs) => sameNeeds(needs, chosen));
    return [...(isUsual ? [] : [chosen]), ...USUAL_NEEDS].map((needs) => this.row(needs, sameNeeds(needs, chosen)));
  });
  protected readonly chosenRow = computed(() => this.rows().find((row) => row.chosen) ?? null);
  /** The table always has a paid plan, because it compares more than the Free plan does. */
  protected readonly freeIsEnough = computed(
    () =>
      sameNeeds(this.choices.needs(), NEWSLETTERS_ONLY) &&
      fitsFree(this.choices.contacts(), this.choices.subscribers()),
  );
  protected readonly someUnknown = computed(() => this.rows().some((row) => row.outcome.kind === 'unknown'));

  protected onUsers(event: Event): void {
    if (event.target instanceof HTMLInputElement && event.target.value !== '') {
      this.choices.setInboxUsers(Number(event.target.value));
    }
  }

  private row(needs: Needs, chosen: boolean) {
    const question = this.choices.question(needs);
    const own = ownCosts(question);
    const tools = separateToolCosts(question);
    return {
      label: needLabel(needs),
      chosen,
      own: { monthly: own ? this.total(own, 'perMonth') : null, parts: own ? this.parts(own) : [] },
      tools: { monthly: this.total(tools, 'perMonth'), parts: this.parts(tools) },
      ownYear: own ? this.total(own, 'perYear') : null,
      toolsYear: this.total(tools, 'perYear'),
      outcome: this.outcome(own, tools),
    };
  }

  private outcome(own: readonly CostLine[] | null, tools: readonly CostLine[]): Outcome {
    if (!own) return { kind: 'no-own-price' };
    const toShown = (usd: number): number => this.currency.convert(usd);
    const ownYear = sumOf(own, 'perYear', toShown);
    const toolsYear = sumOf(tools, 'perYear', toShown);
    if (ownYear === null || toolsYear === null) {
      const vendors = tools.filter((line) => line.perYear === null).map((line) => line.name.split(' ')[0]);
      return { kind: 'unknown', vendors: vendors.join(' and ') };
    }
    if (ownYear === toolsYear) return { kind: 'same' };
    return {
      kind: ownYear < toolsYear ? 'saves' : 'costs-more',
      amount: this.currency.formatConverted(Math.abs(toolsYear - ownYear)),
    };
  }

  private total(lines: readonly CostLine[], column: 'perMonth' | 'perYear'): string | null {
    const sum = sumOf(lines, column, (usd) => this.currency.convert(usd));
    return sum === null ? null : this.currency.formatConverted(sum);
  }

  private parts(lines: readonly CostLine[]): readonly { name: string; price: string }[] {
    return lines.map((line) => ({
      name: line.name,
      price: line.perMonth === null ? 'no published price' : this.currency.format(line.perMonth),
    }));
  }
}
