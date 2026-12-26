import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { ActivatedRoute, Router, provideRouter } from '@angular/router';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TasksService } from '@experiences/tasks/services/tasks-service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ActivityService } from '@experiences/activity/services/activity.service';
import { TagsService } from '@experiences/tags/services/tags-service';
import { DeliveriesRequestsService } from '@experiences/deliveries/services/deliveries-requests-service';
import { PersonView } from './person-view';
import { UserService } from '../../../services/user.service';
import { PersonsService } from '../services/persons-service';
import { HouseholdsService } from '../../households/services/households-service';
import { VolunteerService } from '../../../services/api/volunteer-service';
import { DonationsService } from '../../../services/api/donations-service';
import { CampaignContextService } from '../../../services/campaign-context.service';
import { AuthService } from '../../../auth/auth-service';
import { RecordDonationDialog } from '../../donations/ui/record-donation-dialog';
import { NO_ADDRESS_PARAMS } from '@frontend/testing/no-address-params';

/** Dollar amounts whose naive `* 100` is not a whole number, with the cents they must become. */
const FLOAT_TRAP_AMOUNTS: ReadonlyArray<readonly [string, number]> = [
  ['19.99', 1999],
  ['0.07', 7],
  ['1.15', 115],
  ['4.35', 435],
];

describe('PersonView donation amount to cents', () => {
  let fixture: ComponentFixture<PersonView>;
  let donationsSvc: any;

  beforeEach(async () => {
    donationsSvc = {
      getStats: vi.fn().mockResolvedValue({ cumulativeAmount: 0, limitAmount: 500, remainingAmount: 500 }),
      getHistory: vi.fn().mockResolvedValue([]),
      getPersonPledges: vi.fn().mockResolvedValue([]),
      getPortalLinkStatus: vi
        .fn()
        .mockResolvedValue({ live_count: 0, last_created_at: null, last_used_at: null, expires_at: null }),
      checkEligibility: vi.fn().mockResolvedValue({ eligible: true }),
      // No url, so the component shows an error instead of navigating the browser.
      createCheckout: vi.fn().mockResolvedValue({ url: null }),
    };

    await TestBed.configureTestingModule({
      imports: [PersonView],
      providers: [
        provideRouter([]),
        { provide: AlertService, useValue: { showError: vi.fn(), showSuccess: vi.fn(), showInfo: vi.fn() } },
        { provide: UserService, useValue: { getUsers: vi.fn().mockResolvedValue([]) } },
        {
          provide: HouseholdsService,
          useValue: {
            getById: vi
              .fn()
              .mockResolvedValue({ id: 'h1', street1: 'Main St', city: 'Toronto', state: 'ON', country: 'CA' }),
          },
        },
        {
          provide: PersonsService,
          useValue: {
            getById: vi.fn().mockResolvedValue({ id: 'p1', first_name: 'John', last_name: 'Doe', household_id: 'h1' }),
            getTags: vi.fn().mockResolvedValue([]),
            getActivity: vi.fn().mockResolvedValue({ emails: [], newsletters: [] }),
            getPeopleInHousehold: vi.fn().mockResolvedValue([]),
          },
        },
        {
          provide: VolunteerService,
          useValue: {
            getVolunteerStats: vi.fn().mockResolvedValue({ shifts_count: 0, total_hours: 0 }),
            getHistoryForPerson: vi.fn().mockResolvedValue([]),
          },
        },
        {
          provide: ActivatedRoute,
          useValue: {
            ...NO_ADDRESS_PARAMS,
            snapshot: { paramMap: { get: vi.fn().mockReturnValue('p1') }, queryParams: {} },
          },
        },
        {
          provide: ActivityService,
          useValue: { getActivities: vi.fn().mockResolvedValue({ rows: [], totalCount: 0 }) },
        },
        { provide: DonationsService, useValue: donationsSvc },
        {
          provide: TagsService,
          useValue: { getAll: vi.fn().mockResolvedValue({ rows: [], count: 0 }), refreshCount: signal(0) },
        },
        {
          provide: CampaignContextService,
          useValue: {
            ensureLoaded: vi.fn().mockResolvedValue(undefined),
            activeCampaignId: () => 'c1',
            activeCampaign: () => ({ id: 'c1', name: 'Office' }),
            isArchivedContext: () => false,
            seatLabel: () => 'Ward',
            seatLabelPlural: () => 'Wards',
            subdivisionLabel: () => 'Poll',
            subdivisionLabelPlural: () => 'Polls',
          },
        },
        {
          provide: DeliveriesRequestsService,
          useValue: { getSignStatus: vi.fn().mockResolvedValue({ request: null, open_in_other_campaign: null }) },
        },
        { provide: AuthService, useValue: { getUserSignal: () => signal(null) } },
        { provide: TasksService, useValue: { getForPerson: vi.fn().mockResolvedValue({ rows: [], count: 0 }) } },
      ],
    }).compileComponents();

    vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    fixture = TestBed.createComponent(PersonView);
    fixture.componentRef.setInput('id', 'p1');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  });

  /** Opens the collect-donation dialog, types the amount into its field, then submits. */
  async function typeAmountAndSubmit(typed: string): Promise<void> {
    (fixture.componentInstance as any).openCollectDonation();
    fixture.detectChanges();
    const input: HTMLInputElement = fixture.nativeElement.querySelector('#donation_input');
    input.value = typed;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    await (fixture.componentInstance as any).submitDonation();
  }

  it('control: a whole-dollar amount (50) is sent as 5000 cents to the eligibility check and to checkout', async () => {
    await typeAmountAndSubmit('50');

    expect(donationsSvc.checkEligibility).toHaveBeenCalledTimes(1);
    expect(donationsSvc.checkEligibility.mock.calls[0][0].amountCents).toBe(5000);
    expect(donationsSvc.createCheckout).toHaveBeenCalledTimes(1);
    expect(donationsSvc.createCheckout.mock.calls[0][0].amountCents).toBe(5000);
  });

  for (const [typed, cents] of FLOAT_TRAP_AMOUNTS) {
    // CRM-2 (REVIEW8.md / REVIEW10.md): the page used to send `amount * 100` without rounding.
    it(`sends $${typed} as ${cents} whole cents to the eligibility check and to checkout`, async () => {
      await typeAmountAndSubmit(typed);

      expect(donationsSvc.checkEligibility).toHaveBeenCalledTimes(1);
      expect(donationsSvc.checkEligibility.mock.calls[0][0].amountCents).toBe(cents);
      expect(donationsSvc.createCheckout).toHaveBeenCalledTimes(1);
      expect(donationsSvc.createCheckout.mock.calls[0][0].amountCents).toBe(cents);
    });
  }

  it('refuses an amount that rounds to no cents, and sends nothing', async () => {
    await typeAmountAndSubmit('0.004');

    expect(TestBed.inject(AlertService).showError).toHaveBeenCalledWith('Please specify a valid donation amount.');
    expect(donationsSvc.checkEligibility).not.toHaveBeenCalled();
  });

  it('records the amount in a mock-checkout return link (19.99) as 1999 whole cents', async () => {
    donationsSvc.confirmMockDonation = vi.fn().mockResolvedValue({ id: 'd1' });
    const route = TestBed.inject(ActivatedRoute) as any;
    route.snapshot.queryParams = { mock_donation_success: 'true', session_id: 's1', amount: '19.99' };

    const returned = TestBed.createComponent(PersonView);
    returned.componentRef.setInput('id', 'p1');
    returned.detectChanges();

    await vi.waitFor(() => expect(donationsSvc.confirmMockDonation).toHaveBeenCalledTimes(1));
    expect(donationsSvc.confirmMockDonation.mock.calls[0][0].amountCents).toBe(1999);
  });

  // UX-06: the only button here led staff who held a cheque to a card payment.
  describe('recording a gift that was not paid by card', () => {
    const page = (): HTMLElement => fixture.nativeElement;
    const button = (name: string): HTMLButtonElement | undefined =>
      [...page().querySelectorAll('button')].find((b) => b.textContent?.trim() === name);
    const giftDialog = (): any => (fixture.componentInstance as any).giftDialog();

    beforeEach(async () => {
      donationsSvc.getResidencyContext = vi.fn().mockResolvedValue({ country: 'CA' });
      donationsSvc.recordDonation = vi.fn().mockResolvedValue({ id: 'd1' });
      (fixture.componentInstance as any).tabs.open('donations');
      fixture.detectChanges();
      await fixture.whenStable();
      for (const dialog of page().querySelectorAll('dialog')) {
        dialog.showModal = vi.fn();
        dialog.close = vi.fn();
      }
    });

    it('opens for this person and their address, and shows the gift on the page afterwards', async () => {
      expect(button('Take a card payment')).toBeDefined();
      page().querySelector<HTMLButtonElement>('pc-empty-state button')?.click();
      expect(giftDialog().selectedDonor()).toMatchObject({ id: 'p1', first_name: 'John' });
      expect([giftDialog().street(), giftDialog().city(), giftDialog().country()]).toEqual([
        'Main St',
        'Toronto',
        'CA',
      ]);

      giftDialog().postal.set('M5V 1A1');
      giftDialog().method.set('check');
      giftDialog().amount.set(25);
      donationsSvc.getHistory.mockResolvedValue([{ id: 'd1', amount: 2500, status: 'succeeded', method: 'check' }]);
      await giftDialog().submit();
      await vi.waitFor(() => expect((fixture.componentInstance as any).donationHistory()).toHaveLength(1));
      fixture.detectChanges();

      expect(donationsSvc.recordDonation).toHaveBeenCalledWith(
        expect.objectContaining({ personId: 'p1', amountCents: 2500, method: 'check' }),
      );
      expect(page().querySelector('pc-empty-state button')).toBeNull();
      expect(button('Record donation')).toBeDefined();
    });

    it('is closed when the page moves to another person', async () => {
      const close = vi.spyOn(giftDialog(), 'close');
      fixture.componentRef.setInput('id', 'p2');
      fixture.detectChanges();
      await vi.waitFor(() => expect(close).toHaveBeenCalled());
    });
  });

  describe('returning from checkout', () => {
    beforeEach(() => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      donationsSvc.confirmDonation = vi.fn().mockResolvedValue({ id: 'd1' });
      donationsSvc.confirmMockDonation = vi.fn().mockResolvedValue({ id: 'd1' });
      donationsSvc.getHistory.mockClear();
      donationsSvc.getStats.mockClear();
    });

    function returnWith(queryParams: Record<string, string>): void {
      const route = TestBed.inject(ActivatedRoute) as any;
      route.snapshot.queryParams = queryParams;
      const returned = TestBed.createComponent(PersonView);
      returned.componentRef.setInput('id', 'p1');
      returned.detectChanges();
    }

    /** The return parameters are gone from the address before the payment is confirmed. */
    function expectParamsClearedBefore(confirm: ReturnType<typeof vi.fn>): void {
      const navigate = vi.mocked(TestBed.inject(Router).navigate);
      const clearing = navigate.mock.calls.findIndex(
        ([, extras]) => extras?.replaceUrl === true && Object.keys(extras.queryParams ?? { none: 1 }).length === 0,
      );
      expect(clearing).toBeGreaterThanOrEqual(0);
      expect(navigate.mock.invocationCallOrder[clearing]).toBeLessThan(confirm.mock.invocationCallOrder[0] ?? 0);
    }

    /** Panels left real in this file report their own failed requests, so only this text is checked. */
    function expectNoPaymentError(): void {
      const shown = vi.mocked(TestBed.inject(AlertService).showError).mock.calls.map(([message]) => message);
      expect(shown.filter((message) => message.includes('We couldn’t confirm'))).toEqual([]);
    }

    it('reports a recorded donation', async () => {
      returnWith({ checkout_success: 'true', session_id: 'cs_1' });
      const alerts = TestBed.inject(AlertService);
      await vi.waitFor(() => expect(alerts.showSuccess).toHaveBeenCalledWith('Donation recorded.'));
      expectParamsClearedBefore(donationsSvc.confirmDonation);
      expectNoPaymentError();
    });

    it('says the payment is unconfirmed when confirming fails', async () => {
      donationsSvc.confirmDonation.mockRejectedValue(new Error('offline'));
      returnWith({ checkout_success: 'true', session_id: 'cs_1' });
      const alerts = TestBed.inject(AlertService);
      await vi.waitFor(() =>
        expect(alerts.showError).toHaveBeenCalledWith(
          'We couldn’t confirm this payment. Check Stripe before taking another payment.',
        ),
      );
      expectParamsClearedBefore(donationsSvc.confirmDonation);
      expect(alerts.showSuccess).not.toHaveBeenCalled();
    });

    it('still says the donation is recorded when only the refresh fails', async () => {
      donationsSvc.getHistory.mockImplementation((_id: string, context?: unknown) =>
        context ? Promise.reject(new Error('offline')) : Promise.resolve([]),
      );
      returnWith({ checkout_success: 'true', session_id: 'cs_1' });
      const alerts = TestBed.inject(AlertService);
      await vi.waitFor(() =>
        expect(alerts.showInfo).toHaveBeenCalledWith('Reload the page to see the latest donation totals and history.'),
      );
      expect(alerts.showSuccess).toHaveBeenCalledWith('Donation recorded.');
      expectNoPaymentError();
    });

    it('reports a test donation that could not be confirmed', async () => {
      donationsSvc.confirmMockDonation.mockRejectedValue(new Error('offline'));
      returnWith({ mock_donation_success: 'true', session_id: 's1', amount: '5' });
      await vi.waitFor(() =>
        expect(TestBed.inject(AlertService).showError).toHaveBeenCalledWith(
          'We couldn’t confirm the test donation. Check the donation history before trying again.',
        ),
      );
      expectParamsClearedBefore(donationsSvc.confirmMockDonation);
    });
  });
});

describe('RecordDonationDialog donation amount to cents', () => {
  let fixture: ComponentFixture<RecordDonationDialog>;
  let donationsSvc: any;

  const donor = { id: 'p1', first_name: 'Jane', last_name: 'Doe', email: 'jane@example.com' };

  beforeEach(async () => {
    donationsSvc = { recordDonation: vi.fn().mockResolvedValue({ id: 'd1' }) };
    await TestBed.configureTestingModule({
      imports: [RecordDonationDialog],
      providers: [
        { provide: DonationsService, useValue: donationsSvc },
        { provide: PersonsService, useValue: { getAllWithAddress: vi.fn().mockResolvedValue({ rows: [donor] }) } },
        { provide: AlertService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(RecordDonationDialog);
    fixture.detectChanges();
  });

  async function typeAmountAndSubmit(typed: string): Promise<void> {
    const c = fixture.componentInstance as any;
    c.selectDonor(donor);
    c.street.set('12 Maple Ave');
    c.city.set('Ottawa');
    c.province.set('ON');
    c.postal.set('K1A 0A1');
    c.country.set('CA');
    fixture.detectChanges();
    const input: HTMLInputElement = fixture.nativeElement.querySelector('#rd-amount');
    input.value = typed;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    await c.submit();
  }

  it('control: 50 dollars is recorded as 5000 cents', async () => {
    await typeAmountAndSubmit('50');

    expect(donationsSvc.recordDonation).toHaveBeenCalledTimes(1);
    expect(donationsSvc.recordDonation.mock.calls[0][0].amountCents).toBe(5000);
  });

  for (const [typed, cents] of FLOAT_TRAP_AMOUNTS) {
    it(`records $${typed} as ${cents} whole cents`, async () => {
      await typeAmountAndSubmit(typed);

      expect(donationsSvc.recordDonation).toHaveBeenCalledTimes(1);
      expect(donationsSvc.recordDonation.mock.calls[0][0].amountCents).toBe(cents);
    });
  }
});
