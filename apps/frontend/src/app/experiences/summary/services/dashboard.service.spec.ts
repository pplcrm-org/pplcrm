import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DashboardService } from './dashboard.service';

/** A bare instance with a stand-in API, so no Angular injection runs. */
describe('DashboardService', () => {
  let service: DashboardService;
  const getStats = vi.fn();
  const getBreachedEmails = vi.fn();
  const ensureLoaded = vi.fn();

  beforeEach(() => {
    vi.resetAllMocks();
    getStats.mockResolvedValue({});
    getBreachedEmails.mockResolvedValue({ items: [] });
    service = Object.create(DashboardService.prototype);
    Object.assign(service, {
      api: { dashboard: { getStats: { query: getStats }, getBreachedEmails: { query: getBreachedEmails } } },
      campaignContext: { ensureLoaded, activeCampaignId: () => '7' },
    });
  });

  it('asks for the counts of the selected campaign', async () => {
    await service.getStats();
    expect(getStats).toHaveBeenCalledWith({ campaignId: '7' });
  });

  it('asks for the overdue emails of the selected campaign, and leaves a failure to the page', async () => {
    await service.getBreachedEmails(2, 10);

    expect(ensureLoaded).toHaveBeenCalledWith({ silent: true });
    expect(getBreachedEmails).toHaveBeenCalledWith(
      { page: 2, limit: 10, campaignId: '7' },
      { context: { skipErrorHandler: true } },
    );
  });
});
