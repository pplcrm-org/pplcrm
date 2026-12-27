import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { CAN_WRITE } from '@uxcommon/write-access';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthService } from '../auth/auth-service';
import { KeyboardShortcutsService } from './keyboard-shortcuts.service';

describe('KeyboardShortcutsService', () => {
  const navigateByUrl = vi.fn();
  let shortcuts: KeyboardShortcutsService;

  beforeEach(() => {
    vi.useFakeTimers();
    navigateByUrl.mockReset().mockResolvedValue(true);
    TestBed.configureTestingModule({
      providers: [
        { provide: Router, useValue: { navigateByUrl } },
        { provide: AuthService, useValue: { getUserSignal: () => signal({ role: 'admin', tenant_plan: 'movement' }) } },
        { provide: CAN_WRITE, useValue: signal(true) },
      ],
    });
    shortcuts = TestBed.inject(KeyboardShortcutsService);
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  /** Presses the key in an element of the page, as the dashboard hands it on. */
  function press(key: string, target: HTMLElement = document.body, more: KeyboardEventInit = {}): KeyboardEvent {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more });
    const listener = (e: KeyboardEvent): void => shortcuts.handleKeydown(e);
    window.addEventListener('keydown', listener);
    target.dispatchEvent(event);
    window.removeEventListener('keydown', listener);
    return event;
  }

  function field(tag: string, role?: string): HTMLElement {
    const element = document.createElement(tag);
    if (role) element.setAttribute('role', role);
    document.body.append(element);
    return element;
  }

  it('control: goes to the page of the second key, and opens the help for "?"', () => {
    press('g');
    press('m');
    expect(navigateByUrl).toHaveBeenCalledExactlyOnceWith('/users');
    press('?');
    expect(shortcuts.helpVisible()).toBe(true);
  });

  it.each([
    ['a text field', 'input', undefined],
    ['a text area', 'textarea', undefined],
    ['a list of choices', 'select', undefined],
    ['a rich text editor', 'div', 'textbox'],
  ])('leaves what is typed in %s alone', (_what, tag, role) => {
    const element = field(tag, role);
    const typed = ['g', 'm', '?'].map((key) => press(key, element));
    expect(typed.map((event) => event.defaultPrevented)).toEqual([false, false, false]);
    expect(navigateByUrl).not.toHaveBeenCalled();
    expect(shortcuts.helpVisible()).toBe(false);
  });

  it.each(['metaKey', 'ctrlKey', 'altKey'] as const)('leaves a key pressed with %s to the browser', (modifier) => {
    press('g');
    const event = press('m', document.body, { [modifier]: true });
    expect(event.defaultPrevented).toBe(false);
    expect(navigateByUrl).not.toHaveBeenCalled();
  });

  it('forgets a "g" that was not followed by a second key', () => {
    press('g');
    vi.advanceTimersByTime(5000);
    press('m');
    expect(navigateByUrl).not.toHaveBeenCalled();
  });
});
