import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { annualPriceForQuantity, priceForQuantity } from '@common';

import { CurrencyService } from '../ui/currency.service';
import { PriceChoices } from './price-choices';
import { PricingPage } from './pricing-page';

/** The prices people decide on: they must be the ones checkout charges. */
describe('the pricing page', () => {
  let fixture: ComponentFixture<PricingPage>;
  /** What the address that tells the country and the exchange rates answers. */
  let geo: { country: string; rates: Record<string, unknown> } | null;

  const usd = (amount: number): string => `$${amount.toLocaleString('en-US')}`;
  const host = (): HTMLElement => fixture.nativeElement;
  /** The words of the first element that matches, without tags or no-break spaces. */
  const words = (selector: string): string =>
    (host().querySelector(selector)?.innerHTML ?? '')
      .replace(/<!--.*?-->/g, '')
      .replace(/<[^>]*>/g, ' ')
      .replaceAll('&nbsp;', ' ')
      .replace(/\s+/g, ' ')
      .trim();
  const card = (plan: string): string => words(`[data-plan=${plan}]`);
  const summary = (): string => words('[data-summary]');
  const press = (label: string): void => {
    const button = [...host().querySelectorAll('button')].find((b) => b.textContent.trim() === label);
    if (!button) throw new Error(`No button ${label}`);
    button.click();
    fixture.detectChanges();
  };
  const field = (selector: string): HTMLInputElement => {
    const input = host().querySelector<HTMLInputElement>(selector);
    if (!input) throw new Error(`No field ${selector}`);
    return input;
  };
  const type = (selector: string, text: string, leave = true): void => {
    const input = field(selector);
    input.dispatchEvent(new Event('focus'));
    input.value = text;
    input.dispatchEvent(new Event('input'));
    if (leave) input.dispatchEvent(new Event('blur'));
    fixture.detectChanges();
  };
  const contacts = (count: string): void => type('#contacts', count);
  const subscribers = (count: string): void => type('#subscribers-count', count);
  /** Ticks the box or radio button with these words. */
  const tick = (label: string): void => {
    const option = [...host().querySelectorAll('label')].find((l) => l.textContent.trim().startsWith(label));
    if (!option) throw new Error(`No option ${label}`);
    option.querySelector('input')?.click();
    fixture.detectChanges();
  };
  /** The big figures of a row of the savings table. */
  const row = (need: string): string[] => {
    const found = [...host().querySelectorAll('.savings tbody tr')].find((tr) =>
      tr.querySelector('th')?.textContent.trim().startsWith(need),
    );
    return [...(found?.querySelectorAll('.big, .more') ?? [])].map((price) => price.textContent.trim());
  };

  async function open(): Promise<void> {
    TestBed.configureTestingModule({ imports: [PricingPage], providers: [provideRouter([])] });
    fixture = TestBed.createComponent(PricingPage);
    fixture.detectChanges();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    await fixture.whenStable();
    fixture.detectChanges();
  }

  beforeEach(() => {
    localStorage.clear();
    geo = { country: 'US', rates: { CAD: 1.4 } };
    vi.stubGlobal(
      'fetch',
      vi.fn(() => (geo ? Promise.resolve(Response.json(geo)) : Promise.reject(new Error('offline')))),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('opens with an example and the plan its price is for', async () => {
    await open();
    expect(words('h1')).toBe('25,000 contacts. 2,500 subscribers. $49 a month.');
    expect(words('[heroNote]')).toBe('Grassroots plan, billed monthly');
    expect(words('[data-counted]')).toBe('Of your 25,000 contacts, only 2,500 count toward your subscription.');
  });

  it('follows the numbers and the billing interval in the headline and on the cards', async () => {
    await open();
    contacts('60,000');
    subscribers('5,001');
    expect(words('h1')).toBe(`60,000 contacts. 5,001 subscribers. ${usd(priceForQuantity('grassroots', 4))} a month.`);
    expect(card('movement')).toContain(`${usd(priceForQuantity('movement', 4))} a month`);

    press('Annual, 2 months free');
    const year = annualPriceForQuantity('grassroots', 4);
    expect(words('h1')).toContain(`${usd(Math.round(year / 12))} a month`);
    expect(words('[heroNote]')).toBe('Grassroots plan, billed yearly');
    expect(card('grassroots')).toContain(`${usd(year)} for the year, paid up front`);
  });

  it('corrects a field only when the visitor leaves it', async () => {
    await open();
    type('#contacts', '7000', false);
    expect(field('#contacts').value).toBe('7000');
    field('#contacts').dispatchEvent(new Event('blur'));
    fixture.detectChanges();
    expect(field('#contacts').value).toBe('7,000');
    subscribers('8,000');
    expect(field('#contacts').value).toBe('8,000');
  });

  it('says on the Free card whether the list fits', async () => {
    await open();
    expect(card('free')).toContain('Too small for 25,000 contacts and 2,500 subscribers. You need a paid plan.');
    contacts('10,000');
    subscribers('1,000');
    expect(card('free')).not.toContain('Too small');
    subscribers('1,001');
    expect(card('free')).toContain('Too small for 1,001 subscribers.');
    subscribers('0');
    expect(card('free')).not.toContain('Too small');
    expect(card('grassroots')).toContain('$29 a month');
  });

  it('moves on to Movement where Grassroots ends, and offers contact at the end', async () => {
    await open();
    subscribers('100,001');
    expect(words('h1')).toContain(`${usd(priceForQuantity('movement', 11))} a month`);
    expect(words('[heroNote]')).toContain('Movement plan');
    expect(card('grassroots')).toContain('Grassroots ends at 100,000 subscribers.');
    expect(words('[data-counted]')).not.toContain('Contact us');
    subscribers('999,999');
    expect(field('#subscribers-count').value).toBe('200,000');
    expect(words('[data-counted]')).toContain('Contact us if you have more than 200,000.');
  });

  it('puts the donation fee, the email limit and the staff accounts on the cards', async () => {
    await open();
    expect(card('grassroots')).toContain('1% platform fee, plus Stripe’s fees');
    expect(card('grassroots')).toContain('15,000 emails a month');
    expect(card('grassroots')).toContain('3 staff accounts, with no option to add more');
    expect(card('movement')).toContain('5 staff accounts, then $20 a month each');
  });

  it('adds a season of the Campaign add-on to a year of the plan', async () => {
    await open();
    expect(words('#campaign')).toContain('A three-month campaign would cost an additional $297.');
    tick('Add it to my price');
    expect(words('#campaign dl')).toBe(
      'Grassroots, 12 months $588 Campaign add-on, 3 months $297 Total for the year $885',
    );
    expect(words('#campaign')).toContain('Your three-month campaign costs an additional $297.');

    const months = field('#campaign-months');
    months.value = '8';
    months.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(words('#campaign')).toContain('Your eight-month campaign costs an additional $792.');
    tick('Movement (shared inbox)');
    press('Annual, 2 months free');
    expect(words('#campaign dl')).toContain('Movement, billed yearly $1,190');
    expect(words('#campaign dl')).toContain('Total for the year $1,982');
    tick('Add it to my price');
    expect(words('#campaign')).toContain('An eight-month campaign would cost an additional $792.');
  });

  it('includes the platform fee when the visitor enters donations', async () => {
    await open();
    type('#donations', '5,000');
    const estimate = words('pc-donation-estimate');
    expect(estimate).toContain('Your subscription is $588 a year');
    expect(estimate).toContain('adds $600.');
    expect(estimate).toContain('Together that’s $1,188 a year.');
    type('#donations', '0');
    expect(words('pc-donation-estimate')).toContain('We take 1% of each card donation.');
  });

  describe('the savings', () => {
    it('start with only the subscribers in Mailchimp, and follow the other choice', async () => {
      await open();
      contacts('10,000');
      expect(summary()).toBe('You could save $132 a year');
      tick('Everyone in my database');
      expect(summary()).toBe('You could save $1,032 a year');
      expect(row('Newsletters and supporters')).toEqual(['$49', '$135', '$1,032']);
      expect(row('Newsletters and shared inbox')).toEqual(['$119', '$225', '$1,272']);
      // Three months of canvassing, and Mailchimp all year.
      expect(row('Newsletters and canvassing')).toEqual(['$148', '$334', '$1,332']);
    });

    it('follow what the visitor needs, and ask when that is nothing', async () => {
      await open();
      tick('Newsletters');
      expect(summary()).toBe('Choose at least one thing you need.');
      tick('Shared inbox');
      expect(row('Shared inbox')).toEqual(['$119', '$90', 'None. pplCRM costs $348 more.']);
      expect(summary()).toBe('Separate tools cost $348 a year less for this');
    });

    it('use the yearly price of pplCRM, and say whose price stays monthly', async () => {
      await open();
      press('Annual, 2 months free');
      expect(summary()).toBe('You could save $230 a year');
      expect(words('#separate-tools')).toContain('Mailchimp doesn’t publish an annual price');
    });

    it('are left open for a list with no published price', async () => {
      await open();
      TestBed.inject(PriceChoices).setAudience('campaign');
      fixture.detectChanges();
      expect(words('h1')).toBe('100,000 contacts. 2,500 subscribers. $49 a month.');
      // Three months of Ecanvasser Pro, and Mailchimp all year: 1,797 + 720 against 885.
      expect(summary()).toBe('You could save $1,632 a year');
      tick('Everyone in my database');
      contacts('100,001');
      expect(summary()).toContain('Mailchimp doesn’t publish a price for a list this long');
      expect(row('Newsletters and canvassing')).toEqual(['$148', 'Contact for pricing', 'Not known']);
      press('Compare with 100,000 contacts');
      expect(summary()).toMatch(/^You could save \$/);
    });

    it('name the Free plan only for a list that fits on it', async () => {
      const line = 'our Free plan covers this list for $0';
      await open();
      expect(words('#separate-tools')).not.toContain(line);
      TestBed.inject(PriceChoices).setAudience('church');
      fixture.detectChanges();
      expect(words('#separate-tools')).toContain(line);
      tick('Shared inbox');
      expect(words('#separate-tools')).not.toContain(line);
    });
  });

  describe('the currency', () => {
    it('is the visitor’s own, as an estimate, and totals are the sum of what is shown', async () => {
      geo = { country: 'CA', rates: { CAD: 1.37 } };
      await open();
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(host().textContent).toContain('CAD prices are estimates.');
      });
      expect(words('h1')).toContain(`C$${Math.round(49 * 1.37)} a month`);
      tick('Add it to my price');
      const total = Math.round(588 * 1.37) + Math.round(297 * 1.37);
      expect(words('#campaign dl')).toContain(`Total for the year C$${total.toLocaleString('en-US')}`);
      const [own, tools] = [588, 60 * 12].map((amount) => Math.round(amount * 1.37));
      expect(row('Newsletters and supporters')).toEqual([
        `C$${Math.round(49 * 1.37)}`,
        `C$${Math.round(60 * 1.37)}`,
        `C$${(tools ?? 0) - (own ?? 0)}`,
      ]);
    });

    it.each([
      ['no rate is known', { country: 'CA', rates: {} }],
      ['the rate makes no sense', { country: 'CA', rates: { CAD: -1 } }],
      ['the service does not answer', null],
    ])('stays the dollar when %s, also for somebody who asks for another', async (_case, answer) => {
      geo = answer;
      await open();
      TestBed.inject(CurrencyService).setCurrency('CAD');
      fixture.detectChanges();
      expect(card('grassroots')).toContain(' $49 a month');
      expect(host().textContent).toContain('Conversion unavailable. Showing USD.');
    });

    it('stays the one the visitor chose earlier', async () => {
      localStorage.setItem('pc_currency', 'USD');
      geo = { country: 'CA', rates: { CAD: 1.4 } };
      await open();
      const currency = TestBed.inject(CurrencyService);
      await vi.waitFor(() => expect(currency.rates()['CAD']).toBe(1.4));
      expect(currency.currency()).toBe('USD');
    });
  });
});
