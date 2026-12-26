import { vi, describe, it, expect, beforeEach } from 'vitest';
import { ActivityService } from './activity.service';

describe('ActivityService', () => {
  let service: ActivityService;
  let mockApi: any;

  beforeEach(() => {
    mockApi = {
      activity: {
        getFeed: { query: vi.fn() },
        exportCsv: { mutate: vi.fn() },
      },
    };

    service = Object.create(ActivityService.prototype) as ActivityService;
    (service as any).api = mockApi;
  });

  it('should propagate errors from the feed query', async () => {
    mockApi.activity.getFeed.query.mockRejectedValue(new Error('network down'));

    await expect(service.getFeed()).rejects.toThrow('network down');
  });
});
