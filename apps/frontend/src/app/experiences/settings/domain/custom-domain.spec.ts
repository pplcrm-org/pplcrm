import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CUSTOM_DOMAIN_PROBLEM_MESSAGES, type CustomDomainDetail } from '@common';
import { AlertService } from '@uxcommon/components/alerts/alert-service';

import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { SettingsService } from '../services/settings-service';
import { CustomDomain } from './custom-domain';

const NO_ADDON: CustomDomainDetail = { available: true, canBuy: true, price: '$10 a month', addon: null, domain: null };
const ADDON: CustomDomainDetail = {
  ...NO_ADDON,
  addon: { endsAt: '2027-03-14T12:00:00.000Z', cancelled: false, paymentFailed: false },
};
const PENDING: CustomDomainDetail = {
  ...ADDON,
  domain: {
    host: 'www.riverside.org',
    status: 'pending',
    record: { type: 'CNAME', name: 'www', target: 'riverside.pplforms.com' },
    problem: 'We can’t see a CNAME record for www.riverside.org yet.',
  },
};
const LIVE: CustomDomainDetail = {
  ...ADDON,
  domain: { ...(PENDING.domain as NonNullable<CustomDomainDetail['domain']>), status: 'active', problem: null },
};

describe('CustomDomain', () => {
  let fixture: ComponentFixture<CustomDomain>;
  let query: Record<string, string>;
  const settings = {
    getCustomDomain: vi.fn<() => Promise<CustomDomainDetail>>(),
    connectCustomDomain: vi.fn<(domain: string) => Promise<CustomDomainDetail>>(),
    disconnectCustomDomain: vi.fn<() => Promise<CustomDomainDetail>>(),
    startCustomDomainAddon: vi.fn<() => Promise<{ url: string }>>(),
    cancelCustomDomainAddon: vi.fn<() => Promise<{ endsAt: string | null }>>(),
    resumeCustomDomainAddon: vi.fn<() => Promise<void>>(),
    syncBilling: vi.fn<() => Promise<void>>(),
  };
  const alerts = { showSuccess: vi.fn(), showError: vi.fn() };
  const dialogs = { confirm: vi.fn<(options: { title: string; message: string }) => Promise<boolean>>() };
  const redirect = vi.fn<(url: string) => void>();

  const page = (): HTMLElement => fixture.nativeElement;
  const text = (): string => page().textContent?.replace(/\s+/g, ' ') ?? '';
  const button = (label: string): HTMLButtonElement => {
    const found = Array.from(page().querySelectorAll('button')).find((b) => b.textContent?.includes(label));
    if (!found) throw new Error(`No "${label}" button`);
    return found;
  };
  const has = (label: string): boolean =>
    Array.from(page().querySelectorAll('button')).some((b) => b.textContent?.includes(label));
  const settle = async (): Promise<void> => {
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const press = async (label: string): Promise<void> => {
    button(label).click();
    await settle();
  };
  const type = (value: string): void => {
    const input = page().querySelector('input');
    if (!input) throw new Error('No domain box');
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();
  };
  const open = async (detail: CustomDomainDetail): Promise<void> => {
    settings.getCustomDomain.mockResolvedValue(detail);
    fixture = TestBed.createComponent(CustomDomain);
    (fixture.componentInstance as unknown as { redirectTo: typeof redirect }).redirectTo = redirect;
    fixture.detectChanges();
    await settle();
  };

  beforeEach(() => {
    vi.resetAllMocks();
    query = {};
    dialogs.confirm.mockResolvedValue(true);
    settings.syncBilling.mockResolvedValue();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    TestBed.configureTestingModule({
      imports: [CustomDomain],
      providers: [
        provideRouter([]),
        { provide: SettingsService, useValue: settings },
        { provide: AlertService, useValue: alerts },
        { provide: ConfirmDialogService, useValue: dialogs },
        {
          provide: ActivatedRoute,
          useValue: {
            get snapshot() {
              return { queryParamMap: convertToParamMap(query) };
            },
          },
        },
      ],
    });
  });

  describe('without the add-on', () => {
    it('says what it costs, and goes to the payment page only after the customer agrees', async () => {
      await open(NO_ADDON);
      expect(text()).toContain('$10 a month');
      settings.startCustomDomainAddon.mockResolvedValue({ url: 'https://checkout.test/pay' });

      dialogs.confirm.mockResolvedValue(false);
      await press('Add a custom domain');
      expect(dialogs.confirm.mock.calls[0]?.[0].message).toContain('$10 a month');
      expect(settings.startCustomDomainAddon).not.toHaveBeenCalled();

      dialogs.confirm.mockResolvedValue(true);
      await press('Add a custom domain');
      expect(redirect).toHaveBeenCalledWith('https://checkout.test/pay');
    });

    it('shows the yearly price to a workspace that pays by the year', async () => {
      await open({ ...NO_ADDON, price: '$100 a year' });
      expect(text()).toContain('$100 a year');
    });

    it('points a workspace without a paid plan to Billing, and offers nothing to buy', async () => {
      await open({ ...NO_ADDON, canBuy: false });
      expect(text()).toContain('A custom domain needs a paid plan');
      expect(has('Add a custom domain')).toBe(false);
    });

    it('says why the payment could not be started', async () => {
      await open(NO_ADDON);
      settings.startCustomDomainAddon.mockRejectedValue(new TypeError('boom'));
      await press('Add a custom domain');
      expect(alerts.showError).toHaveBeenCalledWith('We couldn’t start the payment. Try again.');
      expect(redirect).not.toHaveBeenCalled();
    });
  });

  describe('returning from the payment page', () => {
    it('asks Stripe before loading, so the add-on is there at once', async () => {
      query = { domain_success: 'true' };
      const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
      await open(ADDON);
      await vi.waitFor(() => expect(settings.getCustomDomain).toHaveBeenCalled());
      await settle();
      expect(settings.syncBilling).toHaveBeenCalledTimes(1);
      const [synced] = settings.syncBilling.mock.invocationCallOrder;
      const [loaded] = settings.getCustomDomain.mock.invocationCallOrder;
      expect(synced).toBeLessThan(loaded ?? 0);
      expect(alerts.showSuccess).toHaveBeenCalledWith('The custom domain add-on is on. Connect your domain below.');
      expect(navigate).toHaveBeenCalled();
      expect(has('Connect domain')).toBe(true);
    });

    it('does not ask Stripe on an ordinary visit', async () => {
      await open(ADDON);
      expect(settings.syncBilling).not.toHaveBeenCalled();
    });
  });

  describe('connecting a domain', () => {
    it('sends the domain as it is read, and then shows the record to add', async () => {
      await open(ADDON);
      settings.connectCustomDomain.mockResolvedValue(PENDING);
      type('https://WWW.Riverside.org/');
      await press('Connect domain');

      expect(settings.connectCustomDomain).toHaveBeenCalledWith('www.riverside.org');
      const record = page().querySelector('[data-testid="dns-record"]')?.textContent?.replace(/\s+/g, ' ');
      expect(record).toContain('CNAME');
      expect(record).toContain('www');
      expect(record).toContain('riverside.pplforms.com');
      expect(page().querySelector('[data-testid="domain-status"]')?.textContent).toContain('Waiting for DNS');
      expect(page().querySelector('[data-testid="domain-problem"]')?.textContent).toContain('We can’t see a CNAME');
    });

    it.each([
      ['riverside.org', CUSTOM_DOMAIN_PROBLEM_MESSAGES.bare],
      ['www.riverside.org/give', CUSTOM_DOMAIN_PROBLEM_MESSAGES.characters],
      ['church.pplforms.com', CUSTOM_DOMAIN_PROBLEM_MESSAGES.ours],
    ])('refuses %s with the reason, without asking the server', async (typed, reason) => {
      await open(ADDON);
      type(typed);
      await press('Connect domain');
      expect(page().querySelector('[data-testid="domain-error"]')?.textContent).toContain(reason);
      expect(settings.connectCustomDomain).not.toHaveBeenCalled();
    });

    it('shows the server’s refusal under the box', async () => {
      await open(ADDON);
      settings.connectCustomDomain.mockRejectedValue(new TypeError('boom'));
      type('www.riverside.org');
      await press('Connect domain');
      expect(page().querySelector('[data-testid="domain-error"]')?.textContent).toContain(
        'We couldn’t connect that domain. Try again.',
      );
    });

    it('checks again on request, and says “Live” once the domain works', async () => {
      await open(PENDING);
      settings.getCustomDomain.mockResolvedValue(LIVE);
      await press('Check again');
      expect(page().querySelector('[data-testid="domain-status"]')?.textContent).toContain('Live');
      expect(page().querySelector('[data-testid="dns-record"]')).toBeNull();
      expect(has('Check again')).toBe(false);
    });

    it('disconnects only after the customer agrees', async () => {
      await open(LIVE);
      settings.disconnectCustomDomain.mockResolvedValue(ADDON);
      dialogs.confirm.mockResolvedValue(false);
      await press('Disconnect');
      expect(settings.disconnectCustomDomain).not.toHaveBeenCalled();

      dialogs.confirm.mockResolvedValue(true);
      await press('Disconnect');
      expect(dialogs.confirm.mock.calls[1]?.[0].title).toBe('Disconnect www.riverside.org?');
      expect(has('Connect domain')).toBe(true);
    });
  });

  describe('the add-on itself', () => {
    it('ends at the end of the paid period, after the customer agrees, and can be kept', async () => {
      await open(LIVE);
      expect(page().querySelector('[data-testid="addon-line"]')?.textContent).toContain('next charged on');
      settings.cancelCustomDomainAddon.mockResolvedValue({ endsAt: ADDON.addon?.endsAt ?? null });
      settings.getCustomDomain.mockResolvedValue({
        ...LIVE,
        addon: { endsAt: '2027-03-14T12:00:00.000Z', cancelled: true, paymentFailed: false },
      });
      await press('End the add-on');
      expect(dialogs.confirm.mock.calls[0]?.[0].message).toContain('www.riverside.org keeps working until');
      expect(settings.cancelCustomDomainAddon).toHaveBeenCalled();
      expect(page().querySelector('[data-testid="addon-line"]')?.textContent).toContain(
        'Your domain stops working then',
      );

      settings.resumeCustomDomainAddon.mockResolvedValue();
      settings.getCustomDomain.mockResolvedValue(LIVE);
      await press('Keep it');
      expect(settings.resumeCustomDomainAddon).toHaveBeenCalled();
      expect(has('End the add-on')).toBe(true);
    });

    it('warns when the payment for it failed', async () => {
      await open({ ...LIVE, addon: { endsAt: null, cancelled: false, paymentFailed: true } });
      expect(text()).toContain('The last payment for your custom domain did not go through');
    });
  });

  it('shows nothing where the server cannot sell or serve custom domains', async () => {
    await open({ ...NO_ADDON, available: false });
    expect(fixture.nativeElement.classList.contains('hidden')).toBe(true);
    await open(NO_ADDON);
    expect(fixture.nativeElement.classList.contains('hidden')).toBe(false);
  });

  it('offers to try again when the block cannot load', async () => {
    settings.getCustomDomain.mockRejectedValue(new Error('offline'));
    fixture = TestBed.createComponent(CustomDomain);
    fixture.detectChanges();
    await settle();
    expect(text()).toContain('We couldn’t load your custom domain.');
  });
});
