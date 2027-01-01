import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { SEARCH_TYPING_PAUSE_MS } from '@frontend/services/api/search-service';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EmailSearchBox } from './email-search-box';

describe('EmailSearchBox', () => {
  let fixture: ComponentFixture<EmailSearchBox>;
  let searched: string[];

  const box = (): HTMLInputElement => fixture.nativeElement.querySelector('input');
  const clearButton = (): HTMLButtonElement | null => fixture.nativeElement.querySelector('button');
  const type = (text: string): void => {
    box().value = text;
    box().dispatchEvent(new Event('input'));
    fixture.detectChanges();
  };

  beforeEach(() => {
    vi.useFakeTimers();
    searched = [];
    fixture = TestBed.createComponent(EmailSearchBox);
    fixture.componentRef.setInput('label', 'Search sender or subject');
    fixture.componentRef.setInput('applied', '');
    fixture.componentInstance.searched.subscribe((text) => searched.push(text));
    fixture.detectChanges();
  });
  afterEach(() => vi.useRealTimers());

  it('searches once, after a pause in the typing', () => {
    type('bud');
    vi.advanceTimersByTime(SEARCH_TYPING_PAUSE_MS - 1);
    type('budget ');
    vi.advanceTimersByTime(SEARCH_TYPING_PAUSE_MS - 1);
    expect(searched).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(searched).toEqual(['budget']);
  });

  it('searches at once on Enter, and not a second time after the pause', () => {
    type('budget');
    box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    vi.advanceTimersByTime(SEARCH_TYPING_PAUSE_MS);
    expect(searched).toEqual(['budget']);
  });

  it('keeps the space being typed when the search is applied, and empties when the search ends', () => {
    type('jane ');
    fixture.componentRef.setInput('applied', 'jane');
    fixture.detectChanges();
    expect(box().value).toBe('jane ');
    fixture.componentRef.setInput('applied', '');
    fixture.detectChanges();
    expect(box().value).toBe('');
  });

  it('offers to clear only when there is text, and clears at once', () => {
    expect(clearButton()).toBeNull();
    type('budget');
    clearButton()?.click();
    fixture.detectChanges();
    expect(searched).toEqual(['']);
    expect(box().value).toBe('');
  });

  it('clears on Escape', () => {
    type('budget');
    box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(searched).toEqual(['']);
  });

  it('does not search after it is removed', () => {
    type('budget');
    fixture.destroy();
    vi.advanceTimersByTime(SEARCH_TYPING_PAUSE_MS);
    expect(searched).toEqual([]);
  });
});
