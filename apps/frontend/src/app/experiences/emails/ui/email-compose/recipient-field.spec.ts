import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { completeLastAddress, lastAddress } from '../../services/address-list';
import { EmailsService } from '../../services/emails-service';
import { RecipientField } from './recipient-field';

describe('RecipientField', () => {
  const suggestRecipients = vi.fn();
  let fixture: ComponentFixture<RecipientField>;
  let value: string;

  const input = () => (fixture.nativeElement as HTMLElement).querySelector('input')!;
  const options = () =>
    Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('[role="option"]')).map((o) =>
      o.textContent?.replace(/\s+/g, ' ').trim(),
    );
  const type = async (text: string) => {
    input().value = text;
    input().dispatchEvent(new Event('input'));
    await vi.advanceTimersByTimeAsync(300);
    fixture.detectChanges();
  };
  const press = (key: string) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    input().dispatchEvent(event);
    fixture.detectChanges();
    return event;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    suggestRecipients.mockReset().mockResolvedValue([
      { name: 'Ada Lovelace', email: 'ada@example.org' },
      { name: 'Ada Lovelace (home)', email: 'ADA@example.org' },
      { name: '', email: 'adele@example.org' },
    ]);
    value = '';
    TestBed.configureTestingModule({
      providers: [{ provide: EmailsService, useValue: { suggestRecipients } }],
    });
    fixture = TestBed.createComponent(RecipientField);
    fixture.componentRef.setInput('inputId', 'to');
    fixture.componentRef.setInput('value', '');
    fixture.componentInstance.valueChange.subscribe((next) => {
      value = next;
      fixture.componentRef.setInput('value', next);
    });
    fixture.detectChanges();
  });

  afterEach(() => vi.useRealTimers());

  it('suggests people for the last entry typed, each address once', async () => {
    await type('grace@example.org, ad');
    expect(suggestRecipients).toHaveBeenCalledWith('ad');
    expect(options()).toEqual(['Ada Lovelace ada@example.org', 'adele@example.org']);
  });

  it('completes the entry with the arrow keys and Enter, and leaves the others alone', async () => {
    await type('grace@example.org, ad');
    press('ArrowDown');
    expect(press('Enter').defaultPrevented).toBe(true);
    expect(value).toBe('grace@example.org, ada@example.org, ');
    expect(options()).toEqual([]);
  });

  it('does not choose anyone on Tab or Enter when nothing is highlighted', async () => {
    await type('ad');
    expect(press('Tab').defaultPrevented).toBe(false);
    press('Enter');
    expect(value).toBe('ad');
  });

  it('does not suggest a person who is in the field already', async () => {
    await type('ADA@example.org, ad');
    expect(options()).toEqual(['adele@example.org']);
  });

  it('closes the list on Escape and lets the address be typed when the search fails', async () => {
    await type('ad');
    press('Escape');
    expect(options()).toEqual([]);
    suggestRecipients.mockRejectedValue(new Error('offline'));
    await type('adb');
    expect(options()).toEqual([]);
    expect(value).toBe('adb');
  });

  it('drops an answer that arrives after the field was left', async () => {
    let answer: (rows: unknown) => void = () => undefined;
    suggestRecipients.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await type('ad');
    input().dispatchEvent(new Event('blur'));
    answer([{ name: 'Ada', email: 'ada@example.org' }]);
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();
    expect(options()).toEqual([]);
  });
});

describe('address list', () => {
  it.each([
    ['ad', 'ad', 'ada@x.org, '],
    ['a@x.org;ad', 'ad', 'a@x.org; ada@x.org, '],
    ['a@x.org,  ad', 'ad', 'a@x.org, ada@x.org, '],
  ])('completes %j', (raw, last, completed) => {
    expect(lastAddress(raw)).toBe(last);
    expect(completeLastAddress(raw, 'ada@x.org')).toBe(completed);
  });
});
