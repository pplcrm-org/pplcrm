import { Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { CAMPAIGN_ADDON, PLANS_BY_KEY, subscriberCapForQuantity } from '@common';
import type { OrgMode } from '@common';

import { EXAMPLES, GENERAL_EXAMPLE, PriceChoices } from '../pricing/price-choices';
import { CONTACT_STOPS, PeopleInput } from '../pricing/people-input';
import { ownCosts } from '../pricing/price-math';
import { SUBSCRIBER_STOPS, conversionNote, monthlyPriceText, people, whoCounts } from '../pricing/price-text';
import { CurrencyService } from '../ui/currency.service';

const MONTHS_IN_YEAR = 12;
const NO_BREAK_SPACE = '\u00a0';

/**
 * The price of the work this page is about, for the visitor's list: the plan that has it, with the add-on
 * where the work needs one. /pricing opens with the numbers that were entered here.
 */
@Component({
  selector: 'pc-price-band',
  imports: [RouterLink, PeopleInput],
  host: { class: 'block' },
  template: `
    <section class="story story-wrap px-6 py-16 md:py-24">
      <h2 class="story-display story-display-sm max-w-[980px]">{{ headline() }}</h2>
      <p class="mt-5 max-w-[720px] text-xl leading-normal">
        Keep everyone in your database. Only newsletter subscribers count toward your price.
      </p>
      <div class="mt-9 grid gap-5 lg:grid-cols-[1.2fr_1fr]">
        <div class="flex flex-col gap-7 rounded-[28px] bg-mist p-[clamp(22px,3vw,36px)]">
          <pc-people-input
            inputId="home-contacts"
            label="Total contacts"
            [value]="choices.contacts()"
            [stops]="contactStops"
            (valueChange)="choices.setContacts($event)"
          />
          <pc-people-input
            inputId="home-subscribers"
            label="Newsletter subscribers"
            [value]="choices.subscribers()"
            [stops]="subscriberStops"
            (valueChange)="choices.setSubscribers($event)"
          />
          <p class="font-semibold" aria-live="polite">{{ counted() }}</p>
        </div>
        <div class="flex flex-col justify-center rounded-[28px] bg-mint p-[clamp(22px,3vw,36px)]" data-price>
          @if (cost(); as price) {
            <h3 class="text-xl font-bold">{{ price.name }}</h3>
            <p class="flex flex-wrap items-baseline gap-x-2.5">
              <span class="text-[clamp(56px,7vw,84px)] font-extrabold leading-none tracking-[-0.05em] tabular-nums">{{
                price.total
              }}</span>
              <span class="text-lg">a month, {{ unit() }}</span>
            </p>
            @if (price.parts) {
              <p class="mt-3 font-semibold leading-normal">{{ price.parts }}</p>
            }
            <p class="mt-3 leading-normal">{{ price.why }}</p>
          } @else {
            <h3 class="text-xl font-bold">Your list is longer than our largest plan</h3>
            <p class="mt-3 leading-normal">
              Write to <a class="underline" href="mailto:hello@pplcrm.com">hello&#64;pplcrm.com</a> for a price.
            </p>
          }
        </div>
      </div>
      <div class="mt-7 flex flex-wrap items-center gap-x-7 gap-y-4">
        <a
          routerLink="/pricing"
          class="btn btn-lg rounded-[10px] border-night bg-night text-[17px] font-bold text-white hover:bg-night-soft"
          >Calculate your price</a
        >
        <a routerLink="/pricing" fragment="separate-tools" class="story-more text-[17px] text-primary"
          >See what separate tools cost for the same work →</a
        >
      </div>
      <ul class="mt-7 flex max-w-[900px] flex-col gap-1.5 text-[16px] leading-normal">
        @for (step of steps(); track step.name) {
          <li>
            <b>{{ step.name }}.</b> {{ step.text }}
          </li>
        }
      </ul>
      <p class="mt-3 text-[15px] text-base-content/75">
        Billed in US dollars plus applicable taxes, {{ billed() }}. {{ note() }}
      </p>
    </section>
  `,
})
export class PriceBand {
  /** The organization of the page, whose work decides which plan the price is for. */
  public readonly audience = input<OrgMode | null>(null);
  /** What Movement and the add-on bring, in the words of the page's audience. */
  public readonly movement = input.required<string>();
  public readonly campaign = input.required<string>();

  protected readonly choices = inject(PriceChoices);
  private readonly currency = inject(CurrencyService);

  protected readonly contactStops = CONTACT_STOPS;
  protected readonly subscriberStops = SUBSCRIBER_STOPS;
  protected readonly counted = computed(() => whoCounts(this.choices.contacts(), this.choices.subscribers()));
  protected readonly note = computed(() => conversionNote(this.currency));
  protected readonly billed = computed(() => (this.choices.interval() === 'year' ? 'yearly' : 'monthly'));
  /** The number beside the price says which money it is in, so nobody reads a US price as their own. */
  protected readonly unit = computed(() =>
    this.currency.isConverted() ? `estimated in ${this.currency.currency()}` : 'in US dollars',
  );

  private readonly needs = computed(() => {
    const audience = this.audience();
    return (audience ? EXAMPLES[audience] : GENERAL_EXAMPLE).needs;
  });

  /** The plan this page's work needs, and the add-on with it, as one monthly price. Null past the largest plan. */
  protected readonly cost = computed(() => {
    const needs = this.needs();
    const lines = ownCosts(this.choices.question(needs));
    const [plan, ...extras] = lines ?? [];
    if (!plan) return null;
    // On annual billing the plan is shown as its rounded monthly share, as on /pricing.
    const shown = (line: typeof plan): number =>
      line === plan && this.choices.interval() === 'year'
        ? Math.round(this.currency.convert(line.perYear ?? 0) / MONTHS_IN_YEAR)
        : this.currency.convert(line.perMonth ?? 0);
    const text = (line: typeof plan): string => `${line.name} ${this.currency.formatConverted(shown(line))}`;
    const all = [plan, ...extras];
    return {
      name: all.map((line) => line.name).join(' with the '),
      total: this.currency.formatConverted(all.reduce((sum, line) => sum + shown(line), 0)),
      parts: extras.length > 0 ? all.map(text).join(' + ') : '',
      why: needs.inbox
        ? 'Movement is the plan with the shared inbox.'
        : needs.campaign
          ? 'Canvassing and deliveries need the add-on, which you pay for by the month.'
          : this.freeLine,
    };
  });

  protected readonly headline = computed(() => {
    const [contacts, subscribers] = [this.choices.contacts(), this.choices.subscribers()];
    const total = this.cost()?.total;
    // Lines break between the facts, never inside one.
    return [
      `${people(contacts)} ${contacts === 1 ? 'contact' : 'contacts'}.`,
      `${people(subscribers)} ${subscribers === 1 ? 'subscriber' : 'subscribers'}.`,
      ...(total ? [`${total} a month.`] : []),
    ]
      .map((fact) => fact.replaceAll(' ', NO_BREAK_SPACE))
      .join(' ');
  });

  /** The other prices worth knowing: what the page's work costs without its extra, and what the next step brings. */
  protected readonly steps = computed(() => {
    const needs = this.needs();
    const price = (plan: 'grassroots' | 'movement'): string => {
      const text = monthlyPriceText(this.currency, plan, this.choices.subscribers(), this.choices.interval());
      return text ? `, ${text} a month` : '';
    };
    const addon = `${CAMPAIGN_ADDON.name}, ${this.currency.format(CAMPAIGN_ADDON.monthlyPrice)} a month more`;
    return [
      ...(needs.inbox
        ? [
            {
              name: `Grassroots${price('grassroots')}`,
              text: 'Everything on this page except the shared inbox and finding ridings.',
            },
          ]
        : [{ name: `Movement${price('movement')}`, text: this.movement() }]),
      { name: addon, text: this.campaign() },
      ...(needs.inbox || needs.campaign ? [{ name: 'Free', text: this.freeLine }] : []),
    ];
  });

  private readonly freeLine = `The Free plan covers up to ${people(PLANS_BY_KEY.free.contacts ?? 0)} contacts and ${people(subscriberCapForQuantity('free', 1))} subscribers. It has newsletters, but no donations, forms or events.`;
}
