import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthService } from '../../../auth/auth-service';
import { DonationReceiptsService } from '../../../services/api/donation-receipts-service';
import { DonationsService } from '../../../services/api/donations-service';
import { TokenService } from '../../../services/api/token-service';
import { CampaignContextService } from '../../../services/campaign-context.service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { UserService } from '../../../services/user.service';
import { FilesService } from '../../files/services/files.service';
import { HouseholdsService } from '../../households/services/households-service';
import { SettingsService } from '../services/settings-service';
import { SettingsPage } from '../settings-page';

/**
 * Two admins of one workspace on Workspace → Donations. The settings page, its donations section and
 * the settings service are the real ones; only the request to the server is replaced, by an object
 * that stores exactly the keys it is sent, as `SettingsRepo.upsertMany` does.
 */
describe('Workspace → Donations: reading and saving settings', () => {
  let server: Record<string, unknown>;
  let read: ReturnType<typeof vi.fn>;
  let upsert: ReturnType<typeof vi.fn>;
  let confirm: ReturnType<typeof vi.fn>;
  let donations: Record<string, ReturnType<typeof vi.fn>>;

  const wait = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

  beforeEach(() => {
    server = {
      'organization.name': 'Acme Corp',
      'donations.limit': 1000,
      'donations.restrict_residency': false,
      'donations.allowed_countries': 'CA',
      'donations.allowed_regions': 'ON',
      'donations.residency_acknowledged': true,
      'receipts.agent_name': 'Old agent',
      'receipts.regime': 'political_on', // the agent name field shows only once a receipt type is chosen
    };
    read = vi.fn(async () => ({ ...server }));
    upsert = vi.fn(async ({ entries }: { entries: { key: string; value: unknown }[] }) => {
      for (const entry of entries) server[entry.key] = entry.value;
      return { ...server };
    });
    confirm = vi.fn().mockResolvedValue(true);
    donations = {
      createStripeLoginLink: vi.fn(),
      getDonationPeriods: vi.fn().mockResolvedValue([]),
      getResidencyContext: vi.fn().mockResolvedValue({ country: 'CA', residencyAcknowledged: true }),
      getStripeConnectStatus: vi.fn().mockResolvedValue(null),
      updateDonationPeriod: vi.fn().mockResolvedValue(undefined),
    };
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: DonationsService, useValue: donations },
        { provide: DonationReceiptsService, useValue: { previewReceipt: vi.fn() } },
        { provide: FilesService, useValue: {} },
        {
          provide: HouseholdsService,
          useValue: { getLastFingerprintRecomputation: vi.fn().mockResolvedValue(null) },
        },
        { provide: TokenService, useValue: { getAuthToken: () => null } },
        { provide: ConfirmDialogService, useValue: { confirm } },
        { provide: AlertService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
        { provide: UserService, useValue: {} },
        {
          provide: AuthService,
          useValue: {
            getCurrentUser: vi.fn().mockResolvedValue(null),
            // On a plan without donations the whole section is disabled.
            getUserSignal: () => signal({ role: 'owner', tenant_plan: 'movement', tenant_plan_selected: true }),
          },
        },
        {
          provide: CampaignContextService,
          useValue: {
            ensureLoaded: vi.fn().mockResolvedValue(undefined),
            activeCampaign: () => null,
            activeCampaignId: () => '1',
            campaigns: () => [{ id: '1', name: 'Office', status: 'active' }],
          },
        },
      ],
    });
    Object.assign(TestBed.inject(SettingsService), {
      api: {
        settings: {
          getSnapshot: { query: read },
          getPhoneVerificationStatus: { query: vi.fn().mockResolvedValue({ verified: true, required: false }) },
          upsert: { mutate: upsert },
        },
      },
    });
  });

  async function settle(fixture: ComponentFixture<unknown>): Promise<void> {
    for (let i = 0; i < 3; i++) {
      fixture.detectChanges();
      await wait();
    }
    fixture.detectChanges();
  }

  async function open(section = 'donations'): Promise<ComponentFixture<SettingsPage>> {
    const fixture = TestBed.createComponent(SettingsPage);
    fixture.componentRef.setInput('section', section);
    await settle(fixture);
    return fixture;
  }

  async function goTo(fixture: ComponentFixture<SettingsPage>, section: string): Promise<void> {
    fixture.componentRef.setInput('section', section);
    await settle(fixture);
  }

  function field(fixture: ComponentFixture<unknown>, selector: string): HTMLInputElement {
    const element = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>(selector);
    if (!element) throw new Error(`Nothing on the page matches "${selector}".`);
    return element;
  }

  function type(fixture: ComponentFixture<unknown>, selector: string, value: string): void {
    const input = field(fixture, selector);
    input.value = value;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  function clickSave(fixture: ComponentFixture<unknown>): void {
    const buttons = [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')];
    const save = buttons.find((b) => b.textContent?.trim() === 'Save changes');
    if (!save) throw new Error('No Save button.');
    expect(save.disabled).toBe(false);
    save.click();
  }

  async function pressSave(fixture: ComponentFixture<unknown>): Promise<void> {
    clickSave(fixture);
    await settle(fixture);
  }

  function savedKeys(): string[] {
    const input: { entries: { key: string }[] } | undefined = upsert.mock.calls.at(-1)?.[0];
    return input?.entries.map((entry) => entry.key) ?? [];
  }

  describe('opening the page', () => {
    // F1:ADM-19
    it('shows the limit that another admin saved after this browser read the settings', async () => {
      await TestBed.inject(SettingsService).loadOptional(); // what the app shell does at sign-in
      server['donations.limit'] = 500;
      const fixture = await open();
      expect(field(fixture, '#donation_limit input').value).toBe('500');
      expect(read).toHaveBeenCalledTimes(2); // the shell and the page, not once more for the section
    });

    // F1:ADM-19
    it('reads again when another section is opened, and keeps an edit made in the meantime', async () => {
      const fixture = await open('organization');
      server['donations.limit'] = 500;
      server['receipts.agent_name'] = 'Agent of the other admin';
      await goTo(fixture, 'donations');
      expect(field(fixture, '#donation_limit input').value).toBe('500');

      type(fixture, '#donation_limit input', '750');
      server['donations.limit'] = 600;
      server['receipts.agent_name'] = 'Newest agent';
      await TestBed.inject(SettingsService).load(true);
      await settle(fixture);
      expect(field(fixture, '#donation_limit input').value).toBe('750');
      expect(field(fixture, '#receipt-agent input').value).toBe('Newest agent');
    });

    it('keeps showing what it has when the read for another section fails', async () => {
      const reported = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const fixture = await open('organization');
      read.mockRejectedValueOnce(new Error('offline'));
      await goTo(fixture, 'donations');
      expect(field(fixture, '#donation_limit input').value).toBe('1000');
      expect(reported).toHaveBeenCalled();
      reported.mockRestore();
    });
  });

  describe('Save', () => {
    // F1:ADM-1
    it('sends the changed setting only, so a rule set by another admin meanwhile stays', async () => {
      const fixture = await open();
      server['donations.limit'] = 500;
      server['donations.restrict_residency'] = true;
      type(fixture, '#receipt-agent input', 'New agent');
      await pressSave(fixture);
      expect(server['receipts.agent_name']).toBe('New agent'); // control
      expect.soft(server['donations.restrict_residency']).toBe(true);
      expect.soft(server['donations.limit']).toBe(500);
      expect(savedKeys()).toEqual(['receipts.agent_name']);
      // The answer holds the other admin's values, so the page shows them now.
      expect(field(fixture, '#donation_limit input').value).toBe('500');
      expect(field(fixture, '#restrict_residency').checked).toBe(true);
    });

    it('sends a cleared field', async () => {
      const fixture = await open();
      type(fixture, '#receipt-agent input', '');
      await pressSave(fixture);
      expect(server['receipts.agent_name']).toBe('');
      expect(savedKeys()).toEqual(['receipts.agent_name']);
    });

    // F1:ADM-1: without them the server would apply no restriction, although the page shows one.
    it('sends the shown country and region with the residency rule when they were never stored', async () => {
      delete server['donations.allowed_countries'];
      delete server['donations.allowed_regions'];
      const fixture = await open();
      const rule = field(fixture, '#restrict_residency');
      rule.checked = true;
      rule.dispatchEvent(new Event('change'));
      await pressSave(fixture);
      expect(server['donations.restrict_residency']).toBe(true);
      expect(server['donations.allowed_countries']).toBe('CA');
      expect(server['donations.allowed_regions']).toBe('ON');
    });

    it('does not store the default country while the rule is off', async () => {
      delete server['donations.allowed_countries'];
      const fixture = await open();
      type(fixture, '#receipt-agent input', 'New agent');
      await pressSave(fixture);
      expect(savedKeys()).toEqual(['receipts.agent_name']);
    });

    // F1:ADM-9
    it('keeps text typed while the save is running, and sends it with the next save', async () => {
      const fixture = await open();
      type(fixture, '#donation_limit input', '750');
      let answer: (stored: unknown) => void = () => undefined;
      upsert.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
      clickSave(fixture);
      type(fixture, '#receipt-agent input', 'Typed during the save');
      expect(upsert).toHaveBeenCalledWith(
        { entries: [{ key: 'donations.limit', value: 750 }], reauth: undefined },
        expect.anything(),
      );
      server['donations.limit'] = 750;
      answer({ ...server });
      await settle(fixture);
      expect(field(fixture, '#receipt-agent input').value).toBe('Typed during the save');

      await pressSave(fixture);
      expect(savedKeys()).toEqual(['receipts.agent_name']);
      expect(server['receipts.agent_name']).toBe('Typed during the save');
    });

    // F1:ADM-9: the value typed last equals the one stored before the save, and is an edit all the same.
    it('keeps a value put back while the save is running, and sends it with the next save', async () => {
      const fixture = await open();
      type(fixture, '#donation_limit input', '750');
      let answer: (stored: unknown) => void = () => undefined;
      upsert.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
      clickSave(fixture);
      type(fixture, '#donation_limit input', '1000');
      server['donations.limit'] = 750;
      answer({ ...server });
      await settle(fixture);
      expect(TestBed.inject(SettingsService).getValue('donations.limit')).toBe(750); // control: it was answered
      expect(field(fixture, '#donation_limit input').value).toBe('1000');

      await pressSave(fixture);
      expect(server['donations.limit']).toBe(1000);
    });

    it('keeps the residency switch where it was put while the confirmation is being saved', async () => {
      const fixture = await open();
      const flip = (): void => {
        field(fixture, '#restrict_residency').click();
        fixture.detectChanges();
      };
      let answer: (stored: unknown) => void = () => undefined;
      upsert.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
      flip();
      const buttons = [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')];
      buttons.find((b) => b.textContent?.trim() === 'Confirm residency settings')?.click();
      flip();
      answer({ ...server, 'donations.restrict_residency': true });
      await settle(fixture);
      expect(upsert).toHaveBeenCalledTimes(1); // control: the confirmation was sent
      expect(field(fixture, '#restrict_residency').checked).toBe(false);
      confirm.mockResolvedValue(false);
      expect(await fixture.componentInstance.canDeactivate()).toBe(false); // it is still unsaved
    });
  });

  describe('leaving', () => {
    // F1:ADM-13
    it('asks before a changed donation setting is lost, and not again once it is saved or put back', async () => {
      const fixture = await open();
      const page = fixture.componentInstance;
      expect(await page.canDeactivate()).toBe(true);
      expect(confirm).not.toHaveBeenCalled(); // control: nothing changed, nothing asked

      confirm.mockResolvedValue(false);
      type(fixture, '#donation_limit input', '750');
      expect(await page.canDeactivate()).toBe(false);
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(field(fixture, '#donation_limit input').value).toBe('750'); // Keep editing

      type(fixture, '#donation_limit input', '1000');
      expect(await page.canDeactivate()).toBe(true);

      type(fixture, '#donation_limit input', '750');
      await pressSave(fixture);
      expect(await page.canDeactivate()).toBe(true);
      expect(confirm).toHaveBeenCalledTimes(1);
    });

    // F1:ADM-13
    it('makes the browser ask before the tab closes', async () => {
      const fixture = await open();
      const closing = (): boolean => {
        const event = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(event);
        return event.defaultPrevented;
      };
      expect(closing()).toBe(false);
      type(fixture, '#receipt-agent input', 'New agent');
      expect(closing()).toBe(true);
    });

    // F1:ADM-4
    it('puts the stored values back after Discard changes', async () => {
      const fixture = await open();
      type(fixture, '#donation_limit input', '750');
      expect(await fixture.componentInstance.canDeactivate()).toBe(true);
      fixture.detectChanges();
      expect(field(fixture, '#donation_limit input').value).toBe('1000');
      expect(await fixture.componentInstance.canDeactivate()).toBe(true);
      expect(confirm).toHaveBeenCalledTimes(1);
    });
  });

  // F1:ADM-20
  it('puts a donation period switch back when the server refuses the change', async () => {
    donations['getDonationPeriods']?.mockResolvedValue([
      { id: '7', name: 'Annual', start_date: '2020-01-01', end_date: null, limit_amount: 1000, is_active: true },
    ]);
    donations['updateDonationPeriod']?.mockRejectedValueOnce(new Error('refused'));
    const fixture = await open();
    const toggle = field(fixture, 'input[title="Enable/disable period"]');
    expect(toggle.checked).toBe(true); // control
    toggle.click();
    await settle(fixture);
    expect(donations['updateDonationPeriod']).toHaveBeenCalledWith({ id: '7', is_active: false }); // control
    expect(toggle.checked).toBe(true);
  });

  it('switches a donation period back on after a change whose new list could not be read', async () => {
    const period = { id: '7', name: 'Annual', start_date: '2020-01-01', end_date: null, limit_amount: 1000 };
    let stored = true;
    donations['getDonationPeriods'] = vi
      .fn(async () => [{ ...period, is_active: stored }])
      .mockResolvedValueOnce([{ ...period, is_active: true }])
      .mockRejectedValueOnce(new Error('offline'));
    donations['updateDonationPeriod'] = vi.fn(async (change: { is_active: boolean }) => {
      stored = change.is_active;
    });
    const fixture = await open();
    const toggle = field(fixture, 'input[title="Enable/disable period"]');
    toggle.click();
    await settle(fixture);
    expect(stored).toBe(false); // control
    toggle.click();
    await settle(fixture);
    expect(stored).toBe(true);
    expect(toggle.checked).toBe(true);
  });
});
