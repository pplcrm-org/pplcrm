import { describe, expect, it, vi } from 'vitest';

import { JoinCodesService } from './join-codes-service';

/** Bare instance without Angular's inject()s, as volunteer-access-service.spec.ts does. */
function makeService() {
  let active: string | null = null;
  const ensureLoaded = vi.fn(async () => {
    active = '10';
  });
  const query = vi.fn().mockResolvedValue([]);
  const mutate = vi.fn().mockResolvedValue({});
  const svc = Object.create(JoinCodesService.prototype) as JoinCodesService;
  const writable: Record<string, unknown> = svc as unknown as Record<string, unknown>;
  writable['campaignContext'] = { ensureLoaded, activeCampaignId: () => active };
  writable['api'] = { joinCodes: { getForCampaign: { query }, create: { mutate } } };
  return { svc, ensureLoaded, query, mutate };
}

describe('JoinCodesService campaign', () => {
  it('waits for the open campaign before listing or creating links', async () => {
    const list = makeService();
    await list.svc.getForCampaign();
    expect(list.query).toHaveBeenCalledWith({ campaign_id: '10' }, undefined);

    const create = makeService();
    await create.svc.create({ turf_id: null, label: 'Saturday launch' });
    expect(create.mutate).toHaveBeenCalledWith(
      { turf_id: null, label: 'Saturday launch', campaign_id: '10' },
      undefined,
    );
  });

  it('uses the campaign the caller names, including none, without loading', async () => {
    const { svc, ensureLoaded, query } = makeService();
    await svc.getForCampaign(undefined, '7');
    await svc.getForCampaign(undefined, null);
    expect(query.mock.calls.map(([input]) => input)).toEqual([{ campaign_id: '7' }, { campaign_id: null }]);
    expect(ensureLoaded).not.toHaveBeenCalled();
  });
});
