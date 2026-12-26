import { vi } from 'vitest';
import { ListsService } from './lists-service';

describe('ListsService', () => {
  let service: ListsService;
  let mockApi: any;

  beforeEach(() => {
    mockApi = {
      lists: {
        add: { mutate: vi.fn() },
        count: { query: vi.fn() },
        getAllWithCounts: { query: vi.fn() },
        getById: { query: vi.fn() },
        getMembersHouseholds: { query: vi.fn() },
        getMembersPersons: { query: vi.fn() },
        update: { mutate: vi.fn() },
        refresh: { mutate: vi.fn() },
        getListStats: { query: vi.fn() },
        getMemberCount: { query: vi.fn() },
        exportCsv: { mutate: vi.fn() },
      },
    };

    // Create a bare instance without invoking Angular inject()s
    service = Object.create(ListsService.prototype) as ListsService;
    (service as any).api = mockApi;
    (service as any).ac = new AbortController();
    // No active context in unit tests (§15): reads go unscoped, writes unstamped.
    (service as any).campaignContext = { ensureLoaded: () => Promise.resolve(), activeCampaignId: () => null };
    (service as any).endpointName = 'lists';
  });

  describe('add', () => {
    it('opts out of the global error handler and forwards the payload', async () => {
      const created = { id: '1', name: 'Big Donors' };
      mockApi.lists.add.mutate.mockResolvedValue(created);

      const result = await service.add({ name: 'Big Donors' } as any);

      expect(mockApi.lists.add.mutate).toHaveBeenCalledWith(
        { name: 'Big Donors' },
        { context: { skipErrorHandler: true } },
      );
      expect(result).toEqual(created);
    });
  });

  describe('tag support', () => {
    it('attachTag is a no-op that resolves', async () => {
      await expect(service.attachTag('1', 'donor')).resolves.toBeUndefined();
    });

    it('detachTag is a no-op that resolves to false', async () => {
      await expect(service.detachTag('1', 'donor')).resolves.toBe(false);
    });

    it('getTags always resolves to an empty array', async () => {
      await expect(service.getTags('1')).resolves.toEqual([]);
    });
  });

  describe('getAll / getAllArchived', () => {
    it('getAll delegates to getAllWithCounts', async () => {
      const payload = { rows: [{ id: '1' }], count: 1 };
      mockApi.lists.getAllWithCounts.query.mockResolvedValue(payload);

      const result = await service.getAll();

      expect(result).toEqual(payload);
    });

    it('getAllArchived always resolves with an empty result (archives unsupported)', async () => {
      const result = await service.getAllArchived();

      expect(result).toEqual({ rows: [], count: 0 });
      expect(mockApi.lists.getAllWithCounts.query).not.toHaveBeenCalled();
    });
  });

  describe('membership lookups', () => undefined);

  describe('update / refreshList', () => {
    it('update forwards id and data to the api', async () => {
      mockApi.lists.update.mutate.mockResolvedValue({ id: '1', name: 'Renamed' });

      const result = await service.update('1', { name: 'Renamed' } as any);

      expect(mockApi.lists.update.mutate).toHaveBeenCalledWith({ id: '1', data: { name: 'Renamed' } });
      expect(result).toEqual({ id: '1', name: 'Renamed' });
    });
  });

  describe('stats', () => {
    it('getMemberCount queries by id', async () => {
      mockApi.lists.getMemberCount.query.mockResolvedValue(42);

      const result = await service.getMemberCount('1');

      expect(result).toBe(42);
    });
  });

  describe('exportCsv', () => undefined);

  describe('campaign scoping (§15)', () => {
    beforeEach(() => {
      (service as any).campaignContext = { ensureLoaded: () => Promise.resolve(), activeCampaignId: () => 'camp-1' };
    });

    it('scopes getAllWithCounts reads to the active campaign', async () => {
      mockApi.lists.getAllWithCounts.query.mockResolvedValue({ rows: [], count: 0 });

      await service.getAllWithCounts({ startRow: 0, endRow: 25 } as any);

      expect(mockApi.lists.getAllWithCounts.query).toHaveBeenCalledWith(
        { startRow: 0, endRow: 25, campaignId: 'camp-1' },
        { signal: (service as any).ac.signal },
      );
    });

    it('reads every campaign the user may see when the page asks for that', async () => {
      mockApi.lists.getAllWithCounts.query.mockResolvedValue({ rows: [], count: 0 });

      await service.getAll({ limit: 1000 } as any, { allCampaigns: true });

      expect(mockApi.lists.getAllWithCounts.query).toHaveBeenCalledWith(
        { limit: 1000 },
        { signal: (service as any).ac.signal },
      );
    });

    it('exports only the lists of the active campaign', async () => {
      mockApi.exports = { queue: { mutate: vi.fn().mockResolvedValue({ id: '1' }) } };

      await service.queueExport({ entity: 'lists', options: { searchStr: 'donors' } });

      expect(mockApi.exports.queue.mutate).toHaveBeenCalledWith({
        entity: 'lists',
        options: { searchStr: 'donors', campaignId: 'camp-1' },
      });
    });

    it('stamps new lists with the active campaign id', async () => {
      mockApi.lists.add.mutate.mockResolvedValue({ id: '1' });

      await service.add({ name: 'Members' } as any);

      expect(mockApi.lists.add.mutate).toHaveBeenCalledWith(
        { name: 'Members', campaign_id: 'camp-1' },
        { context: { skipErrorHandler: true } },
      );
    });
  });
});
