import type { Type } from '@angular/core';
import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DonationReceiptsService } from '../../../../services/api/donation-receipts-service';
import { DonationsService } from '../../../../services/api/donations-service';
import { TokenService } from '../../../../services/api/token-service';
import { CampaignContextService } from '../../../../services/campaign-context.service';
import { ConfirmDialogService } from '../../../../services/shared-dialog.service';
import { FilesService } from '../../../files/services/files.service';
import { SettingsService } from '../../services/settings-service';
import { DonationsSettingsComponent } from '../donations-settings';
import { DonationsReceiptsCardComponent } from './donations-receipts-card';
import { DonationsStripeCardComponent } from './donations-stripe-card';

/** What the workspace has saved. `getValue` answers from here and falls back for every other key. */
const SAVED: Record<string, unknown> = {
  'donations.limit': 1500,
  'donations.allowed_countries': 'CA',
  'donations.allowed_regions': 'ON',
  'donations.tax_credit_tiers': [{ limit: 400, rate: 0.75 }],
};

const PERIOD = {
  id: '7',
  name: '2026 campaign',
  start_date: '2026-01-01',
  end_date: null,
  limit_amount: 120000,
  is_active: true,
};

/**
 * The page's five cards are separate components that read and write state the page owns. These
 * tests render the real page, act through each card's own fields and buttons, and check that the
 * action reaches the page: the shared state, the page's banner, and what the page's one Save
 * sends and its one Reset restores.
 */
describe('DonationsSettingsComponent card components', () => {
  let fixture: ComponentFixture<DonationsSettingsComponent>;
  let page: DonationsSettingsComponent;
  let alerts: { showError: ReturnType<typeof vi.fn>; showSuccess: ReturnType<typeof vi.fn> };
  let receipts: { previewReceipt: ReturnType<typeof vi.fn> };
  let donations: {
    createDonationPeriod: ReturnType<typeof vi.fn>;
    createStripeLoginLink: ReturnType<typeof vi.fn>;
    deleteDonationPeriod: ReturnType<typeof vi.fn>;
    getDonationPeriods: ReturnType<typeof vi.fn>;
    getResidencyContext: ReturnType<typeof vi.fn>;
    getStripeConnectStatus: ReturnType<typeof vi.fn>;
    updateDonationPeriod: ReturnType<typeof vi.fn>;
  };
  let settings: {
    snapshotSignal: ReturnType<typeof signal<Record<string, unknown>>>;
    getValue: (key: string, fallback: unknown) => unknown;
    load: ReturnType<typeof vi.fn>;
    upsert: ReturnType<typeof vi.fn>;
  };

  function root(): HTMLElement {
    return fixture.nativeElement;
  }

  /** The element with this selector. Throws when the card that holds it is not showing it. */
  function find<T extends Element>(selector: string): T {
    const element = root().querySelector<T>(selector);
    if (!element) throw new Error(`Nothing on the page matches "${selector}".`);
    return element;
  }

  /** Presses the first button with exactly this text, then lets what it started finish and re-renders. */
  async function press(text: string): Promise<void> {
    const button = [...root().querySelectorAll('button')].find((candidate) => candidate.textContent?.trim() === text);
    if (!button) throw new Error(`No button reads "${text}" on the page.`);
    button.click();
    await settle();
  }

  /** Types into a field, the way a person does. */
  function type(selector: string, value: string): void {
    const field = find<HTMLInputElement>(selector);
    field.value = value;
    field.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  /** Picks an option of a select, the way a person does. */
  function choose(selector: string, value: string): void {
    const select = find<HTMLSelectElement>(selector);
    select.value = value;
    select.dispatchEvent(new Event('input'));
    select.dispatchEvent(new Event('change'));
    fixture.detectChanges();
  }

  /** Sets a checkbox or switch, the way a person does. */
  function setChecked(selector: string, checked: boolean): void {
    const box = find<HTMLInputElement>(selector);
    box.checked = checked;
    box.dispatchEvent(new Event('change'));
    fixture.detectChanges();
  }

  /** Lets every promise the mocked services already resolved run to its end, then re-renders. */
  async function settle(): Promise<void> {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();
  }

  /** The value the page's Save sent for one settings key, from the most recent `upsert` call. */
  function savedValue(key: string): unknown {
    const entries: Array<{ key: string; value: unknown }> = settings.upsert.mock.calls.at(-1)?.[0] ?? [];
    return entries.find((entry) => entry.key === key)?.value;
  }

  beforeEach(async () => {
    alerts = { showError: vi.fn(), showSuccess: vi.fn() };
    receipts = { previewReceipt: vi.fn() };
    donations = {
      createDonationPeriod: vi.fn().mockResolvedValue({ id: '8' }),
      createStripeLoginLink: vi.fn(),
      deleteDonationPeriod: vi.fn().mockResolvedValue(undefined),
      getDonationPeriods: vi.fn().mockResolvedValue([PERIOD]),
      getResidencyContext: vi.fn().mockResolvedValue({ country: 'CA', residencyAcknowledged: false }),
      getStripeConnectStatus: vi.fn().mockResolvedValue({
        connected: false,
        accountId: null,
        detailsSubmitted: false,
        chargesEnabled: false,
        requirementsDue: [],
        chargeableMonthlyGifts: 0,
        isMockMode: false,
      }),
      updateDonationPeriod: vi.fn().mockResolvedValue(undefined),
    };
    settings = {
      snapshotSignal: signal<Record<string, unknown>>({}),
      getValue: (key, fallback) => (key in SAVED ? SAVED[key] : fallback),
      load: vi.fn().mockResolvedValue(undefined),
      upsert: vi.fn().mockResolvedValue(undefined),
    };

    TestBed.configureTestingModule({
      imports: [DonationsSettingsComponent],
      providers: [
        provideRouter([]),
        { provide: DonationsService, useValue: donations },
        { provide: SettingsService, useValue: settings },
        { provide: DonationReceiptsService, useValue: receipts },
        { provide: FilesService, useValue: {} },
        { provide: TokenService, useValue: { getAuthToken: () => null } },
        { provide: ConfirmDialogService, useValue: { confirm: vi.fn().mockResolvedValue(true) } },
        { provide: AlertService, useValue: alerts },
        {
          provide: CampaignContextService,
          useValue: {
            ensureLoaded: vi.fn().mockResolvedValue(undefined),
            activeCampaign: () => null,
            activeCampaignId: () => '1',
            campaigns: () => [
              { id: '1', name: 'Office', status: 'active' },
              { id: '2', name: 'Spring election', status: 'active' },
              { id: '3', name: 'Old election', status: 'archived' },
            ],
          },
        },
      ],
    });

    fixture = TestBed.createComponent(DonationsSettingsComponent);
    page = fixture.componentInstance;
    fixture.detectChanges();
    await settle();
  });

  it('keeps the element the paused banner links to, inside the residency card', () => {
    const link = find<HTMLAnchorElement>('a[href="#residency-restrictions-card"]');
    const target = find<HTMLElement>('#residency-restrictions-card');

    expect(link.getAttribute('href')).toBe('#residency-restrictions-card');
    expect(target.parentElement?.tagName).toBe('PC-DONATIONS-RESIDENCY-CARD');
  });

  // frontend2-9: with <base href="/"> the browser would leave the settings page for /#residency-restrictions-card.
  it('moves to the residency card, without leaving the page, when the banner link is clicked', () => {
    document.body.appendChild(root());
    const target = find<HTMLElement>('#residency-restrictions-card');
    target.scrollIntoView = vi.fn();
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    find<HTMLAnchorElement>('a[href="#residency-restrictions-card"]').dispatchEvent(click);

    expect(click.defaultPrevented).toBe(true);
    expect(target.scrollIntoView).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(target);
  });

  it('does not call Stripe "not connected" when its status cannot be read, and can check again', async () => {
    vi.spyOn(console, 'error').mockImplementation((): void => undefined);
    donations.getStripeConnectStatus.mockRejectedValueOnce(new Error('offline'));
    fixture = TestBed.createComponent(DonationsSettingsComponent);
    fixture.detectChanges();
    await settle();
    const card = find<HTMLElement>('pc-donations-stripe-card');
    expect(card.textContent).toContain('We couldn’t check your Stripe connection.');
    expect(card.textContent).not.toMatch(/Not connected|Connect with Stripe|Connect Stripe/);

    await press('Try again');
    expect(find<HTMLElement>('pc-donations-stripe-card').textContent).toContain('Not connected');
  });

  it('shows in the Stripe card the country the first load picked, and writes a newly chosen one to the page', () => {
    // The first load read the workspace's country (Canada) and made it the default.
    expect(page['state'].stripeCountry()).toBe('CA');
    expect(find<HTMLSelectElement>('#stripe_country').value).toBe('CA');

    choose('#stripe_country', 'GB');

    expect(page['state'].stripeCountry()).toBe('GB');
  });

  it('lists the periods the page loaded, and reloads them through the page after one is switched off', async () => {
    expect(find<HTMLElement>('pc-donations-periods-card').textContent).toContain('2026 campaign');
    expect(donations.getDonationPeriods).toHaveBeenCalledTimes(1);

    setChecked('pc-donations-periods-card input.toggle', false);
    await settle();

    expect(donations.updateDonationPeriod).toHaveBeenCalledWith({ id: '7', is_active: false });
    expect(donations.getDonationPeriods).toHaveBeenCalledTimes(2);
  });

  // money2-6
  it('shows limits and tiers in the workspace currency', async () => {
    settings.snapshotSignal.set({ 'organization.currency': 'GBP' });
    await settle();
    expect(find<HTMLElement>('pc-donations-periods-card').textContent).toContain('£1,200.00 limit');
    const tiers = find<HTMLElement>('pc-donations-tiers-card').textContent ?? '';
    expect(tiers).toContain('first £400.00 donated');
    expect(tiers).toContain('exceeding £400.00.');
    expect(tiers).toContain('Bracket upper limit (GBP)');
    await press('Add period');
    expect(find<HTMLElement>('pc-donations-periods-card').textContent).toContain('Limit per donor (GBP)');
    expect(root().textContent).not.toContain('$');
  });

  it('offers every open campaign for a new period, with the one being worked in chosen', async () => {
    await press('Add period');
    const select = find<HTMLSelectElement>('#period_campaign select');
    expect([...select.options].map((o) => o.text.trim())).toEqual(['Office', 'Spring election']);
    expect(select.value).toBe('1');
  });

  describe('a new donation period', () => {
    const fill = async (start: string, end: string): Promise<void> => {
      await press('Add period');
      type('#donations-periods-card-period-name input', ' Spring ');
      type('#donations-periods-card-start-date input', start);
      type('#donations-periods-card-end-date-optional input', end);
      type('#period_limit input', '750.50');
    };

    it('is stored for the chosen campaign with its dates and its limit in cents', async () => {
      await fill('2026-03-01', '2026-05-31');
      choose('#period_campaign select', '2');
      donations.getDonationPeriods.mockClear();
      await press('Save period');
      expect(donations.createDonationPeriod.mock.calls).toEqual([
        [{ name: 'Spring', start_date: '2026-03-01', end_date: '2026-05-31', limit_amount: 75050, campaign_id: '2' }],
      ]);
      expect(donations.getDonationPeriods).toHaveBeenCalledTimes(1);
      expect(root().querySelector('#donations-periods-card-period-name input')).toBeNull();
    });

    it.each([
      ['no start date', '', ''],
      ['an end date on its start date', '2026-03-01', '2026-03-01'],
      ['an end date before its start date', '2026-03-01', '2026-02-01'],
    ])('is not sent with %s', async (_case, start, end) => {
      await fill(start, end);
      await press('Save period');
      expect(donations.createDonationPeriod).not.toHaveBeenCalled();
      expect(alerts.showError).toHaveBeenCalledTimes(1);
    });

    it('stays in its form when the server refuses it', async () => {
      donations.createDonationPeriod.mockRejectedValue(new Error('offline'));
      await fill('2026-03-01', '');
      await press('Save period');
      expect(alerts.showSuccess).not.toHaveBeenCalled();
      expect(find<HTMLInputElement>('#donations-periods-card-period-name input').value).toBe(' Spring ');
      expect(find<HTMLInputElement>('#donations-periods-card-start-date input').value).toBe('2026-03-01');
    });
  });

  it('deletes a donation period only after the question that names it', async () => {
    const confirm = vi.mocked(TestBed.inject(ConfirmDialogService).confirm).mockResolvedValueOnce(false);
    const trash = find<HTMLButtonElement>('[aria-label="Delete this donation period"]');
    trash.click();
    await settle();
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({ title: expect.stringContaining('"2026 campaign"') }),
    );
    expect(donations.deleteDonationPeriod).not.toHaveBeenCalled();
    trash.click();
    await settle();
    expect(donations.deleteDonationPeriod.mock.calls).toEqual([['7']]);
  });

  it('adds the province that is ticked to the allowed ones, and takes out the one that is unticked', async () => {
    setChecked('#restrict_residency', true);
    const province = (name: string): HTMLInputElement => {
      const label = [...root().querySelectorAll('pc-donations-residency-card label')].find(
        (l) => l.textContent?.trim() === name,
      );
      const box = label?.querySelector('input');
      if (!box) throw new Error(`no box for ${name}`);
      return box;
    };
    expect(province('Ontario (ON)').checked).toBe(true);
    province('Quebec (QC)').click();
    province('Ontario (ON)').click();
    await press('Save changes');
    expect(savedValue('donations.allowed_regions')).toBe('QC');
  });

  it.each([
    ['400', '10', 'a limit that another tier has'],
    ['900', '101', 'a rate above 100%'],
    ['0', '10', 'a limit of zero'],
  ])('refuses a tier of %s at %s%%: %s', async (limit, rate) => {
    type('#new_limit', limit);
    type('#new_rate', rate);
    await press('Add tier');
    expect(page['state'].taxCreditTiers()).toEqual([{ limit: 400, rate: 0.75 }]);
    expect(alerts.showError).toHaveBeenCalledTimes(1);
  });

  it('writes the fallback limit typed in the periods card to the page, and Save sends it', async () => {
    expect(find<HTMLInputElement>('#donation_limit input').value).toBe('1500');

    type('#donation_limit input', '2500');
    expect(Number(page['state'].donationLimit())).toBe(2500);

    await press('Save changes');
    expect(savedValue('donations.limit')).toBe(2500);
    expect(alerts.showSuccess).toHaveBeenCalledWith('Donation settings saved.');
  });

  it('refuses to save, with the fallback limit marked, when the limit typed in the periods card is zero', async () => {
    type('#donation_limit input', '0');
    expect(find<HTMLInputElement>('#donation_limit input').getAttribute('aria-invalid')).toBe('true');

    await press('Save changes');

    expect(settings.upsert).not.toHaveBeenCalled();
    expect(alerts.showError).toHaveBeenCalledTimes(1);
  });

  it('writes the residency switch and a removed country to the page, and Save sends them', async () => {
    setChecked('#restrict_residency', true);
    expect(page['state'].restrictResidency()).toBe(true);
    expect(page['state'].selectedCountries()).toEqual(['CA']);
    expect(page['state'].selectedRegions()).toEqual(['ON']);

    // Removing Canada also drops the provinces that were allowed under it.
    await press('×');
    expect(page['state'].selectedCountries()).toEqual([]);
    expect(page['state'].selectedRegions()).toEqual([]);

    await press('Save changes');
    expect(savedValue('donations.restrict_residency')).toBe(true);
    expect(savedValue('donations.allowed_countries')).toBe('');
    expect(savedValue('donations.allowed_regions')).toBe('');
    // Save never writes the confirmation; only the residency card's own control does.
    expect(savedValue('donations.residency_acknowledged')).toBeUndefined();
  });

  it("takes down the page's paused banner when the residency card's confirm control is pressed", async () => {
    expect(root().textContent).toContain('Donations are paused');

    await press('Confirm residency settings');

    expect(settings.upsert).toHaveBeenCalledWith([
      { key: 'donations.restrict_residency', value: false },
      { key: 'donations.allowed_countries', value: 'CA' },
      { key: 'donations.allowed_regions', value: 'ON' },
      { key: 'donations.residency_acknowledged', value: true },
    ]);
    expect(page['state'].residencyAcknowledged()).toBe(true);
    expect(root().textContent).not.toContain('Donations are paused');
  });

  it('adds and deletes a tier in the tiers card on the list the page holds, and Save sends the list', async () => {
    type('#new_limit input', '900');
    type('#new_rate input', '50');
    await press('Add tier');
    expect(page['state'].taxCreditTiers()).toEqual([
      { limit: 400, rate: 0.75 },
      { limit: 900, rate: 0.5 },
    ]);

    // The first Delete button is the one on the $400 tier.
    await press('Delete');
    expect(page['state'].taxCreditTiers()).toEqual([{ limit: 900, rate: 0.5 }]);

    await press('Save changes');
    expect(savedValue('donations.tax_credit_tiers')).toBe(JSON.stringify([{ limit: 900, rate: 0.5 }]));
  });

  it('does not say that tax credits are calculated, because nothing calculates them', async () => {
    await press('Delete');
    const card = find<HTMLElement>('pc-donations-tiers-card').textContent ?? '';
    expect(card).toContain('No tax credit tiers yet');
    expect(card).not.toMatch(/computed automatically|set up credit calculations|will not receive any tax credit/);
  });

  it('offers a country outside North America for the donors it accepts', () => {
    setChecked('#restrict_residency', true);
    find('input[placeholder="Type to search countries"]').dispatchEvent(new Event('focus'));
    fixture.detectChanges();
    const names = [...root().querySelectorAll('pc-donations-residency-card li')].map((li) => li.textContent?.trim());
    expect(names).toContain('Ireland (IE)');
    expect(names).toContain('India (IN)');
  });

  it('writes the regime and an issuer field chosen in the receipts card to the page, and Save sends them', async () => {
    // The issuer fields are offered only once a regime that this workspace issues itself is chosen.
    expect(root().querySelector('#receipt-org-name')).toBeNull();

    choose('#receipt-regime select', 'cra_charity');
    expect(page['state'].receiptRegime()).toBe('cra_charity');

    type('#receipt-org-name input', ' Friends of Ward 4 ');
    expect(page['state'].receiptOrgName()).toBe(' Friends of Ward 4 ');

    await press('Save changes');
    expect(savedValue('receipts.regime')).toBe('cra_charity');
    expect(savedValue('receipts.org_legal_name')).toBe('Friends of Ward 4');
  });

  // X-3
  it('names the smallest fallback limit in the currency of the workspace', () => {
    settings.snapshotSignal.set({ 'organization.currency': 'GBP' });
    type('#donation_limit input', '0');
    const text = find<HTMLElement>('pc-donations-periods-card').textContent ?? '';
    expect(text).toContain('Enter an amount of at least £1.00.');
    expect(text).not.toContain('$');
  });

  it('names the currency beside each amount field', async () => {
    await press('Add period');
    const fields = ['#new_limit', '#donation_limit', '#period_limit'];
    expect(fields.map((field) => find(field).querySelector('[pc-prefix]')?.textContent?.trim())).toEqual([
      'CAD',
      'CAD',
      'CAD',
    ]);
  });

  it('puts every card back to the saved values when Cancel is pressed', async () => {
    type('#donation_limit input', '2500');
    setChecked('#restrict_residency', true);
    await press('×');
    await press('Delete');
    choose('#receipt-regime select', 'cra_charity');

    await press('Cancel');

    expect(page['state'].donationLimit()).toBe(1500);
    expect(page['state'].restrictResidency()).toBe(false);
    expect(page['state'].selectedCountries()).toEqual(['CA']);
    expect(page['state'].selectedRegions()).toEqual(['ON']);
    expect(page['state'].taxCreditTiers()).toEqual([{ limit: 400, rate: 0.75 }]);
    expect(page['state'].receiptRegime()).toBe('');
    expect(find<HTMLInputElement>('#donation_limit input').value).toBe('1500');
    expect(find<HTMLInputElement>('#restrict_residency').checked).toBe(false);
    expect(root().querySelector('#receipt-org-name')).toBeNull();
    expect(alerts.showSuccess).toHaveBeenCalledWith('Settings reset to saved values');
  });

  describe('buttons that open a new tab', () => {
    afterEach(() => vi.restoreAllMocks());

    function tabDouble() {
      const tab = { opener: null, location: { replace: vi.fn() }, close: vi.fn() };
      const open = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
      return { tab, open };
    }

    function card<T>(type: Type<T>): any {
      return fixture.debugElement.query(By.directive(type)).componentInstance;
    }

    it('opens the Stripe tab before asking the server for its address', async () => {
      const { tab, open } = tabDouble();
      donations.createStripeLoginLink.mockResolvedValue({ url: 'https://stripe.test/login' });

      await card(DonationsStripeCardComponent).openStripeDashboard();
      expect(open).toHaveBeenCalledBefore(donations.createStripeLoginLink);
      expect(tab.location.replace).toHaveBeenCalledWith('https://stripe.test/login');
    });

    it('closes the empty tab and reports the failure when the sample receipt cannot be made', async () => {
      const { tab, open } = tabDouble();
      receipts.previewReceipt.mockRejectedValue(new Error('Save the configuration first'));

      await card(DonationsReceiptsCardComponent).previewReceipt();
      expect(open).toHaveBeenCalledBefore(receipts.previewReceipt);
      expect(tab.close).toHaveBeenCalled();
      expect(alerts.showError).toHaveBeenCalledWith('Save the configuration first');
    });
  });
});
