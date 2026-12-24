import { Location } from '@angular/common';
import { TestBed } from '@angular/core/testing';
import { SearchService } from './search-service';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const SEARCH_DEBOUNCE_MS = 300;

describe('SearchService', () => {
  let service: SearchService;

  beforeEach(() => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({});
    service = TestBed.inject(SearchService);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('should be created', () => {
    expect(service).toBeTruthy();
    expect(service.getFilterText()).toBe('');
  });

  it('should set search term immediately with doSearchImmediate', () => {
    service.doSearchImmediate('Test');
    expect(service.getFilterText()).toBe('test');
    expect(service.searchSignal()).toBe('test');
  });

  it('should clear the search term', () => {
    service.doSearchImmediate('Test');
    expect(service.getFilterText()).toBe('test');

    service.clearSearch();
    expect(service.getFilterText()).toBe('');
  });

  it('should normalize input with doSearchImmediate', () => {
    service.doSearchImmediate('  HELLO   world  ');
    expect(service.getFilterText()).toBe('hello world');
  });

  it('should update search term after debounce when using doSearch', async () => {
    service.doSearch('debounced term');

    // Initially should not be set due to debounce
    expect(service.getFilterText()).toBe('');

    await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS);
    TestBed.tick();

    expect(service.getFilterText()).toBe('debounced term');
  });

  // The two tests above cannot observe the delay itself: Angular's `debounced()` resolves the
  // FIRST value immediately when the source changes before its effects have run once, which is
  // the state a freshly injected service is in. A running app is past that point by the time
  // anyone types, so these two tests flush the effects first and then measure the real delay.
  it('holds a search typed in a running app until the debounce period has passed', async () => {
    TestBed.tick();

    service.doSearch('late term');
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS - 1);
    TestBed.tick();
    expect(service.getFilterText()).toBe('');

    await vi.advanceTimersByTimeAsync(1);
    TestBed.tick();
    expect(service.getFilterText()).toBe('late term');
  });

  it('collapses rapid typing into one update carrying the last value', async () => {
    TestBed.tick();
    const seen: string[] = [];
    const originalSet = service.searchSignal.set.bind(service.searchSignal);
    service.searchSignal.set = (val) => {
      seen.push(val);
      originalSet(val);
    };

    for (const typed of ['a', 'am', 'ami', 'amir']) {
      service.doSearch(typed);
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(100);
    }
    await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS);
    TestBed.tick();

    expect(service.getFilterText()).toBe('amir');
    expect(seen.filter((value) => value !== '')).toEqual(['amir']);
  });

  it('should only update if the normalized value is different', async () => {
    let signalCallCount = 0;

    // Watch signal for changes (angular signals don't have a direct subscribe,
    // but we can track by overwriting the signal set function temporarily)
    const originalSet = service.searchSignal.set.bind(service.searchSignal);
    service.searchSignal.set = (val) => {
      signalCallCount++;
      originalSet(val);
    };

    // First search
    service.doSearch('test term');
    await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS);
    TestBed.tick();
    expect(signalCallCount).toBe(1);

    // Second search with same normalized value (different whitespace/case)
    service.doSearch('  TEST   Term  ');
    await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS);
    TestBed.tick();

    // Set should not have been called again because value is identical
    expect(signalCallCount).toBe(1);
    expect(service.getFilterText()).toBe('test term');
  });

  // F4:SHR-9: the search box shows this text.
  it('keeps the text as it was typed until the search is cleared', () => {
    service.doSearch('Ann  Sm');
    expect(service.typedText()).toBe('Ann  Sm');
    service.doSearchImmediate('Ann Smith ');
    expect(service.typedText()).toBe('Ann Smith ');
    service.clearSearch();
    expect(service.typedText()).toBe('');

    service.doSearch('  ');
    service.clearSearch();
    expect(service.typedText()).toBe('');
  });

  // UX-08. The text typed on People went on filtering Donations, which then looked empty.
  describe('moving between lists', () => {
    const openList = (path: string): void => {
      vi.spyOn(TestBed.inject(Location), 'path').mockReturnValue(path);
      service.showList();
    };
    beforeEach(() => {
      openList('/people');
      service.doSearchImmediate('Ann');
    });

    it('clears the search on another list', () => {
      openList('/households');
      expect([service.typedText(), service.searchSignal()]).toEqual(['', '']);
      openList('/people');
      expect(service.typedText()).toBe('');
    });

    it('keeps it when the same list is shown again, also with a filter in the address', () => {
      openList('/people?tag=donor');
      expect(service.searchSignal()).toBe('ann');
    });

    it('does not apply it to the members of an opened list, and restores it on the way back', () => {
      openList('/lists');
      service.doSearchImmediate('Donors');
      openList('/lists/5');
      expect(service.searchSignal()).toBe('');
      openList('/lists');
      expect([service.typedText(), service.searchSignal()]).toEqual(['Donors', 'donors']);
    });
  });
});
