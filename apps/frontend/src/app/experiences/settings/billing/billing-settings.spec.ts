import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { PLANS_BY_KEY, subscriberCapForQuantity, type PlanDef } from '@common';
import { of } from 'rxjs';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from '../../../auth/auth-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { BillingSettingsComponent } from './billing-settings';
import type { BillingDetailsSnapshot, BillingUsageSnapshot } from './billing-settings';

/**
 * The downgrade warning is the only thing between a campaign and a silent outage: on Free, its
 * published forms and API keys keep looking live while refusing traffic. These specs pin the two
 * places that warning has to fire (the "Switch to Free" card and the way in to the Stripe portal),
 * the places it must NOT fire (nothing to lose, or a free tenant just updating a card), and the
 * rule that a failed advisory lookup never blocks a billing action the user is entitled to take.
 */
describe('BillingSettingsComponent', () => {
  const FREE_CAP = subscriberCapForQuantity('free', 1);

  let fixture: ComponentFixture<BillingSettingsComponent>;
  let component: BillingSettingsComponent;
  let mockApi: any;
  let mockAlerts: any;
  let mockDialogs: any;
  let mockAuth: any;
  let mockRouter: any;
  /** Records the Stripe handoff. jsdom's `window.location` is unforgeable, so the component
   * funnels both redirects through `redirectTo`, which is what we watch here. */
  let redirects: string[];

  const detailsFor = (over: Partial<BillingDetailsSnapshot> = {}): BillingDetailsSnapshot => ({
    plan: 'grassroots',
    status: 'active',
    interval: 'month',
    endsAt: null,
    stripeCustomerId: 'cus_123',
    stripeSubscriptionId: 'sub_123',
    hasActiveSubscription: true,
    // Mirrors the backend derivation (stored subscription id in a modifiable status), so the
    // existing seeds keep meaning what they meant; explicit overrides still win via the spread.
    canModifySubscription: over.stripeSubscriptionId !== null,
    cancelAtPeriodEnd: false,
    campaignAddon: null,
    extraSeats: 0,
    isMockMode: false,
    ...over,
  });

  const usageFor = (over: Partial<BillingUsageSnapshot> = {}): BillingUsageSnapshot => ({
    subscribers: 120,
    billedQuantity: 0,
    subscriberCap: 15_000,
    emailCap: 120_000,
    monthlyPrice: 89,
    interval: 'month',
    tierMax: 200_000,
    staffSeats: 1,
    seatLimit: 3,
    contacts: 300,
    ...over,
  });

  const noImpact = {
    activeAutomations: 0,
    apiKeys: 0,
    boundaryMaps: 0,
    openEvents: 0,
    openShifts: 0,
    publishedForms: 0,
  };

  /** Builds the fixture with `api` stubbed *before* the first change detection, because
   * `ngOnInit` immediately fires `getDetails`/`getUsage` through it. */
  async function render(
    opts: {
      details?: Partial<BillingDetailsSnapshot>;
      impact?: Partial<typeof noImpact>;
      usage?: Partial<BillingUsageSnapshot>;
    } = {},
  ): Promise<void> {
    mockApi.billing.getDetails.query.mockResolvedValue(detailsFor(opts.details));
    mockApi.billing.getUsage.query.mockResolvedValue(usageFor(opts.usage));
    mockApi.billing.getDowngradeImpact.query.mockResolvedValue({ ...noImpact, ...opts.impact });

    fixture = TestBed.createComponent(BillingSettingsComponent);
    component = fixture.componentInstance;
    (component as any).api = mockApi;
    vi.spyOn(component as any, 'redirectTo').mockImplementation((url: unknown) => {
      redirects.push(url as string);
    });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  beforeEach(async () => {
    mockApi = {
      billing: {
        getDetails: { query: vi.fn() },
        getUsage: { query: vi.fn() },
        getDowngradeImpact: { query: vi.fn() },
        selectFree: { mutate: vi.fn().mockResolvedValue(undefined) },
        createPortal: { mutate: vi.fn().mockResolvedValue({ url: 'https://portal.stripe.test/session' }) },
        createCheckout: { mutate: vi.fn().mockResolvedValue({ url: 'https://checkout.stripe.test/session' }) },
        switchPlan: { mutate: vi.fn().mockResolvedValue({ plan: 'movement', interval: 'month', endsAt: null }) },
        syncSubscription: { mutate: vi.fn().mockResolvedValue({ synced: false, plan: 'free' }) },
        cancelSubscription: { mutate: vi.fn().mockResolvedValue({ endsAt: null, immediate: false }) },
        startCampaignAddon: { mutate: vi.fn().mockResolvedValue({ url: 'https://checkout.stripe.test/addon' }) },
        cancelCampaignAddon: { mutate: vi.fn().mockResolvedValue({ endsAt: null }) },
        resumeCampaignAddon: { mutate: vi.fn().mockResolvedValue(undefined) },
        resumeSubscription: { mutate: vi.fn().mockResolvedValue(undefined) },
        activateMockPlan: { mutate: vi.fn().mockResolvedValue(undefined) },
        cancelMockPlan: { mutate: vi.fn().mockResolvedValue(undefined) },
      },
    };

    mockAlerts = { showSuccess: vi.fn(), showError: vi.fn(), showInfo: vi.fn(), showWarn: vi.fn(), show: vi.fn() };
    // Default: the user backs out. Each test that needs a "yes" opts in explicitly, so a spec can
    // never accidentally pass because the dialog auto-confirmed.
    mockDialogs = { confirm: vi.fn().mockResolvedValue(false) };
    mockAuth = { getCurrentUser: vi.fn().mockResolvedValue(null), getUserSignal: vi.fn() };
    mockRouter = { navigate: vi.fn().mockResolvedValue(true) };
    redirects = [];

    await TestBed.configureTestingModule({
      imports: [BillingSettingsComponent],
      providers: [
        { provide: ActivatedRoute, useValue: { queryParams: of({}), snapshot: { queryParams: {} } } },
        { provide: Router, useValue: mockRouter },
        { provide: AlertService, useValue: mockAlerts },
        { provide: AuthService, useValue: mockAuth },
        { provide: ConfirmDialogService, useValue: mockDialogs },
      ],
    }).compileComponents();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  it('loads details and usage on init', async () => {
    await render();

    expect(mockApi.billing.getDetails.query).toHaveBeenCalled();
    expect(mockApi.billing.getUsage.query).toHaveBeenCalled();
    expect(component['details']()?.plan).toBe('grassroots');
    expect(component['usage']()?.subscribers).toBe(120);
  });

  describe('the Custom domain add-on', () => {
    const panel = (): HTMLElement => fixture.nativeElement.querySelector('[data-testid="domain-addon"]');
    const withDomain = async (detail: unknown): Promise<void> => {
      mockApi.settings = { getCustomDomain: { query: vi.fn().mockResolvedValue(detail) } };
      await render({ details: { plan: 'grassroots', status: 'active' } });
      await fixture.whenStable();
      fixture.detectChanges();
    };
    const ON = { endsAt: '2027-02-01T00:00:00.000Z', cancelled: false, paymentFailed: false };
    const record = { type: 'CNAME', name: 'www', target: 'riverside.pplforms.com' };

    it('names the price and where to set it up, for a workspace without it', async () => {
      await withDomain({ canBuy: true, price: '$100 a year', addon: null, domain: null });
      expect(panel().textContent).toContain('Custom domain');
      expect(panel().textContent).toContain('$100 a year on Grassroots or Movement.');
      expect(panel().textContent).not.toContain('On');
      panel().querySelector('button')?.click();
      expect(mockRouter.navigate).toHaveBeenCalledWith(['/workspace/organization']);
    });

    it('says it is on and names the live domain', async () => {
      const domain = { host: 'www.riverside.example', status: 'active', record, problem: null };
      await withDomain({ canBuy: true, price: '$10 a month', addon: ON, domain });
      expect(panel().textContent).toContain('On');
      expect(panel().textContent).toContain('also open at www.riverside.example.');
      expect(panel().querySelector('button')?.textContent).toContain('Manage in Organization settings');
    });

    it('says a connected domain is not live yet', async () => {
      const domain = { host: 'www.riverside.example', status: 'pending', record, problem: null };
      await withDomain({ canBuy: true, price: '$10 a month', addon: ON, domain });
      expect(panel().textContent).toContain('www.riverside.example once its DNS record is in place.');
    });

    it('still names the price when its state cannot be read', async () => {
      mockApi.settings = { getCustomDomain: { query: vi.fn().mockRejectedValue(new TypeError('offline')) } };
      await render({ details: { plan: 'grassroots', status: 'active' } });
      await fixture.whenStable();
      fixture.detectChanges();
      expect(panel().textContent).toMatch(/\$10 a month|\$100 a year/);
      expect(mockAlerts.showError).not.toHaveBeenCalled();
    });
  });

  describe('the Campaign add-on', () => {
    const renewsOn = new Date('2027-01-30T00:00:00Z');
    const addon = { endsAt: renewsOn, cancelled: false, paymentFailed: false };
    const card = (): string => fixture.nativeElement.textContent.replace(/\s+/g, ' ');
    const press = async (label: string): Promise<void> => {
      const found = [...fixture.nativeElement.querySelectorAll('button')].find((b) => b.textContent.trim() === label);
      if (!found) throw new Error(`no button "${label}"`);
      found.click();
      await fixture.whenStable();
    };

    it('is offered with its price, and opens the page to pay on', async () => {
      await render();
      expect(card()).toContain('+$99');
      await press('Add to my plan');
      expect(redirects).toEqual(['https://checkout.stripe.test/addon']);
    });

    it.each([
      ['on Free', { plan: 'free', canModifySubscription: false }, 'Choose Grassroots or Movement first.'],
      ['while the last payment is failing', { status: 'past_due' }, 'Update your payment method first.'],
      ['when the plan is set to end', { cancelAtPeriodEnd: true }, 'Resume your subscription first.'],
    ])('says why it cannot be bought %s', async (_when, details, reason) => {
      await render({ details });
      expect(card()).toContain(reason);
      await component['changeAddon']();
      expect(mockApi.billing.startCampaignAddon.mutate).not.toHaveBeenCalled();
    });

    it('is removed only after a yes, which names what extra users will cost', async () => {
      await render({
        details: { plan: 'movement', campaignAddon: addon },
        usage: { staffSeats: 8, seatLimit: 10 },
      });
      await press('Remove add-on');
      expect(mockApi.billing.cancelCampaignAddon.mutate).not.toHaveBeenCalled();
      const { message } = mockDialogs.confirm.mock.calls[0][0];
      expect(message).toContain('Everything your team collected stays');
      expect(message).toContain('3 extra users at $60 a month');

      mockDialogs.confirm.mockResolvedValue(true);
      await press('Remove add-on');
      expect(mockApi.billing.cancelCampaignAddon.mutate).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['grassroots', true],
      ['movement', false],
    ])('takes boundary maps away when it is removed on %s: %s', async (plan, taken) => {
      await render({ details: { plan, campaignAddon: addon } });
      await press('Remove add-on');
      const { message } = mockDialogs.confirm.mock.calls[0][0];
      expect(message.includes('New addresses will not be matched to boundary maps')).toBe(taken);
    });

    it('cannot be removed on Grassroots while its seats are needed', async () => {
      await render({ details: { campaignAddon: addon }, usage: { staffSeats: 6, seatLimit: 8 } });
      expect(card()).toContain('Deactivate or delete 3 users');
      await component['changeAddon']();
      expect(mockDialogs.confirm).not.toHaveBeenCalled();
    });

    it('can be kept after all', async () => {
      await render({ details: { campaignAddon: { ...addon, cancelled: true } } });
      await press('Keep the add-on');
      expect(mockApi.billing.resumeCampaignAddon.mutate).toHaveBeenCalledTimes(1);
    });

    it('is named among what ends with the plan', async () => {
      await render({ details: { campaignAddon: addon } });
      expect(await component['downgradeWarning']()).toContain('the Campaign add-on will end');
    });
  });

  describe('extra users', () => {
    it('are part of what the page says is paid', async () => {
      await render({ details: { plan: 'movement', extraSeats: 2 }, usage: { staffSeats: 7, seatLimit: 7 } });
      expect(fixture.nativeElement.textContent).toContain('2 extra users at $40 a month');
    });

    it('are named with their price before a move to Movement, which refuses nobody', async () => {
      await render({ usage: { staffSeats: 7, seatLimit: 8 }, details: { campaignAddon: null } });
      const movement = PLANS_BY_KEY.movement;
      expect(component['ctaDisabled'](movement)).toBe(false);
      await component['choosePlan'](movement);
      expect(mockDialogs.confirm.mock.calls[0][0].message).toContain('2 extra users at $40 a month');
    });
  });

  describe('downgradeWarning', () => {
    const warn = async (impact: Partial<typeof noImpact>): Promise<string | null> => {
      mockApi.billing.getDowngradeImpact.query.mockResolvedValue({ ...noImpact, ...impact });
      return component['downgradeWarning']();
    };

    beforeEach(async () => {
      await render();
    });

    it('is never empty, and does not mention an inbox that Grassroots does not have', async () => {
      const message = await warn({});

      expect(message).toContain('API access turn off');
      expect(message).not.toContain('shared inbox');
    });

    it('warns a Movement workspace about the synced-inbox purge, even when nothing else breaks', async () => {
      component['details'].update((details) => details && { ...details, plan: 'movement' });
      const message = await warn({});

      expect(message).toContain('shared inbox will close');
      expect(message).toContain('permanently deleted 30 days after the downgrade');
      expect(message).not.toContain('published form');
      expect(message).not.toContain('API key');
      expect(message).not.toContain('automation');
    });

    it('names published forms as losing responses, not merely "disabled"', async () => {
      const message = await warn({ publishedForms: 1 });

      expect(message).toContain('1 published form will stop accepting responses');
      expect(message).toContain('sees an error');
    });

    it('names API keys with the integrations that break', async () => {
      const message = await warn({ apiKeys: 1 });

      expect(message).toContain('1 API key will stop working');
      expect(message).toContain('Zapier');
    });

    it('names the events and shifts whose public pages close', async () => {
      const message = await warn({ openEvents: 1, openShifts: 2 });
      expect(message).toContain('1 published event will stop taking registrations');
      expect(message).toContain('2 upcoming volunteer shifts will stop taking sign-ups');
    });

    it('names automations', async () => {
      expect(await warn({ activeAutomations: 1 })).toContain('1 active automation will stop sending');
    });

    it('names boundary maps only when the plan or the add-on includes them now', async () => {
      const lost = 'new addresses will not be matched to your 2 boundary maps';
      expect(await warn({ boundaryMaps: 2 })).not.toContain('boundary map');
      const campaignAddon = { endsAt: null, cancelled: false, paymentFailed: false };
      component['details'].update((details) => details && { ...details, campaignAddon });
      expect(await warn({ boundaryMaps: 2 })).toContain(lost);
      component['details'].update((details) => details && { ...details, plan: 'movement', campaignAddon: null });
      expect(await warn({ boundaryMaps: 2 })).toContain(lost);
    });

    it('pluralizes each count independently', async () => {
      const message = await warn({ publishedForms: 2, apiKeys: 3, activeAutomations: 4 });

      expect(message).toContain('2 published forms');
      expect(message).toContain('3 API keys');
      expect(message).toContain('4 active automations');
    });

    it('joins several losses into one sentence and states exactly what is and is not deleted', async () => {
      const message = await warn({ publishedForms: 1, apiKeys: 1, activeAutomations: 1 });

      expect(message).toMatch(/^On the Free plan, .+; .+; .+\./);
      expect(message).toContain(
        'Your contacts, households and other data are not deleted, and everything except the synced inbox mail resumes if you upgrade again.',
      );
    });

    it('adds the send block when the list is over the Free subscriber cap', async () => {
      component['usage'].set(usageFor({ subscribers: FREE_CAP + 500 }));

      const message = await warn({});

      expect(message).toContain('newsletter sending will be blocked');
      expect(message).toContain((FREE_CAP + 500).toLocaleString('en-US'));
    });

    it('says that people cannot be added when there are more than Free holds', async () => {
      component['usage'].set(usageFor({ contacts: 12_000 }));

      expect(await warn({})).toContain('you have 12,000 contacts and the Free plan includes up to 10,000');
    });

    // A broken advisory query must not become a broken billing page: the user is entitled to
    // move to Free whether or not we can tell them what it costs them.
    it('degrades to no warning when the impact lookup fails', async () => {
      mockApi.billing.getDowngradeImpact.query.mockRejectedValue(new Error('boom'));

      expect(await component['downgradeWarning']()).toBeNull();
      expect(mockAlerts.showError).not.toHaveBeenCalled();
    });
  });

  describe('continueOnFree', () => {
    it('asks nothing in a new workspace, which has no paid plan to lose', async () => {
      await render({
        details: { plan: 'free', status: 'inactive', hasActiveSubscription: false, stripeSubscriptionId: null },
      });

      await component['continueOnFree']();

      expect(mockDialogs.confirm).not.toHaveBeenCalled();
      expect(mockApi.billing.selectFree.mutate).toHaveBeenCalledOnce();
    });

    it('still asks when an unpaid subscription would be given up', async () => {
      await render({ details: { plan: 'free', status: 'unpaid', hasActiveSubscription: false } });

      await component['continueOnFree']();

      expect(mockDialogs.confirm).toHaveBeenCalledOnce();
      expect(mockApi.billing.selectFree.mutate).not.toHaveBeenCalled();
    });

    // On a paid plan the education dialog always fires, because something is always
    // lost, so even a "nothing else to lose" tenant confirms before landing on Free.
    it('educates first, then switches to Free once confirmed', async () => {
      await render({ details: { plan: 'grassroots', hasActiveSubscription: false, stripeSubscriptionId: null } });
      mockDialogs.confirm.mockResolvedValue(true);

      await component['continueOnFree']();

      expect(mockDialogs.confirm).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Move to the Free plan?',
          message: expect.stringContaining('API access turn off'),
        }),
      );
      expect(mockApi.billing.selectFree.mutate).toHaveBeenCalled();
      expect(mockAlerts.showSuccess).toHaveBeenCalled();
      // The page re-reads afterwards, so the card reflects the new plan without a manual reload.
      expect(mockApi.billing.getDetails.query).toHaveBeenCalledTimes(2);
    });

    it('confirms first — as a danger dialog defaulting to staying put — when something breaks', async () => {
      await render({
        details: { plan: 'grassroots', hasActiveSubscription: false, stripeSubscriptionId: null },
        impact: { activeAutomations: 0, apiKeys: 0, publishedForms: 2 },
      });

      await component['continueOnFree']();

      expect(mockDialogs.confirm).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Move to the Free plan?',
          variant: 'danger',
          confirmText: 'Move to Free',
          cancelText: 'Stay on my plan',
          emphasizeCancel: true,
          message: expect.stringContaining('2 published forms will stop accepting responses'),
        }),
      );
    });

    it('does nothing at all when the user backs out', async () => {
      await render({
        details: { plan: 'grassroots', hasActiveSubscription: false, stripeSubscriptionId: null },
        impact: { activeAutomations: 1, apiKeys: 0, publishedForms: 0 },
      });

      await component['continueOnFree']();

      expect(mockApi.billing.selectFree.mutate).not.toHaveBeenCalled();
      // Leaving the card spinning forever would be the worst outcome of a cancel.
      expect(component['pendingPlan']()).toBeNull();
      expect(mockAlerts.showSuccess).not.toHaveBeenCalled();
    });

    it('proceeds once the user confirms', async () => {
      await render({
        details: { plan: 'grassroots', hasActiveSubscription: false, stripeSubscriptionId: null },
        impact: { activeAutomations: 1, apiKeys: 0, publishedForms: 0 },
      });
      mockDialogs.confirm.mockResolvedValue(true);

      await component['continueOnFree']();

      expect(mockApi.billing.selectFree.mutate).toHaveBeenCalled();
      expect(component['pendingPlan']()).toBeNull();
    });

    it('surfaces a failed switch and releases the card', async () => {
      await render({ details: { plan: 'grassroots', hasActiveSubscription: false, stripeSubscriptionId: null } });
      mockDialogs.confirm.mockResolvedValue(true);
      mockApi.billing.selectFree.mutate.mockRejectedValue(new Error('Plan change rejected.'));

      await component['continueOnFree']();

      expect(mockAlerts.showError).toHaveBeenCalledWith('Plan change rejected.');
      expect(component['pendingPlan']()).toBeNull();
    });
  });

  describe('a failing payment', () => {
    const pageText = (): string => ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');

    it('says the plan stays while Stripe retries, and what is on hold', async () => {
      await render({ details: { status: 'past_due' } });
      expect(pageText()).toContain('Payment failed');
      expect(pageText()).toContain(
        'Your plan and its features stay on, but newsletters and automated emails are on hold',
      );
      expect(pageText()).not.toContain('Subscription unpaid');
    });

    it('says the workspace is on Free once Stripe has given up, and how to restore the plan', async () => {
      await render({
        details: { plan: 'free', status: 'unpaid', hasActiveSubscription: false, canModifySubscription: false },
      });
      expect(pageText()).toContain('Subscription unpaid');
      expect(pageText()).toContain('so this workspace is on the Free plan');
      expect(pageText()).toContain('open Invoices & payment method and pay the latest invoice');
    });

    it.each(['unpaid', 'canceled'])(
      'says that only owners can sign in when too many users remain (%s)',
      async (status) => {
        const details = { plan: 'free', status, hasActiveSubscription: false, canModifySubscription: false };
        await render({ details, usage: { staffSeats: 4 } });
        expect(pageText()).toContain('Only owners can sign in to this workspace. You have 4 users');
        expect(pageText()).toContain('Deactivate or delete 2 users');
      },
    );

    it('does not say so when the users fit Free', async () => {
      await render({ details: { plan: 'free', status: 'unpaid' }, usage: { staffSeats: 2 } });
      expect(pageText()).not.toContain('Only owners can sign in');
    });

    it('says neither for a subscription in good standing', async () => {
      await render();
      expect(pageText()).not.toContain('Payment failed');
      expect(pageText()).not.toContain('Subscription unpaid');
    });
  });

  describe('openPortal', () => {
    it('never nags a free tenant — the portal is also the "update my card" path', async () => {
      await render({
        details: { plan: 'free', hasActiveSubscription: true, stripeSubscriptionId: null },
        impact: { activeAutomations: 3, apiKeys: 3, publishedForms: 3 },
      });

      await component['openPortal']();

      expect(mockApi.billing.getDowngradeImpact.query).not.toHaveBeenCalled();
      expect(mockDialogs.confirm).not.toHaveBeenCalled();
      expect(mockApi.billing.createPortal.mutate).toHaveBeenCalled();
    });

    // A paid tenant always has something to lose on the way to Free, so
    // the way into the portal always warns (declining stays put; card-only changes are named as
    // unaffected in the dialog copy).
    it('warns a paid tenant even when no forms/keys/automations would break', async () => {
      await render();

      await component['openPortal']();

      expect(mockDialogs.confirm).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Before you change your plan',
          message: expect.stringContaining('API access turn off'),
        }),
      );
      expect(redirects).toEqual([]);

      mockDialogs.confirm.mockResolvedValue(true);
      await component['openPortal']();
      expect(redirects).toEqual(['https://portal.stripe.test/session']);
    });

    // We cannot warn inside Stripe's own UI, and by the time the webhook lands the forms are
    // already dead — so the warning has to happen on the way in.
    it('warns a paid tenant with something to lose, and says card changes are unaffected', async () => {
      await render({ impact: { activeAutomations: 0, apiKeys: 2, publishedForms: 0 } });

      await component['openPortal']();

      expect(mockDialogs.confirm).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Before you change your plan',
          variant: 'warning',
          confirmText: 'Open billing portal',
          message: expect.stringContaining('2 API keys will stop working'),
        }),
      );
      const { message } = mockDialogs.confirm.mock.calls[0][0];
      expect(message).toContain('If you cancel or move to the Free plan:');
      expect(message).toContain('Changing your payment details is unaffected.');
    });

    it('stays put when the user declines the warning', async () => {
      await render({ impact: { activeAutomations: 0, apiKeys: 2, publishedForms: 0 } });

      await component['openPortal']();

      expect(mockApi.billing.createPortal.mutate).not.toHaveBeenCalled();
      expect(component['portalPending']()).toBe(false);
      expect(redirects).toEqual([]);
    });

    it('opens the portal once the user acknowledges', async () => {
      await render({ impact: { activeAutomations: 0, apiKeys: 2, publishedForms: 0 } });
      mockDialogs.confirm.mockResolvedValue(true);

      await component['openPortal']();

      expect(mockApi.billing.createPortal.mutate).toHaveBeenCalled();
      expect(redirects).toEqual(['https://portal.stripe.test/session']);
    });

    it('releases the button when the portal cannot be opened', async () => {
      await render();
      mockDialogs.confirm.mockResolvedValue(true);
      mockApi.billing.createPortal.mutate.mockResolvedValue({ url: null });

      await component['openPortal']();

      expect(mockAlerts.showError).toHaveBeenCalledWith('Stripe did not return a page to open. Try again.');
      expect(component['portalPending']()).toBe(false);
    });
  });

  /** The Free CTA is what makes `continueOnFree` reachable at all, so its gating is part of the
   * same contract: a tenant that cannot safely land on Free must never be offered the button
   * without being told why. */
  describe('choosing Free from the plan cards', () => {
    const freePlan = (): PlanDef => {
      const plan = component['plans'].find((p) => p.key === 'free');
      if (!plan) throw new Error('Free should be one of the displayed plan cards.');
      return plan;
    };

    /**
     * With a live subscription, moving to Free IS the cancellation. The card used to be greyed
     * out with a note telling the user to press a different button that ran exactly the flow they
     * had just asked for, so it now runs that flow itself.
     */
    it('runs the cancellation flow for a subscriber instead of greying the card out', async () => {
      await render();
      mockDialogs.confirm.mockResolvedValue(true);
      mockApi.billing.cancelSubscription.mutate.mockResolvedValue({ endsAt: null, immediate: false });

      expect(component['freeIsCancellation']()).toBe(true);
      expect(component['blockedReason'](freePlan())).toBeNull();
      expect(component['ctaDisabled'](freePlan())).toBe(false);
      expect(component['ctaLabel'](freePlan())).toBe('Downgrade to Free');

      await component['choosePlan'](freePlan());

      expect(mockDialogs.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Cancel your subscription?' }));
      expect(mockApi.billing.cancelSubscription.mutate).toHaveBeenCalled();
      // Never the plain Free selection: the backend refuses it while a subscription is live.
      expect(mockApi.billing.selectFree.mutate).not.toHaveBeenCalled();
    });

    /** A second cancellation would be a no-op the user cannot tell apart from the first. */
    it('blocks — and dates — a card whose cancellation is already scheduled', async () => {
      await render({ details: { cancelAtPeriodEnd: true, endsAt: new Date('2026-09-30T00:00:00Z') } });

      expect(component['blockedReason'](freePlan())).toContain('Already scheduled');
      expect(component['ctaDisabled'](freePlan())).toBe(true);
    });

    it('blocks — and explains — a list that has outgrown the Free ceiling', async () => {
      await render({
        details: { plan: 'grassroots', stripeSubscriptionId: null },
        usage: { subscribers: FREE_CAP + 1 },
      });

      expect(component['outgrewFree']()).toBe(true);
      expect(component['blockedReason'](freePlan())).toContain(`${FREE_CAP.toLocaleString('en-US')}-subscriber Free`);
      expect(component['ctaDisabled'](freePlan())).toBe(true);
    });

    it('says that synced mail is deleted when Movement moves down to Grassroots', async () => {
      await render({ details: { plan: 'movement' } });

      await component['switchTo'](component['plans'].find((p) => p.key === 'grassroots') as PlanDef);

      const message = mockDialogs.confirm.mock.calls[0]?.[0].message;
      expect(message).toContain('Shared inbox (mailbox sync)');
      expect(message).toContain('permanently deleted 30 days after the switch');
    });

    it('blocks a smaller plan until the users fit it, and says how many to remove', async () => {
      await render({ details: { plan: 'movement' }, usage: { staffSeats: 7 } });
      const card = (key: string): PlanDef => component['plans'].find((p) => p.key === key) as PlanDef;

      expect(component['blockedReason'](card('free'))).toContain('Deactivate or delete 5 users');
      expect(component['blockedReason'](card('grassroots'))).toContain('Deactivate or delete 4 users');
      expect(component['ctaDisabled'](card('free'))).toBe(true);
      expect(component['ctaDisabled'](card('grassroots'))).toBe(true);
    });

    it('allows Free with exactly as many users as it includes', async () => {
      await render({ usage: { staffSeats: 2 } });
      expect(component['blockedReason'](freePlan())).toBeNull();
    });

    it('sends the Downgrade button to the Users page instead of canceling when there are too many users', async () => {
      await render({ usage: { staffSeats: 4 } });
      mockDialogs.confirm.mockResolvedValue(true);

      await component['startCancelFlow']();

      expect(mockDialogs.confirm).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ message: expect.stringContaining('Deactivate or delete 2 users') }),
      );
      expect(mockRouter.navigate).toHaveBeenCalledWith(['/users']);
      expect(mockApi.billing.cancelSubscription.mutate).not.toHaveBeenCalled();
    });

    it('refuses to act on a blocked card even if the click gets through', async () => {
      await render({ usage: { subscribers: FREE_CAP + 1 } });

      await component['choosePlan'](freePlan());

      expect(mockApi.billing.selectFree.mutate).not.toHaveBeenCalled();
      expect(mockApi.billing.cancelSubscription.mutate).not.toHaveBeenCalled();
      expect(mockDialogs.confirm).not.toHaveBeenCalled();
    });

    it('routes an allowed Free choice through the downgrade warning', async () => {
      await render({
        details: { plan: 'grassroots', stripeSubscriptionId: null },
        impact: { activeAutomations: 0, apiKeys: 0, publishedForms: 1 },
      });

      expect(component['ctaDisabled'](freePlan())).toBe(false);

      await component['choosePlan'](freePlan());

      expect(mockDialogs.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Move to the Free plan?' }));
      expect(mockApi.billing.selectFree.mutate).not.toHaveBeenCalled();
    });
  });

  /** With a live subscription, a plan change must UPDATE it in place. Routing it through
   * Checkout created a second subscription that nothing canceled — double-billing. */
  describe('in-place plan switch for a live subscription', () => {
    const paidPlan = (key: 'grassroots' | 'movement'): PlanDef => {
      const plan = component['plans'].find((p) => p.key === key);
      if (!plan) throw new Error(`${key} should be one of the displayed plan cards.`);
      return plan;
    };

    it('confirms, then switches in place — never through Checkout', async () => {
      await render();
      mockDialogs.confirm.mockResolvedValue(true);

      await component['choosePlan'](paidPlan('movement'));

      expect(mockDialogs.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Upgrade to Movement?' }));
      expect(mockApi.billing.switchPlan.mutate).toHaveBeenCalledWith({ plan: 'movement', interval: 'month' });
      expect(mockApi.billing.createCheckout.mutate).not.toHaveBeenCalled();
      expect(redirects).toEqual([]);
    });

    it('does nothing when the dialog is declined', async () => {
      await render();

      await component['choosePlan'](paidPlan('movement'));

      expect(mockDialogs.confirm).toHaveBeenCalled();
      expect(mockApi.billing.switchPlan.mutate).not.toHaveBeenCalled();
    });

    it.each([
      ['without the Campaign add-on', null, true],
      ['with it', { endsAt: null, cancelled: false, paymentFailed: false }, false],
    ])('names boundary maps among what turns off on Grassroots %s', async (_label, campaignAddon, lost) => {
      await render({ details: { plan: 'movement', campaignAddon } });
      await component['choosePlan'](paidPlan('grassroots'));
      expect(mockDialogs.confirm.mock.calls[0][0].message.includes('Boundary maps')).toBe(lost);
    });

    it('names the Movement-only features that turn off before a paid downgrade', async () => {
      await render({ details: { plan: 'movement' } });
      mockDialogs.confirm.mockResolvedValue(true);

      await component['choosePlan'](paidPlan('grassroots'));

      const dialog = mockDialogs.confirm.mock.calls[0][0];
      expect(dialog.title).toBe('Switch to Grassroots?');
      expect(dialog.variant).toBe('danger');
      expect(dialog.message).toContain('Shared inbox');
      // The Campaign add-on works on either plan, so its tools stay.
      expect(dialog.message).not.toContain('Canvassing');
      expect(mockApi.billing.switchPlan.mutate).toHaveBeenCalledWith({ plan: 'grassroots', interval: 'month' });
    });

    // F1:ADM-15. The Monthly/Annual toggle started on Monthly for an annual subscriber too, so a plan change
    // moved them to monthly billing.
    it.each([
      ['movement', 'grassroots', '$890/year', 'billed annually as $890'],
      ['grassroots', 'movement', '$290/year', 'billed annually as $290'],
    ] as const)('keeps annual billing when an annual subscriber chooses %s', async (target, current, price, note) => {
      await render({ details: { plan: current, interval: 'year' }, usage: { interval: 'year' } });
      mockDialogs.confirm.mockResolvedValue(true);

      expect(component['ctaLabel'](paidPlan(current))).toBe('Current plan');
      expect(component['ctaDisabled'](paidPlan(current))).toBe(true);
      expect(fixture.nativeElement.textContent).toContain(note);

      await component['choosePlan'](paidPlan(target));

      const { message } = mockDialogs.confirm.mock.calls[0][0];
      expect(message).toContain(price);
      expect(message).not.toContain('Your billing also changes');
      expect(mockApi.billing.switchPlan.mutate).toHaveBeenCalledWith({ plan: target, interval: 'year' });
    });

    it('keeps an interval the user picked before a first purchase when the page reads the plan again', async () => {
      await render({ details: { plan: 'free', hasActiveSubscription: false, stripeSubscriptionId: null } });
      component['billingInterval'].set('year');

      await component['loadBilling']();

      expect(component['billingInterval']()).toBe('year');
    });

    it('starts on monthly again once an annual subscription has ended', async () => {
      await render({ details: { interval: 'year' }, usage: { interval: 'year' } });
      mockApi.billing.getDetails.query.mockResolvedValue(
        detailsFor({ plan: 'free', stripeSubscriptionId: null, interval: 'month' }),
      );

      await component['loadBilling']();

      expect(component['billingInterval']()).toBe('month');
    });

    // The dialog must name the change when the user picks the other interval on purpose.
    it.each([
      ['movement', 'grassroots', 'Upgrade to Movement?'],
      ['grassroots', 'movement', 'Switch to Grassroots?'],
    ] as const)(
      'says that choosing %s with Monthly selected also changes annual billing to monthly',
      async (target, current, title) => {
        await render({ details: { plan: current, interval: 'year' }, usage: { interval: 'year' } });
        component['billingInterval'].set('month');

        await component['choosePlan'](paidPlan(target));

        const dialog = mockDialogs.confirm.mock.calls[0][0];
        expect(dialog.title).toBe(title);
        expect(dialog.message).toContain('Your billing also changes from annual to monthly.');
        expect(dialog.message).toContain('To stay on annual billing');
        expect(dialog.message).not.toContain('rest of this billing period');
      },
    );

    it('says that a plan change also changes monthly billing to annual', async () => {
      await render();
      component['billingInterval'].set('year');

      await component['choosePlan'](paidPlan('movement'));

      const { message } = mockDialogs.confirm.mock.calls[0][0];
      expect(message).toContain('Your billing also changes from monthly to annual.');
      expect(message).toContain('Stripe invoices the annual price now');
    });

    it('does not mention the interval when a plan change keeps it', async () => {
      await render({ details: { interval: 'year' }, usage: { interval: 'year' } });
      component['billingInterval'].set('year');

      await component['choosePlan'](paidPlan('movement'));

      expect(mockDialogs.confirm.mock.calls[0][0].message).not.toContain('Your billing also changes');
    });

    it('offers the current plan card as a billing-interval switch', async () => {
      await render();
      mockDialogs.confirm.mockResolvedValue(true);
      component['billingInterval'].set('year');

      expect(component['ctaDisabled'](paidPlan('grassroots'))).toBe(false);
      expect(component['ctaLabel'](paidPlan('grassroots'))).toBe('Switch to annual billing');

      await component['choosePlan'](paidPlan('grassroots'));

      expect(mockApi.billing.switchPlan.mutate).toHaveBeenCalledWith({ plan: 'grassroots', interval: 'year' });
    });

    it('still uses Checkout for a first-time subscriber', async () => {
      await render({ details: { plan: 'free', hasActiveSubscription: false, stripeSubscriptionId: null } });

      await component['choosePlan'](paidPlan('grassroots'));

      expect(mockApi.billing.createCheckout.mutate).toHaveBeenCalledWith({ plan: 'grassroots', interval: 'month' });
      expect(mockApi.billing.switchPlan.mutate).not.toHaveBeenCalled();
      expect(redirects).toEqual(['https://checkout.stripe.test/session']);
    });
  });

  describe('returning from Stripe', () => {
    const cleared = [[], expect.objectContaining({ queryParams: expect.objectContaining({ checkout_success: null }) })];

    beforeEach(() => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
    });

    async function returnWith(
      params: Record<string, string>,
      details: Partial<BillingDetailsSnapshot> = {},
    ): Promise<void> {
      TestBed.overrideProvider(ActivatedRoute, {
        useValue: { queryParams: of(params), snapshot: { queryParams: params } },
      });
      await render({ details });
      const shown = [mockAlerts.showSuccess, mockAlerts.showWarn, mockAlerts.showInfo, mockAlerts.showError];
      await vi.waitFor(() => expect(shown.some((fn) => fn.mock.calls.length > 0)).toBe(true));
      await fixture.whenStable();
    }

    it('names the current plan once Stripe confirms it', async () => {
      mockApi.billing.syncSubscription.mutate.mockResolvedValue({ synced: true, plan: 'movement' });
      await returnWith({ checkout_success: 'true' }, { plan: 'movement' });

      expect(mockAlerts.showSuccess).toHaveBeenCalledWith('Your current plan is Movement.');
      expect(mockRouter.navigate).toHaveBeenCalledWith(...cleared);
    });

    it.each(['past_due', 'unpaid'])('warns about the payment when the subscription is %s', async (status) => {
      mockApi.billing.syncSubscription.mutate.mockResolvedValue({ synced: true, plan: 'movement' });
      await returnWith({ checkout_success: 'true' }, { plan: 'movement', status });

      expect(mockAlerts.showWarn).toHaveBeenCalledWith(
        'Your current plan is Movement. Your last payment didn’t go through. Check your payment method.',
      );
    });

    it('does not claim a change, and checks again on reload, when Stripe reports no subscription', async () => {
      await returnWith({ checkout_success: 'true' }, { plan: 'free' });

      expect(mockAlerts.showWarn).toHaveBeenCalledWith(
        'We couldn’t confirm your plan change. Reload Billing to check your plan.',
      );
      expect(mockRouter.navigate).not.toHaveBeenCalled();
    });

    it('gives one explanation, and checks again on reload, when the check fails', async () => {
      mockApi.billing.syncSubscription.mutate.mockRejectedValue(new Error('offline'));
      await returnWith({ checkout_success: 'true' });

      expect(mockApi.billing.syncSubscription.mutate).toHaveBeenCalledWith(undefined, {
        context: { skipErrorHandler: true },
      });
      expect(mockAlerts.showWarn).toHaveBeenCalledTimes(1);
      expect(mockRouter.navigate).not.toHaveBeenCalled();
    });

    it('keeps the confirmed plan in the message when only the page details fail to reload', async () => {
      mockApi.billing.syncSubscription.mutate.mockImplementation(() => {
        mockApi.billing.getDetails.query.mockRejectedValue(new Error('offline'));
        return Promise.resolve({ synced: true, plan: 'movement' });
      });
      await returnWith({ checkout_success: 'true' });

      await vi.waitFor(() =>
        expect(mockAlerts.showInfo).toHaveBeenCalledWith(
          'Your current plan is Movement. Reload Billing to see the details.',
        ),
      );
      expect(mockAlerts.showSuccess).not.toHaveBeenCalled();
    });

    it('says the portal return could not be checked when the request fails', async () => {
      mockApi.billing.syncSubscription.mutate.mockRejectedValue(new Error('offline'));
      await returnWith({ portal_return: 'true' });

      expect(mockAlerts.showError).toHaveBeenCalledWith(
        'We couldn’t check your subscription with Stripe. Reload Billing to try again.',
      );
      expect(mockRouter.navigate).not.toHaveBeenCalled();
    });
  });

  it('disables every billing action while one is running, including while it checks what Free switches off', async () => {
    await render();
    const actions = (): HTMLButtonElement[] =>
      [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')].filter((button) =>
        /Invoices|Downgrade to Free|Upgrade to|Switch to/.test(button.textContent ?? ''),
      );
    expect(actions().some((button) => !button.disabled)).toBe(true);

    let answer!: (impact: typeof noImpact) => void;
    mockApi.billing.getDowngradeImpact.query.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const running = (component as any).startCancelFlow();
    fixture.detectChanges();
    expect(actions().length).toBeGreaterThan(1);
    expect(actions().every((button) => button.disabled)).toBe(true);

    answer(noImpact);
    await running;
    fixture.detectChanges();
    expect(actions().some((button) => !button.disabled)).toBe(true);
  });
});
