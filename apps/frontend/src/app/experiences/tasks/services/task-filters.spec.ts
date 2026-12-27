import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { beforeEach, describe, expect, it } from 'vitest';

import { CachedPageShownService } from '../../../routing/cached-page-shown.service';
import { injectTaskFilters } from './task-filters';

@Component({ template: '' })
class TaskPage {
  public readonly filters = injectTaskFilters();
}

@Component({ template: '' })
class OtherPage {}

describe('injectTaskFilters', () => {
  let harness: RouterTestingHarness;
  const url = (): string => TestBed.inject(Router).url;

  beforeEach(async () => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'tasks', component: TaskPage },
          { path: 'tasks/board', component: TaskPage },
          { path: 'other', component: OtherPage },
        ]),
      ],
    });
    harness = await RouterTestingHarness.create();
  });

  it('reads the filters in the address before the page loads anything', async () => {
    const page = await harness.navigateByUrl('/tasks?q=signs&assignee=12&priority=high', TaskPage);
    expect(page.filters.toOptions()).toEqual({
      searchStr: 'signs',
      filterModel: { assigned_to: { value: '12' }, priority: { value: 'high' } },
    });
  });

  it('ignores values in the address that are not a user or a priority', async () => {
    const page = await harness.navigateByUrl('/tasks?assignee=ann&priority=huge', TaskPage);
    expect(page.filters.active()).toBe(false);
    expect(page.filters.toOptions()).toEqual({ filterModel: {} });
  });

  it('keeps other parts of the address when a filter changes', async () => {
    const page = await harness.navigateByUrl('/tasks?setup=1', TaskPage);
    page.filters.change({ priority: 'low' });
    await harness.fixture.whenStable();
    expect(url()).toBe('/tasks?setup=1&priority=low');
    page.filters.clear();
    await harness.fixture.whenStable();
    expect(url()).toBe('/tasks?setup=1');
  });

  // A task's breadcrumb links to plain /tasks, and the Board tab to plain /tasks/board.
  it('keeps the filters on the way back and on the other task page, and shows them in the address', async () => {
    const list = await harness.navigateByUrl('/tasks', TaskPage);
    list.filters.change({ search: 'signs' });
    await harness.fixture.whenStable();
    await harness.navigateByUrl('/other', OtherPage);
    const board = await harness.navigateByUrl('/tasks/board', TaskPage);
    await harness.fixture.whenStable();
    expect(board.filters.values().search).toBe('signs');
    expect(url()).toBe('/tasks/board?q=signs');
  });

  it('lets a link with other filters win over the ones that were set', async () => {
    const list = await harness.navigateByUrl('/tasks?priority=low', TaskPage);
    await harness.navigateByUrl('/tasks?assignee=unassigned', TaskPage);
    await harness.fixture.whenStable();
    expect(list.filters.values()).toEqual({ search: '', assignee: 'unassigned', priority: '' });
  });

  it('adds the filters to the address of a page that is shown again from the cache', async () => {
    const list = await harness.navigateByUrl('/tasks?priority=low', TaskPage);
    await TestBed.inject(Router).navigateByUrl('/tasks');
    TestBed.inject(CachedPageShownService).notify();
    await harness.fixture.whenStable();
    expect(list.filters.values().priority).toBe('low');
    expect(url()).toBe('/tasks?priority=low');
  });

  // The search box waits for a pause in typing, which can end after the page was left.
  it('does not change the address of the page that came after it', async () => {
    const list = await harness.navigateByUrl('/tasks', TaskPage);
    await harness.navigateByUrl('/other', OtherPage);
    list.filters.change({ search: 'late' });
    await harness.fixture.whenStable();
    expect(url()).toBe('/other');
  });
});
