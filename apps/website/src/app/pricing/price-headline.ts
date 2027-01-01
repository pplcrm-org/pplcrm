import { Service, computed, inject } from '@angular/core';
import { PLANS_BY_KEY } from '@common';

import { CurrencyService } from '../ui/currency.service';
import { PriceChoices } from './price-choices';
import { planFor } from './price-math';
import { monthlyPriceText, people } from './price-text';

const NO_BREAK_SPACE = '\u00a0';

/** The visitor's numbers as one sentence: the headline of /pricing and of the price band on the homepage. */
@Service()
export class PriceHeadline {
  private readonly choices = inject(PriceChoices);
  private readonly currency = inject(CurrencyService);

  /** Grassroots, until the list is longer than Grassroots goes. */
  private readonly plan = computed(() => planFor(this.choices.subscribers(), false) ?? 'movement');

  public readonly planName = computed(() => PLANS_BY_KEY[this.plan()].name);
  public readonly price = computed(
    () => monthlyPriceText(this.currency, this.plan(), this.choices.subscribers(), this.choices.interval()) ?? '',
  );
  public readonly headline = computed(() => {
    const [contacts, subscribers] = [this.choices.contacts(), this.choices.subscribers()];
    // Lines break between the three facts, never inside one.
    return [
      `${people(contacts)} ${contacts === 1 ? 'contact' : 'contacts'}.`,
      `${people(subscribers)} ${subscribers === 1 ? 'subscriber' : 'subscribers'}.`,
      `${this.price()} a month.`,
    ]
      .map((fact) => fact.replaceAll(' ', NO_BREAK_SPACE))
      .join(' ');
  });
  /** What the price in the headline is for. */
  public readonly basis = computed(
    () => `${this.planName()} plan, billed ${this.choices.interval() === 'year' ? 'yearly' : 'monthly'}`,
  );
}
