import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { SettingsService } from '@experiences/settings/services/settings-service';
import { PledgesGridComponent } from './pledges-grid';
import { DonationsService } from '../../../services/api/donations-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';

describe('PledgesGridComponent', () => {
  let component: PledgesGridComponent;
  let fixture: ComponentFixture<PledgesGridComponent>;
  let mockDonationsSvc: any;
  let mockAlertSvc: any;
  let mockDialogSvc: any;

  const pledges = [
    {
      id: '1',
      person_id: 'p1',
      person_first_name: 'Jane',
      person_last_name: 'Doe',
      person_email: 'jane@example.com',
      monthly_amount: 2000,
      status: 'active',
      started_at: '2026-01-01T00:00:00Z',
      next_billing_date: '2027-01-15',
      state: 'ON',
      country: 'CA',
    },
    {
      id: '2',
      person_id: 'p2',
      monthly_amount: 1000,
      status: 'cancelled',
      started_at: null,
      next_billing_date: null,
    },
  ];

  beforeEach(async () => {
    mockDonationsSvc = {
      listPledges: vi.fn().mockResolvedValue(pledges),
      cancelPledge: vi.fn().mockResolvedValue({ success: true }),
    };
    mockAlertSvc = {
      showError: vi.fn(),
      showSuccess: vi.fn(),
    };
    mockDialogSvc = {
      confirm: vi.fn().mockResolvedValue(true),
    };

    await TestBed.configureTestingModule({
      imports: [PledgesGridComponent],
      providers: [
        provideRouter([]),
        { provide: DonationsService, useValue: mockDonationsSvc },
        { provide: AlertService, useValue: mockAlertSvc },
        { provide: ConfirmDialogService, useValue: mockDialogSvc },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(PledgesGridComponent);
    component = fixture.componentInstance;
  });

  it('should load pledges on init and compute active pledge summary', async () => {
    fixture.detectChanges();
    await fixture.whenStable();

    expect(mockDonationsSvc.listPledges).toHaveBeenCalled();
    expect(component['pledges']()).toEqual(pledges);
    expect(component['activePledgeCount']()).toBe(1);
    expect(component['totalMonthlyCommitted']()).toBe('CA$20.00');
  });

  // G8-7: pledges that had not arrived were counted as no pledges.
  it('states no totals until the pledges have arrived', async () => {
    let answer: (value: typeof pledges) => void = () => undefined;
    mockDonationsSvc.listPledges.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const tiles = () =>
      [...(fixture.nativeElement as HTMLElement).querySelectorAll('.stat')].map((tile) =>
        (tile.textContent ?? '').replace(/\s+/g, ' ').trim(),
      );
    fixture.detectChanges();
    expect(tiles()).toEqual([]);

    answer(pledges);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(tiles()).toEqual(['Active pledges1', 'Monthly committedCA$20.00', 'Total pledges2']);
    });
  });

  // money2-6
  it('shows each pledge in its own currency and adds up each currency by itself', async () => {
    TestBed.inject(SettingsService).snapshotSignal.set({ 'organization.currency': 'USD' });
    mockDonationsSvc.listPledges.mockResolvedValue([
      { ...pledges[0], currency: 'CAD' },
      { ...pledges[0], id: '3', currency: 'USD', monthly_amount: 700 },
    ]);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const page = fixture.nativeElement as HTMLElement;
    const rows = Array.from(page.querySelectorAll('tbody tr')).map((row) => row.textContent);
    expect(rows[0]).toContain('CA$20.00/mo');
    expect(rows[1]).toMatch(/[^A]\$7\.00\/mo/);
    expect(component['totalMonthlyCommitted']()).toBe('CA$20.00 + $7.00');

    await component['cancelPledge'](component['pledges']()[0]);
    expect(mockDialogSvc.confirm.mock.calls[0][0].message).toContain('CA$20.00/month');
  });

  it('shows a retry panel without a duplicate toast when the first load fails', async () => {
    mockDonationsSvc.listPledges.mockRejectedValue(new Error('boom'));

    fixture.detectChanges();
    await fixture.whenStable();

    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('We couldn’t load monthly pledges.');
    expect(fixture.nativeElement.textContent).toContain('Try again');
    expect(mockAlertSvc.showError).not.toHaveBeenCalled();
  });

  it('should cancel a pledge after confirmation and reload the list', async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    mockDonationsSvc.listPledges.mockResolvedValue([pledges[1]]);

    await component['cancelPledge'](pledges[0]);

    expect(mockDialogSvc.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Cancel pledge for Jane Doe?' }),
    );
    expect(mockDonationsSvc.cancelPledge).toHaveBeenCalledWith('1');
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Pledge cancelled.');
    expect(component['cancelling']()).toBeNull();
  });

  it('should not cancel a pledge when the confirmation dialog is dismissed', async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    mockDialogSvc.confirm.mockResolvedValue(false);

    await component['cancelPledge'](pledges[0]);

    expect(mockDonationsSvc.cancelPledge).not.toHaveBeenCalled();
  });

  it('should show an error alert when cancelling a pledge fails', async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    mockDonationsSvc.cancelPledge.mockRejectedValue(new Error('Payment provider error'));

    await component['cancelPledge'](pledges[0]);

    expect(mockAlertSvc.showError).toHaveBeenCalledWith('Payment provider error');
    expect(component['cancelling']()).toBeNull();
  });

  it('offers Cancel for every pledge Stripe can still charge, unpaid ones included', async () => {
    const statuses = ['active', 'past_due', 'unpaid', 'cancelled'];
    mockDonationsSvc.listPledges.mockResolvedValue(
      statuses.map((status, i) => ({ ...pledges[0], id: `${i}`, status })),
    );
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const rows = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('tbody tr'));
    expect(rows.map((row) => row.querySelector('button') !== null)).toEqual([true, true, true, false]);
  });

  it('shows the next payment on the day the server sent, west of UTC too', async () => {
    // The test zone (vite.config.ts) must be west of UTC, or a one-day shift would not show.
    expect(new Date('2027-01-15').getDate()).toBe(14);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const cells = (fixture.nativeElement as HTMLElement).querySelectorAll('tbody tr:first-child td');
    const expected = new Date(2027, 0, 15).toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
    expect(cells[4]?.textContent?.trim()).toBe(expected);
  });

  it('should map pledge status to the correct badge class', () => {
    expect(component['statusBadgeClass']('active')).toBe('badge-success');
    expect(component['statusBadgeClass']('past_due')).toBe('badge-warning');
    expect(component['statusBadgeClass']('cancelled')).toBe('badge-ghost');
    expect(component['statusBadgeClass']('unpaid')).toBe('badge-error');
    expect(component['statusBadgeClass']('unknown')).toBe('badge-neutral');
  });

  it('should format currency and dates defensively', () => {
    // Workspace currency (Workspace → Organization); CAD is the default.
    expect(component['formatCurrency'](2000)).toBe('CA$20.00');
    expect(component['formatCurrency'](null)).toBe('CA$0.00');
    expect(component['formatDate'](null)).toBe('—');
    expect(component['formatDate']('2026-02-01T00:00:00Z')).toContain('2026');
  });

  // UX-39
  it('leaves only the row of the donor whose name is typed, and sorts by a clicked heading', async () => {
    mockDonationsSvc.listPledges.mockResolvedValue([
      pledges[0],
      { ...pledges[0], id: '3', person_first_name: 'Ann', person_last_name: 'Lee', monthly_amount: '10000' },
      { ...pledges[0], id: '4', person_first_name: 'Zoe', person_last_name: 'Fox', monthly_amount: '900' },
    ]);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const page = fixture.nativeElement as HTMLElement;
    const donors = () => [...page.querySelectorAll('tbody tr a')].map((link) => link.textContent?.trim());

    [...page.querySelectorAll('th button')]
      .find((button) => button.textContent?.trim() === 'Monthly')
      ?.dispatchEvent(new Event('click'));
    fixture.detectChanges();
    expect(donors()).toEqual(['Zoe Fox', 'Jane Doe', 'Ann Lee']);

    const box = page.querySelector<HTMLInputElement>('input[aria-label="Filter pledges"]')!;
    box.value = 'ann lee';
    box.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(donors()).toEqual(['Ann Lee']);
    expect(page.querySelector('[role="status"]')?.textContent).toContain('1 of 3 shown');
    // The totals above the table are about all pledges, not the ones shown.
    expect(component['activePledgeCount']()).toBe(3);
  });
});
