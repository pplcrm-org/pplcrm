import { signal } from '@angular/core';
import { describe, expect, it, vi } from 'vitest';
import { DonationsPeriodsCardComponent } from './parts/donations-periods-card';

describe('DonationsSettings: a new donation period', () => {
  it.each([
    [1233.1, 123310],
    [19.99, 1999],
    [1000, 100000],
  ])('sends a limit of %s dollars as %s whole cents', async (dollars, cents) => {
    const createDonationPeriod = vi.fn().mockResolvedValue({ id: '1' });
    // A bare instance: only the members addPeriod() reads, without the page's other services.
    const page = Object.create(DonationsPeriodsCardComponent.prototype) as any;
    Object.assign(page, {
      donationsSvc: { createDonationPeriod },
      alerts: { showSuccess: vi.fn(), showError: vi.fn() },
      newPeriodName: signal('2026'),
      newPeriodStartDate: signal('2026-01-01'),
      newPeriodEndDate: signal(''),
      newPeriodLimit: signal(dollars),
      newPeriodCampaignId: signal('5'),
      isSavingPeriod: signal(false),
      showAddPeriod: signal(true),
      state: { loadPeriods: vi.fn().mockResolvedValue(undefined) },
    });

    await page.addPeriod();

    expect(createDonationPeriod).toHaveBeenCalledTimes(1);
    expect(createDonationPeriod.mock.calls[0]?.[0].limit_amount).toBe(cents);
    expect(createDonationPeriod.mock.calls[0]?.[0].campaign_id).toBe('5');
  });
});
