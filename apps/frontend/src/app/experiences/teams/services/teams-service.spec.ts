import { signal } from '@angular/core';
import { vi } from 'vitest';
import { TeamsService } from './teams-service';

describe('TeamsService', () => {
  let service: TeamsService;
  let mockApi: any;

  beforeEach(() => {
    mockApi = {
      teams: {
        add: { mutate: vi.fn() },
        getAll: { query: vi.fn() },
        getById: { query: vi.fn() },
        delete: { mutate: vi.fn() },
      },
    };

    // Create a bare instance without invoking Angular inject()s, matching the
    // house pattern used for other TRPCService-backed services.
    service = Object.create(TeamsService.prototype) as TeamsService;
    (service as any).api = mockApi;
    (service as any).ac = new AbortController();
    (service as any).refreshCount = signal(0);
    (service as any).endpointName = 'teams';
  });

  describe('Placeholder endpoints', () => {
    it('should count using the returned rowset when it has a count', async () => {
      mockApi.teams.getAll.query.mockResolvedValue({ rows: [], count: 7 });

      await expect(service.count()).resolves.toBe(7);
      expect(mockApi.teams.getAll.query).toHaveBeenCalledWith({ startRow: 0, endRow: 1 });
    });

    it('should count as 0 when the rowset has no count', async () => {
      mockApi.teams.getAll.query.mockResolvedValue({ rows: [], count: undefined });

      await expect(service.count()).resolves.toBe(0);
    });
  });

  describe('Shared refresh signal', () => {
    it('should increment refreshCount when triggerRefresh is called', () => {
      expect(service.refreshCount()).toBe(0);

      service.triggerRefresh();

      expect(service.refreshCount()).toBe(1);
    });
  });
});
