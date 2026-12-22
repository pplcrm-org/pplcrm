import { ChangeDetectorRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TimeAgoPipe } from './timeago.pipe';

describe('TimeAgoPipe', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('updates the text as time passes', () => {
    const markForCheck = vi.fn();
    TestBed.configureTestingModule({
      providers: [TimeAgoPipe, { provide: ChangeDetectorRef, useValue: { markForCheck } }],
    });
    const pipe = TestBed.inject(TimeAgoPipe);
    const date = new Date(Date.now() - 5 * 60_000);
    expect(pipe.transform(date)).toBe('5 minutes ago');

    vi.advanceTimersByTime(60_000);
    expect(markForCheck).toHaveBeenCalledTimes(1);
    expect(pipe.transform(date)).toBe('6 minutes ago');
  });
});
