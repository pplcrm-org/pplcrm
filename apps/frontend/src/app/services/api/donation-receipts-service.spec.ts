import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DonationReceiptsService } from './donation-receipts-service';
import { DonationsChangedService } from './donations-changed.service';

/**
 * F2:OPS-16. The Donations list shows the receipt state of each gift and stays alive while a gift page
 * is open. It reads again when DonationsChangedService counts up.
 */
describe('DonationReceiptsService', () => {
  const actions = ['issueReceipt', 'issueCumulativeReceipt', 'cancelReceipt', 'reissueReceipt'] as const;
  let service: DonationReceiptsService;
  let changes: () => number;

  beforeEach(() => {
    service = TestBed.inject(DonationReceiptsService);
    changes = TestBed.inject(DonationsChangedService).version;
  });

  function run(action: (typeof actions)[number], mutate: () => Promise<unknown>): Promise<unknown> {
    Object.assign(service, { api: { donationReceipts: { [action]: { mutate } } } });
    const call = service[action].bind(service) as (payload: unknown) => Promise<unknown>;
    return call({ receiptId: '1', reason: 'Wrong name' });
  }

  it.each(actions)('%s tells the donation lists to read again', async (action) => {
    const receipt = { receipt_number: 'R-2026-00001' };
    const mutate = vi.fn().mockImplementation(() => {
      expect(changes()).toBe(0);
      return Promise.resolve(receipt);
    });
    expect(await run(action, mutate)).toBe(receipt);
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(changes()).toBe(1);
  });

  it.each(actions)('%s announces nothing when the server refused it', async (action) => {
    await expect(run(action, () => Promise.reject(new Error('refused')))).rejects.toThrow('refused');
    expect(changes()).toBe(0);
  });
});
