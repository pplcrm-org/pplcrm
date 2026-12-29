import { Component, output } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FORM_SUBMISSION_MAX_VALUE_LENGTH } from '@common/companion';

import { CompanionSessionService } from '../gate/companion-api';
import { CompanionGate } from '../gate/companion-gate';
import { IDLE_CLEAR_MS, PIN_LOCK_MS, PIN_TRIES, StallPage, THANKS_MS } from './stall-page';
import { STALL_QUEUE_KEY, STALL_STATE_KEY, type StallQueuedEntry } from './stall-storage';
import { STALL_CODE, STALL_SESSION, StallServer, stallConfig } from './stall-test-server';

const PIN = '4821';

/** Stands in for the volunteer gate, which has its own specs. The test decides when it lets the device through. */
@Component({ selector: 'pc-companion-gate', template: '<p data-gate>gate</p>' })
class GateStub {
  public readonly ready = output<void>();
}

/** The sign-up sheet as a member of the public and the volunteer meet it on the tablet. */
describe('StallPage', () => {
  let server: StallServer;
  let fixture: ComponentFixture<StallPage>;
  let host: HTMLElement;
  const navigate = vi.fn();
  const clearSession = vi.fn();
  const sessionToken = vi.fn<() => string | null>();
  const wakeLockRequest = vi.fn();

  const settle = async (): Promise<void> => {
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();
  };
  const stored = (): StallQueuedEntry[] => JSON.parse(localStorage.getItem(STALL_QUEUE_KEY) ?? '[]');
  const text = (): string => host.textContent ?? '';
  const control = (key: string): HTMLInputElement => {
    const found = host.querySelector<HTMLInputElement>(`[data-answer="${key}"]`);
    if (!found) throw new Error(`no field ${key}`);
    return found;
  };
  const button = (label: string): HTMLButtonElement => {
    const found = [...host.querySelectorAll('button')].find((each) => each.textContent?.trim().startsWith(label));
    if (!found) throw new Error(`no button "${label}" in: ${text()}`);
    return found;
  };

  async function type(key: string, value: string): Promise<void> {
    const field = control(key);
    field.value = value;
    field.dispatchEvent(new Event('input'));
    await settle();
  }

  async function click(label: string): Promise<void> {
    button(label).click();
    await settle();
  }

  async function submitForm(): Promise<void> {
    host.querySelector('form')?.dispatchEvent(new Event('submit', { cancelable: true }));
    await settle();
  }

  async function signUp(name: string, email: string): Promise<void> {
    await type('full_name', name);
    await type('email', email);
    await submitForm();
  }

  async function enterPin(pin: string): Promise<void> {
    const field = host.querySelector<HTMLInputElement>('[data-pin]');
    if (!field) throw new Error('no PIN field');
    field.value = pin;
    field.dispatchEvent(new Event('input'));
    await settle();
    await submitForm();
  }

  /** A tablet that was left showing the sheet: no gate, no connection needed. */
  function leaveSheetRunning(): void {
    localStorage.setItem(STALL_STATE_KEY, JSON.stringify({ code: STALL_CODE, config: stallConfig(), pin: PIN }));
  }

  async function open(): Promise<void> {
    fixture = TestBed.createComponent(StallPage);
    fixture.componentRef.setInput('code', STALL_CODE);
    host = fixture.nativeElement;
    fixture.detectChanges();
    await settle();
  }

  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
    vi.resetAllMocks();
    server = new StallServer();
    vi.stubGlobal('fetch', server.fetch);
    sessionToken.mockReturnValue(STALL_SESSION);
    wakeLockRequest.mockResolvedValue({ released: false, release: () => Promise.resolve() });
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request: wakeLockRequest } });
    navigate.mockResolvedValue(true);
    TestBed.configureTestingModule({
      providers: [
        { provide: CompanionSessionService, useValue: { sessionToken, clearSession } },
        { provide: Router, useValue: { navigate } },
      ],
    });
    TestBed.overrideComponent(StallPage, {
      remove: { imports: [CompanionGate] },
      add: { imports: [GateStub] },
    });
  });

  afterEach(() => {
    fixture?.destroy();
    TestBed.resetTestingModule();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  describe('opening the link for the first time', () => {
    it('sends the volunteer through the gate, then asks for a PIN, then shows the form', async () => {
      await open();
      expect(host.querySelector('[data-gate]')).not.toBeNull();
      expect(host.querySelector('form')).toBeNull();

      fixture.debugElement.children[0]?.componentInstance.ready.emit();
      await settle();
      expect(text()).toContain('Choose a PIN for this tablet');

      await enterPin(PIN);
      expect(text()).toContain('Market sign-up');
      expect(control('email')).toBeTruthy();
      expect(button('Sign me up')).toBeTruthy();
    });

    it('says a connection is needed the first time, and shows no form', async () => {
      server.state = 'down';
      await open();
      fixture.debugElement.children[0]?.componentInstance.ready.emit();
      await settle();

      expect(text()).toContain('No connection');
      expect(text()).toContain('needs a connection the first time');
      expect(host.querySelector('[data-answer]')).toBeNull();
    });

    it('keeps the screen on while the sheet is showing', async () => {
      leaveSheetRunning();
      await open();

      expect(wakeLockRequest).toHaveBeenCalledWith('screen');
    });
  });

  describe('one person after another', () => {
    beforeEach(async () => {
      leaveSheetRunning();
      await open();
    });

    it('saves the entry on the tablet, thanks the person, and returns to a blank form by itself', async () => {
      await signUp('Dana Field', 'dana@example.com');

      expect(text()).toContain('Thanks for signing up!');
      expect(server.saved).toHaveLength(1);
      expect(server.uploads[0]?.entries[0]?.answers).toEqual({ full_name: 'Dana Field', email: 'dana@example.com' });

      await vi.advanceTimersByTimeAsync(THANKS_MS);
      await settle();

      expect(text()).not.toContain('Thanks for signing up!');
      expect(control('full_name').value).toBe('');
      expect(control('email').value).toBe('');
    });

    it('takes no answer longer than the server stores, so no entry is refused for its length', () => {
      expect(control('full_name').maxLength).toBe(FORM_SUBMISSION_MAX_VALUE_LENGTH);
      expect(control('email').maxLength).toBe(FORM_SUBMISSION_MAX_VALUE_LENGTH);
    });

    it('leaves nothing of an earlier person in the page for the next one', async () => {
      const firstName = control('email').getAttribute('name');
      await signUp('Dana Field', 'dana@example.com');
      await click('Next person');

      expect(host.innerHTML).not.toContain('dana@example.com');
      expect(host.innerHTML).not.toContain('Dana Field');
      // New controls with new names, so the browser has nothing to match an earlier value to.
      expect(control('email').getAttribute('name')).not.toBe(firstName);
      for (const field of host.querySelectorAll('input, textarea, select')) {
        expect(field.getAttribute('autocomplete')).toBe('off');
        expect(field.getAttribute('type')).not.toBe('email');
      }
      expect(host.querySelector('form')?.getAttribute('autocomplete')).toBe('off');
    });

    it('does not go back into an earlier entry with the Back button, and does not leave the sheet', async () => {
      const pushState = vi.spyOn(history, 'pushState');
      await type('full_name', 'Dana Field');

      window.dispatchEvent(new PopStateEvent('popstate'));
      await settle();

      expect(pushState).toHaveBeenCalled();
      expect(control('full_name').value).toBe('');
      expect(navigate).not.toHaveBeenCalled();

      await signUp('Eli Gray', 'eli@example.com');
      window.dispatchEvent(new PopStateEvent('popstate'));
      await settle();
      expect(host.innerHTML).not.toContain('eli@example.com');
      expect(control('email').value).toBe('');
    });

    it('empties a form that someone started and walked away from', async () => {
      await type('full_name', 'Dana Field');
      await type('email', 'dana@');

      await vi.advanceTimersByTimeAsync(IDLE_CLEAR_MS + 10_000);
      await settle();

      expect(control('full_name').value).toBe('');
      expect(control('email').value).toBe('');
      expect(stored()).toHaveLength(0);
    });

    it('empties the form when the person presses Clear the form', async () => {
      await type('full_name', 'Dana Field');
      await click('Clear the form');

      expect(control('full_name').value).toBe('');
    });

    it('checks the answers on the tablet with the rules of the form, and saves nothing that fails', async () => {
      await signUp('Dana Field', 'dana@example');

      expect(text()).toContain('Enter a complete email address');
      expect(stored()).toHaveLength(0);
      expect(server.uploads).toHaveLength(0);

      await type('email', '');
      await type('full_name', '');
      await submitForm();
      expect(text()).toContain('Full name is required.');
      expect(text()).toContain('Email is required.');
    });

    it('thanks the person with no connection too, and keeps the entry until it can upload', async () => {
      server.state = 'down';

      for (const n of [1, 2, 3]) {
        await signUp(`Person ${n}`, `person${n}@example.com`);
        expect(text()).toContain('Thanks for signing up!');
        await click('Next person');
      }

      expect(stored()).toHaveLength(3);
      expect(server.saved).toHaveLength(0);
      expect(text()).toContain('No connection. 3 entries saved on this tablet.');

      server.state = 'up';
      window.dispatchEvent(new Event('online'));
      await settle();

      expect(server.saved).toHaveLength(3);
      expect(stored()).toHaveLength(0);
      expect(text()).not.toContain('saved on this tablet');
    });

    it('tells the person when the tablet could not save the entry, instead of thanking them', async () => {
      await type('full_name', 'Dana Field');
      await type('email', 'dana@example.com');
      const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('full', 'QuotaExceededError');
      });
      await submitForm();
      write.mockRestore();

      expect(text()).toContain('This tablet could not save your entry');
      expect(text()).not.toContain('Thanks for signing up!');
      expect(control('email').value).toBe('dana@example.com');
    });
  });

  describe('the volunteer', () => {
    beforeEach(async () => {
      leaveSheetRunning();
      await open();
    });

    it('sees how many entries wait to upload, and nothing of what they contain', async () => {
      server.state = 'down';
      await signUp('Dana Field', 'dana@example.com');
      await click('Next person');
      await signUp('Eli Gray', 'eli@example.com');
      await click('Next person');

      await click('Volunteer');
      await enterPin(PIN);

      expect(host.querySelector('[data-waiting]')?.textContent?.trim()).toBe('2');
      expect(text()).toContain('entries waiting on this tablet');
      expect(text()).toContain('No connection right now');
      for (const secret of ['dana@example.com', 'Dana Field', 'eli@example.com', 'Eli Gray']) {
        expect(host.innerHTML).not.toContain(secret);
      }
    });

    it('cannot be reached without the PIN', async () => {
      await click('Volunteer');
      await enterPin('0000');

      expect(text()).toContain('That PIN is not right');
      expect(host.querySelector('[data-waiting]')).toBeNull();
      expect(() => button('Leave sign-up mode')).toThrow();
    });

    it('stops taking PINs for half a minute after several wrong ones', async () => {
      await click('Volunteer');
      for (let n = 0; n < PIN_TRIES; n++) await enterPin('0000');

      expect(text()).toContain('Too many wrong PINs');
      expect(host.querySelector<HTMLInputElement>('[data-pin]')?.disabled).toBe(true);

      await vi.advanceTimersByTimeAsync(PIN_LOCK_MS);
      await settle();
      await enterPin(PIN);
      expect(host.querySelector('[data-waiting]')).not.toBeNull();
    });

    it('clears a half-filled form before showing the volunteer screen, and on the way back', async () => {
      await type('full_name', 'Dana Field');
      await click('Volunteer');
      await enterPin(PIN);
      expect(host.innerHTML).not.toContain('Dana Field');

      await click('Back to the sign-up sheet');
      expect(control('full_name').value).toBe('');
    });

    it('leaves sign-up mode only after the PIN and a second, deliberate press', async () => {
      server.state = 'down';
      await signUp('Dana Field', 'dana@example.com');
      await click('Next person');
      await click('Volunteer');
      await enterPin(PIN);

      await click('Leave sign-up mode');
      expect(navigate).not.toHaveBeenCalled();
      expect(text()).toContain('1 entry is still waiting on this tablet');

      await click('Leave sign-up mode');
      expect(navigate).toHaveBeenCalledWith(['/'], { replaceUrl: true });
      expect(localStorage.getItem(STALL_STATE_KEY)).toBeNull();
      expect(stored()).toHaveLength(1);
    });

    it('can ask for the upload now', async () => {
      server.state = 'down';
      await signUp('Dana Field', 'dana@example.com');
      await click('Next person');
      await click('Volunteer');
      await enterPin(PIN);

      server.state = 'up';
      await click('Upload now');

      expect(server.saved).toHaveLength(1);
      expect(host.querySelector('[data-waiting]')?.textContent?.trim()).toBe('0');
      expect(text()).toContain('Everything is uploaded');
    });

    it('signs in again through the gate after forgetting the PIN, and keeps the waiting entries', async () => {
      server.state = 'down';
      await signUp('Dana Field', 'dana@example.com');
      await click('Next person');
      await click('Volunteer');
      await click('I forgot the PIN');
      expect(text()).toContain('The 1 entry waiting on this tablet is kept.');

      await click('Sign in again');

      expect(clearSession).toHaveBeenCalled();
      expect(host.querySelector('[data-gate]')).not.toBeNull();
      expect(stored()).toHaveLength(1);
      server.state = 'up';
      fixture.debugElement.children[0]?.componentInstance.ready.emit();
      await settle();
      expect(text()).toContain('Choose a PIN for this tablet');
    });
  });

  describe('a link that staff turned off, or access that ended, while entries wait', () => {
    beforeEach(async () => {
      leaveSheetRunning();
      await open();
      server.state = 'down';
      await signUp('Dana Field', 'dana@example.com');
      await click('Next person');
    });

    it('stops taking entries once it learns the link is off, uploads what it holds, and tells the volunteer', async () => {
      server.state = 'up';
      server.config = stallConfig({ link: 'closed', form: null });
      window.dispatchEvent(new Event('online'));
      await settle();

      expect(server.saved).toHaveLength(1);
      expect(text()).toContain('This sign-up sheet is paused');
      expect(host.querySelector('[data-answer]')).toBeNull();

      await click('Volunteer');
      await enterPin(PIN);
      expect(text()).toContain('Your organizer turned this sign-up sheet off');
      expect(() => button('Back to the sign-up sheet')).toThrow();
    });

    it('keeps the entries and says so when the server no longer accepts this tablet', async () => {
      server.state = 401;
      window.dispatchEvent(new Event('online'));
      await settle();

      expect(stored()).toHaveLength(1);
      expect(text()).toContain('This sign-up sheet is paused');

      await click('Volunteer');
      await enterPin(PIN);
      expect(host.querySelector('[data-waiting]')?.textContent?.trim()).toBe('1');
      expect(text()).toContain('This tablet is signed out');
      expect(text()).toContain('pplCRM did not accept 1 entry from this tablet. Nothing is lost');
      expect(button('Sign in again')).toBeTruthy();
    });
  });
});
