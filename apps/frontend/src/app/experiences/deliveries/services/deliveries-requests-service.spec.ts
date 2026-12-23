import { vi } from 'vitest';
import { MAX_BULK_IDS } from '@common';
import { DeliveriesRequestsService } from './deliveries-requests-service';

describe('DeliveriesRequestsService.setStatus', () => {
  // The server refuses more than MAX_BULK_IDS ids in one call, so a larger selection must be split.
  it('sends a selection over the limit in several calls and adds up the updated counts', async () => {
    const mutate = vi.fn(({ ids }: { ids: string[] }) => Promise.resolve({ updated: ids.length }));
    // A bare instance: the constructor's Angular inject() calls are not needed here.
    const service: DeliveriesRequestsService = Object.create(DeliveriesRequestsService.prototype);
    Object.assign(service, { api: { deliveries: { setRequestStatus: { mutate } } } });
    const ids = Array.from({ length: MAX_BULK_IDS + 1 }, (_, i) => String(i + 1));

    await expect(service.setStatus(ids, 'approved')).resolves.toEqual({ updated: MAX_BULK_IDS + 1 });

    expect(mutate.mock.calls.map(([input]) => input.ids.length)).toEqual([MAX_BULK_IDS, 1]);
    expect(mutate.mock.calls.flatMap(([input]) => input.ids)).toEqual(ids);
  });
});
