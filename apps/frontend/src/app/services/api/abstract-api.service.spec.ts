import { signal } from '@angular/core';
import { vi } from 'vitest';
import { MAX_BULK_IDS } from '@common';
import { AbstractAPIService } from './abstract-api.service';

class TestApiService extends AbstractAPIService<'persons', unknown> {
  protected override readonly endpointName = 'persons';

  public add() {
    return Promise.resolve({});
  }
  public addMany() {
    return Promise.resolve([]);
  }
  public attachTag() {
    return Promise.resolve();
  }
  public count() {
    return Promise.resolve(0);
  }
  public detachTag() {
    return Promise.resolve();
  }
  public getAll() {
    return Promise.resolve({ rows: [], count: 0 });
  }
  public getAllArchived() {
    return Promise.resolve({ rows: [], count: 0 });
  }
  public getById() {
    return Promise.resolve({});
  }
  public getTags() {
    return Promise.resolve([]);
  }
  public update() {
    return Promise.resolve([]);
  }
  public exportCsv() {
    return Promise.resolve({} as never);
  }
}

describe('AbstractAPIService', () => {
  let service: TestApiService;
  let mockApi: any;

  beforeEach(() => {
    mockApi = {
      persons: {
        delete: { mutate: vi.fn() },
      },
      exports: {
        queue: { mutate: vi.fn() },
      },
    };

    service = Object.create(TestApiService.prototype) as TestApiService;
    (service as any).api = mockApi;
    (service as any).endpointName = 'persons';
    (service as any).refreshCount = signal(0);
  });

  describe('refresh tracking', () => {
    it('starts at zero and increments on triggerRefresh', () => {
      expect(service.refreshCount()).toBe(0);

      service.triggerRefresh();
      service.triggerRefresh();

      expect(service.refreshCount()).toBe(2);
    });
  });

  describe('delete', () => {
    it('resolves true when the mutation returns a non-null value', async () => {
      mockApi.persons.delete.mutate.mockResolvedValue({ id: '1' });

      const result = await service.delete('1');

      expect(mockApi.persons.delete.mutate).toHaveBeenCalledWith('1');
      expect(result).toBe(true);
    });

    it('resolves false when the mutation returns null', async () => {
      mockApi.persons.delete.mutate.mockResolvedValue(null);

      const result = await service.delete('1');

      expect(result).toBe(false);
    });

    it('throws when the endpoint is not registered on the api client', async () => {
      (service as any).endpointName = 'doesNotExist';

      await expect(service.delete('1')).rejects.toThrow('Endpoint for "doesNotExist" not found on tRPC client.');
    });
  });

  describe('deleteMany', () => {
    it('uses a bulk deleteMany mutation when the endpoint exposes one', async () => {
      mockApi.persons.deleteMany = { mutate: vi.fn().mockResolvedValue(true) };

      const result = await service.deleteMany(['1', '2']);

      expect(mockApi.persons.deleteMany.mutate).toHaveBeenCalledWith(['1', '2']);
      expect(result).toBe(true);
    });

    it('splits more than MAX_BULK_IDS ids into several calls, and is false when any answer is null', async () => {
      const ids = Array.from({ length: MAX_BULK_IDS + 1 }, (_, i) => String(i));
      mockApi.persons.deleteMany = { mutate: vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(true) };

      const result = await service.deleteMany(ids);

      const sent = mockApi.persons.deleteMany.mutate.mock.calls.map((c: unknown[]) => c[0]);
      expect(sent).toEqual([ids.slice(0, MAX_BULK_IDS), ids.slice(MAX_BULK_IDS)]);
      expect(result).toBe(false);
    });

    it('falls back to calling delete() once per id when no bulk endpoint exists', async () => {
      mockApi.persons.delete.mutate.mockResolvedValue({ id: '1' });

      const result = await service.deleteMany(['1', '2']);

      expect(mockApi.persons.delete.mutate).toHaveBeenCalledTimes(2);
      expect(result).toBe(true);
    });

    it('resolves false if any of the individual deletes fail', async () => {
      mockApi.persons.delete.mutate.mockResolvedValueOnce({ id: '1' }).mockResolvedValueOnce(null);

      const result = await service.deleteMany(['1', '2']);

      expect(result).toBe(false);
    });

    // The caller reads the list again after a refusal. A deletion that is still on its way would then
    // remove a row that the list has just shown.
    it('reports a refused delete only when the other deletes it sent have ended', async () => {
      let finishSecond: (row: object) => void = () => undefined;
      const refusal = new Error('This list is used by a newsletter.');
      mockApi.persons.delete.mutate
        .mockRejectedValueOnce(refusal)
        .mockReturnValueOnce(new Promise((resolve) => (finishSecond = resolve)));
      let outcome: unknown = 'pending';
      const running = service.deleteMany(['1', '2']).catch((err: unknown) => (outcome = err));

      await new Promise((resolve) => setTimeout(resolve));
      expect(outcome).toBe('pending');

      finishSecond({ id: '2' });
      await running;
      expect(outcome).toBe(refusal);
    });
  });

  // UX-01. The grid reported "Added tag" for records whose service saves no tags.
  describe('attachTagToMany', () => {
    it('refuses records that cannot carry tags, and saves nothing', async () => {
      const attach = vi.spyOn(service, 'attachTag');
      await expect(service.attachTagToMany(['1'], 'vip')).rejects.toThrow('cannot be tagged');
      expect(attach).not.toHaveBeenCalled();
    });

    it('tags each record when they can', async () => {
      Object.assign(service, { supportsTags: true });
      const attach = vi.spyOn(service, 'attachTag');
      await service.attachTagToMany(['1', '2'], 'vip');
      expect(attach.mock.calls).toEqual([
        ['1', 'vip', 'tag'],
        ['2', 'vip', 'tag'],
      ]);
    });
  });
});
