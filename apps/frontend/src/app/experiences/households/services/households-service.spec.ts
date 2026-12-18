import { describe, expect, it, vi } from 'vitest';
import { HouseholdsService } from './households-service';

describe('HouseholdsService', () => {
  it('queues an export in the active campaign, like the grid reads', async () => {
    const mutate = vi.fn().mockResolvedValue({ id: '1' });
    // A bare instance, without Angular's inject().
    const service = Object.create(HouseholdsService.prototype) as HouseholdsService;
    (service as any).api = { exports: { queue: { mutate } } };
    (service as any).campaignContext = { activeCampaignId: () => 'camp-1' };

    await service.queueExport({ entity: 'households', options: { searchStr: 'elm' } });

    expect(mutate).toHaveBeenCalledWith({
      entity: 'households',
      options: { searchStr: 'elm', campaignId: 'camp-1' },
    });
  });
});
