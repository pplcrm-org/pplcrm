import { Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  ANNUAL_MONTHS_FREE,
  CAMPAIGN_ADDON,
  CUSTOM_DOMAIN_ADDON,
  customDomainPriceLabel,
  EXTRA_SEAT_MONTHLY_PRICE,
  PLANS_BY_KEY,
} from '@common';

import { AudienceBar } from '../story/audience-bar';
import { ClosingBand } from '../story/closing-band';
import { ConnectedBand } from '../story/connected-band';
import { NetworkHero } from '../story/network-hero';
import { CurrencySwitcher } from '../ui/currency-switcher';
import { CurrencyService } from '../ui/currency.service';
import { SiteFooter } from '../ui/site-footer';
import { SiteHeader } from '../ui/site-header';
import { SIGNUP_URL, signupUrlFor } from '../ui/site-nav';
import { CampaignCalculator } from './campaign-calculator';
import { DonationEstimate } from './donation-estimate';
import { CONTACT_STOPS, PeopleInput } from './people-input';
import { PlanCards } from './plan-cards';
import { MAX_SUBSCRIBERS, PriceChoices } from './price-choices';
import { PriceHeadline } from './price-headline';
import { DONATION_FEE_PERCENT } from './price-math';
import { SUBSCRIBER_STOPS, conversionNote, people, whoCounts } from './price-text';
import { SavingsComparison } from './savings-comparison';

@Component({
  selector: 'pc-pricing-page',
  imports: [
    RouterLink,
    SiteHeader,
    SiteFooter,
    CurrencySwitcher,
    AudienceBar,
    NetworkHero,
    ClosingBand,
    PeopleInput,
    PlanCards,
    CampaignCalculator,
    SavingsComparison,
    DonationEstimate,
    ConnectedBand,
  ],
  templateUrl: './pricing-page.html',
})
export class PricingPage {
  protected readonly choices = inject(PriceChoices);
  protected readonly headline = inject(PriceHeadline);
  private readonly currency = inject(CurrencyService);

  protected readonly signupUrl = computed(() => {
    const audience = this.choices.audience();
    return audience ? signupUrlFor(audience) : SIGNUP_URL;
  });
  protected readonly contactStops = CONTACT_STOPS;
  protected readonly subscriberStops = SUBSCRIBER_STOPS;
  protected readonly maxSubscribers = people(MAX_SUBSCRIBERS);
  protected readonly atMaximum = computed(() => this.choices.subscribers() === MAX_SUBSCRIBERS);
  protected readonly counted = computed(() => whoCounts(this.choices.contacts(), this.choices.subscribers()));
  protected readonly note = computed(() => conversionNote(this.currency));
  protected readonly intervals = [
    { value: 'month', label: 'Monthly' },
    { value: 'year', label: `Annual, ${ANNUAL_MONTHS_FREE} months free` },
  ] as const;

  protected readonly closing = {
    heading: 'Try the paid features first',
    body: 'Try them with sample data. You can choose a plan when you’re ready to send email or connect your accounts.',
  };

  protected readonly questions = [
    {
      q: 'Who counts as a subscriber?',
      a: 'Each person who is subscribed to your newsletters, counted once however many active campaigns they’re subscribed in. Contacts who haven’t subscribed are free. We don’t count suppressed addresses or anyone marked “Do not contact”.',
    },
    {
      q: 'What if my list changes?',
      a: 'If you move up a bracket on a paid plan, we charge the difference for the rest of the billing period right away. If you move down, your price changes when you renew.',
    },
    {
      q: 'How does annual billing work?',
      a: `You pay for the year up front and get ${ANNUAL_MONTHS_FREE} months free. The monthly prices shown for annual plans are rounded. Your email allowance still resets each month.`,
    },
    {
      q: 'How many emails can I send?',
      a: `Each month, up to ${PLANS_BY_KEY.grassroots.pricing?.emailsPerSubscriber} times your subscriber limit on Grassroots, ${PLANS_BY_KEY.movement.pricing?.emailsPerSubscriber} times on Movement and ${PLANS_BY_KEY.free.pricing?.emailsPerSubscriber} times on Free.`,
    },
    {
      q: 'Is there a fee on donations?',
      a: `We take ${DONATION_FEE_PERCENT}% of each card donation. Stripe charges its own processing fees as well. We take nothing from cash and cheques that you record yourself.`,
    },
    {
      q: 'Can we add more staff accounts?',
      a: `Movement includes ${PLANS_BY_KEY.movement.seats}, then costs US$${EXTRA_SEAT_MONTHLY_PRICE} a month for each one more. Grassroots includes ${PLANS_BY_KEY.grassroots.seats} and doesn’t sell more. The Campaign add-on brings ${CAMPAIGN_ADDON.seats} to either plan while you have it. Volunteers who use the app don’t need a staff account.`,
    },
    {
      q: 'Can our website and forms use our own domain?',
      a: `Yes, with the Custom domain add-on on Grassroots or Movement. It costs US$${CUSTOM_DOMAIN_ADDON.monthlyPrice} a month, or ${customDomainPriceLabel('year').replace('$', 'US$')} with an annual plan, for ${CUSTOM_DOMAIN_ADDON.domains} domain. You add one DNS record where you bought the domain. Without the add-on, your pages open at your own pplforms.com address at no extra cost.`,
    },
    {
      q: 'What if I remove the Campaign add-on?',
      a: 'You pay for it one month at a time, also with an annual plan. You keep it until the month you paid for ends, and we don’t refund a month that has started. Your canvassing results stay in pplCRM, and you can still view and export them.',
    },
    {
      q: 'Which currency and taxes do I pay?',
      a: 'We bill in US dollars and add any sales tax, GST or VAT that applies at checkout. Prices in other currencies are estimates at today’s exchange rate.',
    },
  ];
}
