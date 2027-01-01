import { Component, computed, inject, signal } from '@angular/core';

import { CurrencyService } from '../ui/currency.service';
import { wholeNumber } from './people-input';
import { PriceChoices } from './price-choices';
import { DONATION_FEE_PERCENT, MONTHS_IN_YEAR, ownCosts, sumOf } from './price-math';

const MAX_DONATIONS = 10_000_000;

/** The subscription and the platform fee together, for organizations that take card donations. */
@Component({
  selector: 'pc-donation-estimate',
  host: { class: 'block' },
  template: `
    <details class="rounded-[22px] border-2 border-[#b9d3e6] px-6 py-4" [open]="takesDonations()">
      <summary class="cursor-pointer text-lg font-bold">Do you take card donations? Include our fee</summary>
      <div class="mt-4 grid items-center gap-x-10 gap-y-4 pb-2 md:grid-cols-2">
        <label class="flex flex-wrap items-center gap-x-4 gap-y-2 font-semibold">
          Card donations a month, in {{ code() }}
          <input
            id="donations"
            type="text"
            inputmode="numeric"
            autocomplete="off"
            placeholder="5,000"
            class="input w-36 text-right tabular-nums"
            (input)="onDonations($event)"
          />
        </label>
        <p class="leading-normal" aria-live="polite">
          @if (estimate(); as sum) {
            Your subscription is {{ sum.subscription }} a year, and our {{ percent }}% fee on these donations adds
            {{ sum.fee }}. <b>Together that’s {{ sum.total }} a year.</b>
          } @else {
            We take {{ percent }}% of each card donation. There is no fee from us on cash and cheques that you record.
          }
          Stripe charges its own processing fees on top.
        </p>
      </div>
    </details>
  `,
})
export class DonationEstimate {
  private readonly choices = inject(PriceChoices);
  private readonly currency = inject(CurrencyService);
  /** In the currency on screen, like everything it is added to. */
  private readonly donations = signal(0);

  protected readonly percent = DONATION_FEE_PERCENT;
  protected readonly code = computed(() => (this.currency.isConverted() ? this.currency.currency() : 'USD'));
  protected readonly takesDonations = computed(() => {
    const audience = this.choices.audience();
    return audience === 'nonprofit' || audience === 'church';
  });

  protected readonly estimate = computed(() => {
    // The plan itself always counts, whichever tools were ticked in the comparison.
    const lines = ownCosts(this.choices.question({ ...this.choices.needs(), newsletters: true }));
    const subscription = lines && sumOf(lines, 'perYear', (usd) => this.currency.convert(usd));
    if (subscription === null || this.donations() === 0) return null;
    const fee = Math.round((this.donations() * MONTHS_IN_YEAR * DONATION_FEE_PERCENT) / 100);
    const shown = (amount: number): string => this.currency.formatConverted(amount);
    return { subscription: shown(subscription), fee: shown(fee), total: shown(subscription + fee) };
  });

  protected onDonations(event: Event): void {
    if (!(event.target instanceof HTMLInputElement)) return;
    this.donations.set(Math.min(wholeNumber(event.target.value), MAX_DONATIONS));
  }
}
