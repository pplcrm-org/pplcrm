import { Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { CAMPAIGN_ADDON, PLANS_BY_KEY, subscriberCapForQuantity } from '@common';

import { PriceChoices } from '../pricing/price-choices';
import { PriceHeadline } from '../pricing/price-headline';
import { CONTACT_STOPS, PeopleInput } from '../pricing/people-input';
import { SUBSCRIBER_STOPS, conversionNote, monthlyPriceText, people, whoCounts } from '../pricing/price-text';
import { CurrencyService } from '../ui/currency.service';

/** The price calculator in short. /pricing opens with the numbers that were entered here. */
@Component({
  selector: 'pc-price-band',
  imports: [RouterLink, PeopleInput],
  host: { class: 'block' },
  template: `
    <section class="story story-wrap px-6 py-16 md:py-24">
      <h2 class="story-display story-display-sm max-w-[980px]">{{ headline.headline() }}</h2>
      <p class="mt-5 max-w-[720px] text-xl leading-normal">
        Keep donors, volunteers, constituents and everyone else in one place. Only newsletter subscribers count toward
        your price.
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
        <div class="flex flex-col justify-center rounded-[28px] bg-mint p-[clamp(22px,3vw,36px)]">
          <h3 class="text-xl font-bold">{{ headline.planName() }}</h3>
          <p class="flex flex-wrap items-baseline gap-x-2.5">
            <span class="text-[clamp(56px,7vw,84px)] font-extrabold leading-none tracking-[-0.05em] tabular-nums">{{
              headline.price()
            }}</span>
            <span class="text-lg">a month</span>
          </p>
          <p class="mt-3 leading-normal">{{ freeLine }}</p>
        </div>
      </div>
      <div class="mt-7 flex flex-wrap items-center gap-x-7 gap-y-4">
        <a
          routerLink="/pricing"
          class="btn btn-lg rounded-[10px] border-night bg-night text-[17px] font-bold text-white hover:bg-night-soft"
          >Calculate your price</a
        >
        <a routerLink="/pricing" fragment="separate-tools" class="story-more text-[17px] text-primary"
          >Compare with other tools →</a
        >
      </div>
      <ul class="mt-7 flex max-w-[900px] flex-col gap-1.5 text-[16px] leading-normal">
        <li>
          <b>Movement{{ movementPrice() }}.</b> {{ movement() }}
        </li>
        <li>
          <b>{{ addonName }}, {{ addonPrice() }} a month.</b> {{ campaign() }}
        </li>
      </ul>
      <p class="mt-3 text-[15px] text-base-content/75">
        Billed in US dollars plus applicable taxes, {{ billed() }}. {{ note() }}
      </p>
    </section>
  `,
})
export class PriceBand {
  /** What Movement and the add-on bring, in the words of the page's audience. */
  public readonly movement = input.required<string>();
  public readonly campaign = input.required<string>();

  protected readonly choices = inject(PriceChoices);
  protected readonly headline = inject(PriceHeadline);
  private readonly currency = inject(CurrencyService);

  protected readonly contactStops = CONTACT_STOPS;
  protected readonly subscriberStops = SUBSCRIBER_STOPS;
  protected readonly counted = computed(() => whoCounts(this.choices.contacts(), this.choices.subscribers()));
  protected readonly note = computed(() => conversionNote(this.currency));
  protected readonly billed = computed(() => (this.choices.interval() === 'year' ? 'yearly' : 'monthly'));
  protected readonly movementPrice = computed(() => {
    const price = monthlyPriceText(this.currency, 'movement', this.choices.subscribers(), this.choices.interval());
    return price ? `, ${price} a month` : '';
  });
  protected readonly addonName = CAMPAIGN_ADDON.name;
  protected readonly addonPrice = computed(() => this.currency.format(CAMPAIGN_ADDON.monthlyPrice));
  protected readonly freeLine = `The Free plan covers up to ${people(PLANS_BY_KEY.free.contacts ?? 0)} contacts and ${people(subscriberCapForQuantity('free', 1))} subscribers. It has newsletters, but no donations, forms or events.`;
}
