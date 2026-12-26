import { vi, describe, it, expect, beforeEach } from 'vitest';
import { ActivityService } from './activity.service';

describe('ActivityService', () => {
  let service: ActivityService;
  let mockApi: any;

  beforeEach(() => {
    mockApi = {
      activity: {
        getFeed: { query: vi.fn() },
        getActivities: { query: vi.fn() },
        exportCsv: { mutate: vi.fn() },
      },
    };

    service = Object.create(ActivityService.prototype) as ActivityService;
    (service as any).api = mockApi;
  });

  it('should query per-record activities scoped by entity and entity id', async () => {
    const activities = { rows: [{ id: 'a2', activity: 'update' }] };
    mockApi.activity.getActivities.query.mockResolvedValue(activities);

    const result = await service.getActivities('persons', 'p1', { startRow: 0, endRow: 10 });

    expect(mockApi.activity.getActivities.query).toHaveBeenCalledWith({
      entity: 'persons',
      entityId: 'p1',
      startRow: 0,
      endRow: 10,
    });
    expect(result).toEqual(activities);
  });

  it('should call getActivities without extra options when none are given', async () => {
    mockApi.activity.getActivities.query.mockResolvedValue({ rows: [] });

    await service.getActivities('households', 'h1');

    expect(mockApi.activity.getActivities.query).toHaveBeenCalledWith({ entity: 'households', entityId: 'h1' });
  });

  it('should propagate errors from the feed query', async () => {
    mockApi.activity.getFeed.query.mockRejectedValue(new Error('network down'));

    await expect(service.getFeed()).rejects.toThrow('network down');
  });
});
