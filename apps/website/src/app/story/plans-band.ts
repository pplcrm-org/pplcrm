import { Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { CAMPAIGN_ADDON, PLANS_BY_KEY, emailCapForQuantity, priceForQuantity, subscriberCapForQuantity } from '@common';

/** The plans and the add-on in short, with prices and limits read from the billing plans. */
@Component({
  selector: 'pc-plans-band',
  imports: [RouterLink],
  host: { class: 'block' },
  template: `
    <section class="story story-wrap px-6 py-20 md:py-[104px]">
      <h2 class="story-display max-w-[900px]">You pay for your subscribers, not for everyone you know</h2>
      <div class="mt-14 grid gap-x-8 gap-y-12 sm:grid-cols-2 xl:grid-cols-4">
        <div class="border-t-4 border-sky pt-6">
          <h3 class="text-xl font-bold">Free</h3>
          <div class="story-price">$0</div>
          <p class="mt-3 text-lg leading-normal">
            For {{ seats }} staff, with up to {{ contacts }} contacts, {{ subscribers }} subscribers and
            {{ sends }} emails a month.
          </p>
        </div>
        <div class="border-t-4 border-primary pt-6">
          <h3 class="text-xl font-bold">Grassroots, from</h3>
          <div class="story-price">{{ '$' + grassrootsPrice }}</div>
          <p class="mt-3 text-lg leading-normal">{{ grassroots() }}</p>
        </div>
        <div class="border-t-4 border-mint pt-6">
          <h3 class="text-xl font-bold">Movement, from</h3>
          <div class="story-price">{{ '$' + movementPrice }}</div>
          <p class="mt-3 text-lg leading-normal">{{ movement() }}</p>
        </div>
        <div class="border-t-4 border-night pt-6">
          <h3 class="text-xl font-bold">{{ addon.name }}</h3>
          <div class="story-price">{{ '+$' + addon.monthlyPrice }}</div>
          <p class="mt-3 text-lg leading-normal">{{ campaign() }}</p>
        </div>
      </div>
      <div class="mt-12 flex flex-wrap items-center gap-x-7 gap-y-4">
        <a routerLink="/pricing" class="btn btn-outline btn-lg rounded-field text-base">Calculate your price</a>
        <p class="text-base-content/75">
          On paid plans, all your other contacts are free. Prices are in US dollars per month. Paid plans cost more as
          your subscriber count grows. The add-on goes with either paid plan.
          <a routerLink="/pricing" fragment="separate-tools" class="font-semibold text-primary hover:underline"
            >Compare the cost of separate tools</a
          >
          or see
          <a routerLink="/pricing" fragment="subscribers" class="font-semibold text-primary hover:underline"
            >who counts as a subscriber</a
          >.
        </p>
      </div>
    </section>
  `,
})
export class PlansBand {
  /** What each paid plan adds, in the words of the page's audience. */
  public readonly grassroots = input.required<string>();
  public readonly movement = input.required<string>();
  public readonly campaign = input.required<string>();

  protected readonly addon = CAMPAIGN_ADDON;

  protected readonly contacts = PLANS_BY_KEY.free.contacts?.toLocaleString('en-CA');
  protected readonly seats = PLANS_BY_KEY.free.seats;
  protected readonly subscribers = subscriberCapForQuantity('free', 1).toLocaleString('en-CA');
  protected readonly sends = emailCapForQuantity('free', 1).toLocaleString('en-CA');
  protected readonly grassrootsPrice = priceForQuantity('grassroots', 1);
  protected readonly movementPrice = priceForQuantity('movement', 1);
}
