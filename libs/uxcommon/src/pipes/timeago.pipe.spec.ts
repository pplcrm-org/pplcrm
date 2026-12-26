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

  it('writes a date past the threshold with the given format, and follows a change of that format', () => {
    TestBed.configureTestingModule({
      providers: [TimeAgoPipe, { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } }],
    });
    const pipe = TestBed.inject(TimeAgoPipe);
    let text = '05/01/2027';
    const options = { thresholdDays: 7, formatDate: () => text };
    const old = new Date(Date.now() - 8 * 86_400_000);
    expect(pipe.transform(old, options)).toBe('05/01/2027');
    text = '01/05/2027';
    expect(pipe.transform(old, options)).toBe('01/05/2027');
    expect(pipe.transform(new Date(Date.now() - 2 * 86_400_000), options)).toBe('2 days ago');
  });

  // F4:SHR-11
  it.each([
    [359, '11 months ago'],
    [360, '12 months ago'],
    [364, '12 months ago'],
    [365, 'a year ago'],
    [729, 'a year ago'],
    [730, '2 years ago'],
  ])('says how old a date of %i days is', (days, text) => {
    TestBed.configureTestingModule({
      providers: [TimeAgoPipe, { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } }],
    });
    expect(TestBed.inject(TimeAgoPipe).transform(new Date(Date.now() - days * 86_400_000))).toBe(text);
  });
});
