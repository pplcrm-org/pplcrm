import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DonationsService } from '../../../services/api/donations-service';
import { WorkspaceCurrencyService } from '../../../shared/services/currency.service';
import { GroupGiving } from './group-giving';

describe('GroupGiving', () => {
  const getGroupGiving = vi.fn();
  const NONE = { totals: [], giftCount: 0, donorCount: 0, monthlyDonorCount: 0, lastGiftAt: null };

  beforeEach(() => {
    getGroupGiving.mockReset();
    TestBed.configureTestingModule({
      providers: [
        { provide: DonationsService, useValue: { getGroupGiving } },
        { provide: WorkspaceCurrencyService, useValue: { formatTotals: () => '$35.00' } },
      ],
    });
  });

  async function show(id: string): Promise<HTMLElement> {
    const fixture = TestBed.createComponent(GroupGiving);
    fixture.componentRef.setInput('householdId', id);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('shows what the people of a household gave together', async () => {
    getGroupGiving.mockResolvedValue({
      ...NONE,
      giftCount: 3,
      donorCount: 2,
      monthlyDonorCount: 1,
      lastGiftAt: new Date('2026-05-01T12:00:00Z'),
    });
    const text = (await show('5')).textContent ?? '';
    expect(getGroupGiving).toHaveBeenCalledWith({ household_id: '5' });
    for (const part of ['$35.00', '3 gifts from 2 people', '1 monthly donor']) expect(text).toContain(part);
  });

  it('shows nothing when nobody there gave', async () => {
    getGroupGiving.mockResolvedValue(NONE);
    expect((await show('5')).textContent?.trim()).toBe('');
  });

  it('says so when the gifts could not be loaded', async () => {
    getGroupGiving.mockRejectedValue(new Error('offline'));
    expect((await show('5')).textContent).toContain('We couldn’t load the gifts.');
  });
});
