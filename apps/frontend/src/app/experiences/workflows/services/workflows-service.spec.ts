import { vi } from 'vitest';
import { WorkflowsService } from './workflows-service';

describe('WorkflowsService', () => {
  let service: WorkflowsService;
  let mockApi: any;

  beforeEach(() => {
    mockApi = {
      workflows: {
        create: { mutate: vi.fn() },
        count: { query: vi.fn() },
        getAllWithCounts: { query: vi.fn() },
        list: { query: vi.fn() },
        getById: { query: vi.fn() },
        getSteps: { query: vi.fn() },
        saveSteps: { mutate: vi.fn() },
        addWithSteps: { mutate: vi.fn() },
        updateWithSteps: { mutate: vi.fn() },
      },
    };

    service = Object.create(WorkflowsService.prototype) as WorkflowsService;
    (service as any).api = mockApi;
    (service as any).ac = new AbortController();
  });

  it('should reject exportCsv as unsupported for workflows', async () => {
    await expect(service.exportCsv({} as never)).rejects.toThrow('Export CSV is not supported for workflows.');
  });

  it('should resolve addMany with an empty array', async () => {
    const result = await service.addMany([{ name: 'x' } as never]);
    expect(result).toEqual([]);
  });

  it('should get all workflows and normalize id/date fields', async () => {
    mockApi.workflows.getAllWithCounts.query.mockResolvedValue({
      rows: [{ id: 7, created_at: null, updated_at: '2026-01-01T00:00:00Z' }],
      count: '1',
    });

    const result = await service.getAll({ limit: 20, startRow: 0 });

    expect(mockApi.workflows.getAllWithCounts.query).toHaveBeenCalledWith(
      { limit: 20, startRow: 0 },
      { signal: (service as any).ac.signal },
    );
    expect(result.count).toBe(1);
    expect(result.rows[0].id).toBe('7');
    expect(result.rows[0].created_at).toBeInstanceOf(Date);
    expect(result.rows[0].updated_at).toBeInstanceOf(Date);
  });

  it('should return an empty result set when the API responds with nothing', async () => {
    mockApi.workflows.getAllWithCounts.query.mockResolvedValue(undefined);
    const result = await service.getAll();
    expect(result).toEqual({ rows: [], count: 0 });
  });

  it('should always resolve getAllArchived with an empty result', async () => {
    const result = await service.getAllArchived();
    expect(result).toEqual({ rows: [], count: 0 });
  });

  it('should get a workflow by id and normalize it', async () => {
    mockApi.workflows.getById.query.mockResolvedValue({ id: 3 });

    const result = await service.getById('3');

    expect(mockApi.workflows.getById.query).toHaveBeenCalledWith('3');
    expect(result.id).toBe('3');
  });

  it('sends confirm_remove_all only when the caller confirms removing every step', async () => {
    mockApi.workflows.saveSteps.mutate.mockResolvedValue(true);

    await service.saveSteps('1', [], { confirmRemoveAll: false });
    await service.saveSteps('1', [], { confirmRemoveAll: true });

    expect(mockApi.workflows.saveSteps.mutate.mock.calls).toEqual([
      [{ workflowId: '1', steps: [] }],
      [{ workflowId: '1', steps: [], confirm_remove_all: true }],
    ]);
  });

  it('sends the settings and the steps in one request', async () => {
    const steps = [{ kind: 'wait' as const, delay_days: 1, delay_unit: 'days' as const }];
    await service.addWithSteps({ name: 'Welcome', trigger_type: 'manual' }, steps);
    await service.updateWithSteps('1', { name: 'Hello' }, steps, { confirmRemoveAll: false });
    await service.updateWithSteps('1', { name: 'Hello' }, [], { confirmRemoveAll: true });

    expect(mockApi.workflows.addWithSteps.mutate).toHaveBeenCalledExactlyOnceWith({
      workflow: { name: 'Welcome', trigger_type: 'manual' },
      steps,
    });
    expect(mockApi.workflows.updateWithSteps.mutate.mock.calls).toEqual([
      [{ workflowId: '1', workflow: { name: 'Hello' }, steps }],
      [{ workflowId: '1', workflow: { name: 'Hello' }, steps: [], confirm_remove_all: true }],
    ]);
  });

  it('should always resolve getTags with an empty array', async () => {
    const result = await service.getTags('1');
    expect(result).toEqual([]);
  });

  it('should resolve attachTag/detachTag without hitting the API', async () => {
    expect(await service.attachTag('1', 'vip')).toBeUndefined();
    expect(await service.detachTag('1', 'vip')).toBe(false);
  });
});
