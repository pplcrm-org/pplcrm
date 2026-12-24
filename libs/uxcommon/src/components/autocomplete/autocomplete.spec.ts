import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AutoComplete } from './autocomplete';

const FILTER_DEBOUNCE_MS = 250;
const BLUR_HIDE_DELAY_MS = 200;

describe('AutoComplete Component', () => {
  let component: AutoComplete;
  let fixture: ComponentFixture<AutoComplete>;
  let mockFilterSvc: any;

  beforeEach(async () => {
    mockFilterSvc = {
      filter: vi.fn().mockResolvedValue(['apple', 'banana', 'apricot']),
    };

    await TestBed.configureTestingModule({
      imports: [AutoComplete],
    }).compileComponents();

    fixture = TestBed.createComponent(AutoComplete);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('filterSvc', mockFilterSvc);
    fixture.detectChanges();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('should create the component', () => {
    expect(component).toBeTruthy();
  });

  it('should display placeholder', () => {
    fixture.componentRef.setInput('placeholder', 'Search fruit...');
    fixture.detectChanges();
    const input = fixture.debugElement.query(By.css('input'));
    expect(input.nativeElement.getAttribute('placeholder')).toBe('Search fruit...');
  });

  it('should fetch and show matches on input', async () => {
    vi.useFakeTimers();
    const input = fixture.debugElement.query(By.css('input'));
    input.triggerEventHandler('focus', null);
    input.nativeElement.value = 'ap';
    input.triggerEventHandler('input', { target: input.nativeElement });

    // debounce is 250ms (FILTER_DEBOUNCE_MS)
    await vi.advanceTimersByTimeAsync(FILTER_DEBOUNCE_MS);

    fixture.detectChanges();

    expect(mockFilterSvc.filter).toHaveBeenCalledWith('ap');

    // Check if list is rendered
    const listItems = fixture.debugElement.queryAll(By.css('li'));
    expect(listItems.length).toBe(3);
    expect(listItems[0].nativeElement.textContent.trim()).toBe('Apple');
  });

  it('should emit value on Enter key and clear input', () => {
    const emitSpy = vi.spyOn(component.valueChange, 'emit');
    const input = fixture.debugElement.query(By.css('input'));
    input.nativeElement.value = 'orange';

    input.triggerEventHandler('keyup', { target: input.nativeElement, key: 'Enter' });
    fixture.detectChanges();

    expect(emitSpy).toHaveBeenCalledWith('orange');
    expect(input.nativeElement.value).toBe('');
    expect(component['matches']()).toEqual([]);
  });

  it('should emit value on comma key and clear input', () => {
    const emitSpy = vi.spyOn(component.valueChange, 'emit');
    const input = fixture.debugElement.query(By.css('input'));
    input.nativeElement.value = 'grape';

    input.triggerEventHandler('keyup', { target: input.nativeElement, key: ',' });
    fixture.detectChanges();

    expect(emitSpy).toHaveBeenCalledWith('grape');
    expect(input.nativeElement.value).toBe('');
  });

  it('should select match from list and emit', async () => {
    const emitSpy = vi.spyOn(component.valueChange, 'emit');
    vi.useFakeTimers();
    const input = fixture.debugElement.query(By.css('input'));
    input.triggerEventHandler('focus', null);
    input.nativeElement.value = 'ap';
    input.triggerEventHandler('input', { target: input.nativeElement });

    await vi.advanceTimersByTimeAsync(FILTER_DEBOUNCE_MS);

    fixture.detectChanges();

    const matches = fixture.debugElement.queryAll(By.css('li button'));
    matches[1].nativeElement.click(); // banana
    fixture.detectChanges();

    expect(emitSpy).toHaveBeenCalledWith('banana');
    expect(input.nativeElement.value).toBe('');
    expect(component['matches']()).toEqual([]);
  });

  it('should hide autocomplete list on blur after delay', async () => {
    // Show list first
    component['matches'].set(['test']);
    component['hideAutoComplete'].set(false);
    fixture.detectChanges();

    vi.useFakeTimers();
    const input = fixture.debugElement.query(By.css('input'));
    input.triggerEventHandler('blur', null);

    // hide timer is 200ms (BLUR_HIDE_DELAY_MS)
    await vi.advanceTimersByTimeAsync(BLUR_HIDE_DELAY_MS);
    fixture.detectChanges();

    expect(component['hideAutoComplete']()).toBe(true);
    const list = fixture.debugElement.query(By.css('ul'));
    expect(list).toBeNull();
  });

  it('stays open while focus moves from the field into the matches', async () => {
    component['matches'].set(['test']);
    component['hideAutoComplete'].set(false);
    fixture.detectChanges();

    vi.useFakeTimers();
    const match = fixture.debugElement.query(By.css('li button')).nativeElement as HTMLButtonElement;
    const input = fixture.debugElement.query(By.css('input')).nativeElement as HTMLInputElement;
    input.dispatchEvent(new FocusEvent('blur', { relatedTarget: match }));
    await vi.advanceTimersByTimeAsync(BLUR_HIDE_DELAY_MS);

    expect(component['hideAutoComplete']()).toBe(false);
  });

  // F4:SHR-5
  describe('answers and timers that come late', () => {
    let input: HTMLInputElement;

    beforeEach(() => {
      vi.useFakeTimers();
      document.body.appendChild(fixture.nativeElement);
      input = fixture.nativeElement.querySelector('input');
      mockFilterSvc.filter.mockImplementation((key: string) => Promise.resolve([`${key}-match`]));
      input.focus();
    });

    function type(text: string): void {
      input.value = text;
      input.dispatchEvent(new Event('input'));
    }

    function suggestions(): (string | undefined)[] {
      fixture.detectChanges();
      return [...fixture.nativeElement.querySelectorAll('li')].map((item: HTMLElement) => item.textContent?.trim());
    }

    it.each(['Enter', ','])('suggests nothing after %s has added the tag, though a search was due', async (key) => {
      type('vol');
      await vi.advanceTimersByTimeAsync(FILTER_DEBOUNCE_MS - 1);
      input.dispatchEvent(new KeyboardEvent('keyup', { key }));
      await vi.advanceTimersByTimeAsync(FILTER_DEBOUNCE_MS);
      expect(suggestions()).toEqual([]);
      expect(mockFilterSvc.filter).not.toHaveBeenCalled();
    });

    it('suggests nothing after Enter has added the tag, though a search was running', async () => {
      mockFilterSvc.filter.mockImplementation(answerAfter(() => 100));
      type('vol');
      await vi.advanceTimersByTimeAsync(FILTER_DEBOUNCE_MS);
      input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter' }));
      await vi.advanceTimersByTimeAsync(100);
      expect(suggestions()).toEqual([]);
    });

    it('keeps the suggestions for the newest text when an older answer arrives last', async () => {
      mockFilterSvc.filter.mockImplementation(answerAfter((key) => (key === 'vo' ? 1000 : 50)));
      type('vo');
      await vi.advanceTimersByTimeAsync(FILTER_DEBOUNCE_MS);
      type('volunteer');
      await vi.advanceTimersByTimeAsync(FILTER_DEBOUNCE_MS + 50);
      expect(suggestions()).toEqual(['Volunteer-match']);
      await vi.advanceTimersByTimeAsync(1000);
      expect(suggestions()).toEqual(['Volunteer-match']);
    });

    it('suggests nothing for a field that was emptied while a search was running', async () => {
      mockFilterSvc.filter.mockImplementation(answerAfter(() => 1000));
      type('vo');
      await vi.advanceTimersByTimeAsync(FILTER_DEBOUNCE_MS);
      type('');
      await vi.advanceTimersByTimeAsync(1000);
      expect(suggestions()).toEqual([]);
    });

    it('shows the suggestions when focus leaves and comes back at once', async () => {
      input.blur();
      input.parentElement?.click(); // a click on the padding of the field puts focus back
      expect(document.activeElement).toBe(input);
      await vi.advanceTimersByTimeAsync(BLUR_HIDE_DELAY_MS);
      type('vol');
      await vi.advanceTimersByTimeAsync(FILTER_DEBOUNCE_MS);
      expect(suggestions()).toEqual(['Vol-match']);
    });
  });
});

function answerAfter(delay: (key: string) => number): (key: string) => Promise<string[]> {
  return (key) => new Promise((resolve) => setTimeout(() => resolve([`${key}-match`]), delay(key)));
}
