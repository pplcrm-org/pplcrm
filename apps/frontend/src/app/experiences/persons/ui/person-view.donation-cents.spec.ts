import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { ActivatedRoute, Router, provideRouter } from '@angular/router';
import { describe, it, expect, vi, beforeEach } from 'vitest';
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
          useValue: { snapshot: { paramMap: { get: vi.fn().mockReturnValue('p1') }, queryParams: {} } },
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
