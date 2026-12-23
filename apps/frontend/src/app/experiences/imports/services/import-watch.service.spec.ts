import { TestBed } from '@angular/core/testing';
import { CompaniesService } from '@experiences/companies/services/companies-service';
import { HouseholdsService } from '@experiences/households/services/households-service';
import { ListsRefreshService } from '@experiences/lists/services/lists-refresh.service';
import { PersonsService } from '@experiences/persons/services/persons-service';
import { TagsService } from '@experiences/tags/services/tags-service';
import { TasksService } from '@experiences/tasks/services/tasks-service';
import { TagOptionsService } from '@frontend/shared/components/datagrid/services/tag-options.service';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ImportWatchService } from './import-watch.service';
import { ImportsService } from './imports-service';

/** P2:FE-7: list pages stay in memory, so the end of an import has to reach them. */
describe('ImportWatchService', () => {
  const list = vi.fn();
  const invalidate = vi.fn();
  const item = (id: string, status: string, source = 'persons') => ({ id, status, source });
  let watch: ImportWatchService;

  const reloads = () => ({
    persons: TestBed.inject(PersonsService).refreshCount(),
    households: TestBed.inject(HouseholdsService).refreshCount(),
    companies: TestBed.inject(CompaniesService).refreshCount(),
    tasks: TestBed.inject(TasksService).refreshCount(),
    lists: TestBed.inject(ListsRefreshService).refreshCount(),
    tags: TestBed.inject(TagsService).refreshCount(),
  });
  const none = { persons: 0, households: 0, companies: 0, tasks: 0, lists: 0, tags: 0 };

  beforeEach(() => {
    vi.useFakeTimers();
    list.mockReset().mockResolvedValue([]);
    invalidate.mockReset().mockResolvedValue(undefined);
    TestBed.configureTestingModule({
      providers: [
        { provide: ImportsService, useValue: { list } },
        { provide: TagOptionsService, useValue: { invalidate } },
      ],
    });
    watch = TestBed.inject(ImportWatchService);
  });

  afterEach(() => vi.useRealTimers());

  it('reloads the lists when an import seen running has ended', () => {
    watch.observe([item('1', 'processing')]);
    expect(reloads()).toEqual(none);
    watch.observe([item('1', 'completed')]);
    expect(reloads()).toEqual({ ...none, persons: 1, households: 1, companies: 1, lists: 1, tags: 1 });
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it('reloads the lists when a new import has already ended at the first look', () => {
    watch.started('1');
    watch.observe([item('1', 'completed', 'tasks')]);
    expect(reloads()).toMatchObject({ tasks: 1, persons: 0, households: 0, companies: 0 });
  });

  it('reloads also after a failure, because the first rows may be stored', () => {
    watch.started('1');
    watch.observe([item('1', 'failed', 'companies')]);
    expect(reloads()).toMatchObject({ companies: 1, persons: 1, tasks: 0 });
  });

  it('goes on asking after the page that showed the import is closed, also when a request fails', async () => {
    watch.started('1');
    list.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([item('1', 'processing')]);
    list.mockResolvedValue([item('1', 'completed')]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reloads().persons).toBe(1);
    // Nothing runs any more, so nothing is asked.
    const asked = list.mock.calls.length;
    await vi.advanceTimersByTimeAsync(600_000);
    expect(list).toHaveBeenCalledTimes(asked);
  });

  it('control: does not reload for imports that ended before, and asks nothing', async () => {
    watch.observe([item('1', 'completed'), item('2', 'failed')]);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(reloads()).toEqual(none);
    expect(list).not.toHaveBeenCalled();
  });

  it('forgets an import that was deleted meanwhile', async () => {
    watch.started('1');
    watch.observe([]);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(list).not.toHaveBeenCalled();
  });

  it('reloads the lists of the records that were deleted with an import', () => {
    watch.recordsDeleted({ deleteTasks: false, deletePeople: false });
    expect(reloads()).toEqual(none);
    watch.recordsDeleted({ deleteTasks: true, deletePeople: false });
    expect(reloads()).toMatchObject({ tasks: 1, persons: 0 });
    watch.recordsDeleted({ deletePeople: true });
    expect(reloads()).toMatchObject({ tasks: 1, persons: 1, households: 1, companies: 1 });
  });
});
