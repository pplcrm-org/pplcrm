import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { annualPriceForQuantity, CAMPAIGN_ADDON, priceForQuantity } from '@common';

import { CurrencyService } from '../ui/currency.service';
import { PricingPage } from './pricing-page';

/** The prices people decide on: they must be the ones checkout charges. */
describe('the prices on the pricing page', () => {
  let fixture: ComponentFixture<PricingPage>;
  /** What the address that tells the country and the exchange rates answers. */
  let geo: { country: string; rates: Record<string, unknown> } | null;

  const usd = (amount: number): string => `$${amount.toLocaleString('en-US')}`;
  const host = (): HTMLElement => fixture.nativeElement;
  /** The words of one plan card. */
  const card = (plan: string): string => {
    const heading = [...host().querySelectorAll('h2')].find((h) => h.textContent?.trim() === plan);
    return (heading?.parentElement?.innerHTML ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
  };
  const press = (label: string): void => {
    [...host().querySelectorAll('button')].find((b) => b.textContent?.trim() === label)?.click();
    fixture.detectChanges();
  };
  /** Moves the slider, one step for each group of subscribers, to the one that reads `subscribers`. */
  const slideTo = (subscribers: string): void => {
    const slider = host().querySelector('#subscriber-slider') as HTMLInputElement;
    for (let step = 0; step <= Number(slider.max); step++) {
      slider.value = String(step);
      slider.dispatchEvent(new Event('input'));
      fixture.detectChanges();
      if (slider.getAttribute('aria-valuetext') === `${subscribers} subscribers`) return;
    }
    throw new Error(`The slider has no step for ${subscribers} subscribers.`);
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

  it('are the yearly total and what it comes to per month, or the monthly price', async () => {
    await open();
    press('Annual, 2 months free');
    expect(card('Grassroots')).toContain(`${usd(annualPriceForQuantity('grassroots', 1))} per year`);
    expect(card('Grassroots')).toContain(`${usd(Math.round(annualPriceForQuantity('grassroots', 1) / 12))} per month`);

    press('Monthly');
    expect(card('Grassroots')).toContain(`${usd(priceForQuantity('grassroots', 1))} per month`);
    expect(card('Grassroots')).not.toContain('per year');
    expect(card('Movement')).toContain(`${usd(priceForQuantity('movement', 1))} per month`);
  });

  it('follow the number of subscribers, and stop where a plan ends', async () => {
    await open();
    press('Monthly');
    slideTo('5,000');
    expect(host().textContent).toContain('40,000 emails on Movement');
    expect(card('Grassroots')).not.toContain(`${usd(priceForQuantity('grassroots', 1))} per month`);

    slideTo('200,000');
    expect(card('Grassroots')).toContain('Contact us');
    expect(card('Movement')).toMatch(/\$[\d,]+ per month/);
  });

  it('start with Free for a list it covers, and say where it ends', async () => {
    await open();
    const words = (): string => host().querySelector('[data-plan]')?.textContent.replace(/\s+/g, ' ') ?? '';
    expect(words()).toContain('$0');
    expect(words()).toContain('You can email 1,000 subscribers for free');
    slideTo('2,500');
    expect(words()).toContain('For up to 1,000 subscribers. You need a paid plan for 2,500.');
    expect(words()).not.toContain('for free');
  });

  it('are shown in the currency of the visitor, as an estimate', async () => {
    geo = { country: 'CA', rates: { CAD: 1.4 } };
    await open();
    press('Monthly');
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(host().textContent).toContain('CAD prices are estimates.');
    });
    expect(card('Grassroots')).toContain(`C$${Math.round(priceForQuantity('grassroots', 1) * 1.4)} per month`);
  });

  it.each([
    ['no rate is known', { country: 'CA', rates: {} }],
    ['the rate makes no sense', { country: 'CA', rates: { CAD: -1 } }],
    ['the service does not answer', null],
  ])('stay in dollars when %s, also for somebody who asks for another currency', async (_case, answer) => {
    geo = answer;
    await open();
    press('Monthly');
    TestBed.inject(CurrencyService).setCurrency('CAD');
    fixture.detectChanges();
    expect(card('Grassroots')).toContain(` ${usd(priceForQuantity('grassroots', 1))} per month`);
    expect(host().textContent).toContain('Conversion unavailable. Showing USD.');
  });

  it('stay in the currency the visitor chose earlier', async () => {
    localStorage.setItem('pc_currency', 'USD');
    geo = { country: 'CA', rates: { CAD: 1.4 } };
    await open();
    const currency = TestBed.inject(CurrencyService);
    await vi.waitFor(() => expect(currency.rates()['CAD']).toBe(1.4));
    expect(currency.currency()).toBe('USD');
  });

  describe('the cost of each job', () => {
    /** The two prices of a row, by the job in its first cell. */
    const prices = (need: string): string[] => {
      const row = [...host().querySelectorAll('tr')].find((tr) => tr.querySelector('th')?.textContent?.trim() === need);
      return [...(row?.querySelectorAll('.big') ?? [])].map((price) => price.textContent?.trim() ?? '');
    };
    const chooseContacts = (contacts: string): void => {
      const select = host().querySelector('#contact-count') as HTMLSelectElement;
      select.value = contacts;
      select.dispatchEvent(new Event('change'));
      fixture.detectChanges();
    };

    it('adds the add-on to the price on the plan card, and follows the slider', async () => {
      await open();
      const withAddon = (index: number): string =>
        usd(priceForQuantity('grassroots', index) + CAMPAIGN_ADDON.monthlyPrice);
      expect(prices('Send newsletters and knock on doors')).toEqual([withAddon(1), '$334']);
      slideTo('2,500');
      expect(prices('Send newsletters and knock on doors')).toEqual([withAddon(2), '$334']);
      expect(host().textContent).toContain('$60, $150, $259 and $349');
    });

    it('names the Free plan only for a list that fits in it', async () => {
      const line = 'the Free plan covers this list for $0';
      await open();
      expect(host().textContent).toContain(line);
      chooseContacts('15000');
      expect(host().textContent).not.toContain(line);
      chooseContacts('10000');
      slideTo('2,500');
      expect(host().textContent).not.toContain(line);
    });

    it('charges only the other tools for the contacts', async () => {
      await open();
      chooseContacts('40000');
      expect(prices('Send newsletters and manage supporters')).toEqual(['$29', '$410']);
      expect(prices('Do all of it')).toEqual(['$188', '$799']);
    });

    it('never has fewer contacts than subscribers, and stops where the other prices end', async () => {
      await open();
      slideTo('25,000');
      expect((host().querySelector('#contact-count') as HTMLSelectElement).value).toBe('25000');
      slideTo('75,000');
      expect(host().querySelector('#contact-count')).toBeNull();
      expect(host().textContent).toContain('Choose 50,000 subscribers or fewer above to compare.');
    });
  });
});
