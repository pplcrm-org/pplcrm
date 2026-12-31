import { Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { CAMPAIGN_ADDON } from '@common';

import { CurrencyService } from '../ui/currency.service';
import { PriceChoices } from './price-choices';
import { MONTHS_IN_YEAR, ownCosts, sumOf } from './price-math';

const MONTH_WORDS = 'one two three four five six seven eight nine ten eleven twelve'.split(' ');

/** The Campaign add-on: what it brings, and what a season of it costs on top of the plan. */
@Component({
  selector: 'pc-campaign-calculator',
  imports: [RouterLink],
  host: { class: 'block' },
  template: `
    <div class="grid gap-x-14 gap-y-8 rounded-[28px] bg-mist p-[clamp(24px,4vw,44px)] lg:grid-cols-2">
      <div>
        <h2 class="story-panel-title">Running a campaign?</h2>
        <p class="mt-4 text-lg leading-normal">
          Add canvassing, lawn signs, deliveries and the volunteer app for {{ addonPrice() }} a month. Remove it after
          election day and keep your canvassing history.
        </p>
        <ul class="mt-5 grid gap-x-6 gap-y-2 text-[16px] leading-snug sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
          @for (line of included; track line) {
            <li class="flex gap-2.5">
              <svg viewBox="0 0 24 24" width="20" height="20" class="mt-px shrink-0 text-secondary" aria-hidden="true">
                <path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.5" />
              </svg>
              {{ line }}
            </li>
          }
        </ul>
        <p class="mt-5 text-[15px] leading-normal">
          Sold by the month with Grassroots or Movement, also on annual billing. Cancel in any month and keep it until
          the paid month ends. Volunteers can get links and codes by email or by text. Texts stop at 500 a day and 1,500
          a month, and we can raise that if you write to us a few days before a large drive.
          <a routerLink="/canvassing" class="font-semibold text-primary hover:underline">See how canvassing works</a>
        </p>
      </div>

      <div class="rounded-[22px] bg-white p-[clamp(20px,2.6vw,30px)]">
        <label class="flex cursor-pointer items-center justify-between gap-4 text-lg font-bold">
          Add it to my price
          <input
            type="checkbox"
            class="toggle toggle-primary"
            [checked]="on()"
            (change)="choices.setNeed('campaign', !on())"
          />
        </label>
        <fieldset class="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
          <legend class="float-left mr-1 font-semibold">With</legend>
          @for (plan of plans; track plan.name) {
            <label class="flex min-h-8 cursor-pointer items-center gap-2">
              <input
                type="radio"
                name="campaign-plan"
                class="radio radio-primary radio-sm"
                [checked]="choices.needs().inbox === plan.inbox"
                (change)="choices.setNeed('inbox', plan.inbox)"
              />
              {{ plan.name }}
            </label>
          }
        </fieldset>
        <label for="campaign-months" class="mt-4 block font-semibold">
          Months of campaign tools this year:
          <span class="tabular-nums">{{ choices.campaignMonths() }}</span>
        </label>
        <input
          id="campaign-months"
          type="range"
          min="1"
          step="1"
          class="range range-primary range-sm mt-2.5 w-full"
          [max]="maxMonths"
          [value]="choices.campaignMonths()"
          [attr.aria-valuetext]="monthsText(choices.campaignMonths())"
          (input)="onMonths($event)"
        />
        <div aria-live="polite">
          @if (costs(); as cost) {
            <dl class="mt-5 text-[16px] tabular-nums">
              @for (line of cost.lines; track line.name) {
                <div class="flex justify-between gap-4 border-t border-[#b9d3e6] py-2.5">
                  <dt>{{ line.name }}, {{ line.period }}</dt>
                  <dd class="font-semibold">{{ line.total }}</dd>
                </div>
              }
              <div class="flex justify-between gap-4 border-t-2 border-night py-2.5 text-lg font-bold">
                <dt>Total for the year</dt>
                <dd>{{ cost.total }}</dd>
              </div>
            </dl>
            <p class="mt-2 text-lg font-bold leading-snug">
              @if (on()) {
                Your {{ campaignLength() }} campaign costs an additional {{ cost.campaign }}.
              } @else {
                {{ article() }} {{ campaignLength() }} campaign would cost an additional {{ cost.campaign }}.
              }
            </p>
            @if (on()) {
              <p class="mt-1.5 text-[15px]">{{ cost.monthly }}</p>
            }
          } @else {
            <p class="mt-5">Your list is longer than our largest plan. Email hello&#64;pplcrm.com for a price.</p>
          }
        </div>
      </div>
    </div>
  `,
})
export class CampaignCalculator {
  protected readonly choices = inject(PriceChoices);
  private readonly currency = inject(CurrencyService);

  protected readonly maxMonths = MONTHS_IN_YEAR;
  protected readonly plans = [
    { name: 'Grassroots', inbox: false },
    { name: 'Movement (shared inbox)', inbox: true },
  ] as const;
  protected readonly included = [
    'Canvassing that works offline',
    'Printed walk sheets and turfs',
    'Lawn sign requests and deliveries',
    'Riding and district maps',
    'Volunteer app for unlimited users',
    `${CAMPAIGN_ADDON.seats} more staff accounts`,
    'Past results to view and export after you cancel',
  ];
  protected readonly on = computed(() => this.choices.needs().campaign);
  protected readonly addonPrice = computed(() => this.currency.format(CAMPAIGN_ADDON.monthlyPrice));
  protected readonly campaignLength = computed(() => `${MONTH_WORDS[this.choices.campaignMonths() - 1]}-month`);

  protected readonly article = computed(() => (this.campaignLength().startsWith('e') ? 'An' : 'A'));

  protected readonly costs = computed(() => {
    const yearly = this.choices.interval() === 'year';
    // The plan itself always counts, whichever tools were ticked in the comparison.
    const lines = ownCosts(this.choices.question({ ...this.choices.needs(), newsletters: true }));
    if (!lines) return null;
    const toShown = (usd: number): number => this.currency.convert(usd);
    const shown = (usd: number | null): string => this.currency.formatConverted(usd ?? 0);
    const plan = lines.filter((line) => line.name !== CAMPAIGN_ADDON.name);
    const during = shown(sumOf(lines, 'perMonth', toShown));
    const after = shown(sumOf(plan, 'perMonth', toShown));
    const season =
      this.choices.campaignMonths() === MONTHS_IN_YEAR
        ? `That comes to ${during} a month.`
        : `That comes to ${during} a month during the campaign and ${after} a month for the rest of the year.`;
    return {
      lines: lines.map((line) => ({
        name: line.name,
        period: yearly && plan.includes(line) ? 'billed yearly' : this.monthsText(line.months),
        total: this.currency.format(line.perYear ?? 0),
      })),
      total: shown(sumOf(lines, 'perYear', toShown)),
      campaign: this.currency.format(CAMPAIGN_ADDON.monthlyPrice * this.choices.campaignMonths()),
      monthly: season,
    };
  });

  protected monthsText(months: number): string {
    return months === 1 ? '1 month' : `${months} months`;
  }

  protected onMonths(event: Event): void {
    if (event.target instanceof HTMLInputElement) this.choices.campaignMonths.set(Number(event.target.value));
  }
}
