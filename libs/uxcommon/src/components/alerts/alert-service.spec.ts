import { TestBed } from '@angular/core/testing';
import { AlertService } from './alert-service';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const DEFAULT_DURATION_MS = 3000;
const EXIT_ANIMATION_MS = 300;

describe('AlertService', () => {
  let service: AlertService;

  beforeEach(() => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({});
    service = TestBed.inject(AlertService);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows a toast and auto-dismisses after its duration plus the exit delay', () => {
    service.showSuccess('Saved');
    expect(service.getAlerts()).toHaveLength(1);
    expect(service.getAlerts()[0].visible()).toBe(true);

    vi.advanceTimersByTime(DEFAULT_DURATION_MS);
    expect(service.getAlerts()[0].visible()).toBe(false);

    vi.advanceTimersByTime(EXIT_ANIMATION_MS);
    expect(service.getAlerts()).toHaveLength(0);
  });

  it('coalesces identical text+type into one toast with an incremented count', () => {
    service.showInfo('Deleted 1 person');
    service.showInfo('Deleted 1 person');
    const alerts = service.getAlerts();
    expect(alerts).toHaveLength(1);
    expect(alerts[0].count()).toBe(2);
  });

  it('does not coalesce the same text with a different type', () => {
    service.showInfo('Done');
    service.showError('Done');
    expect(service.getAlerts()).toHaveLength(2);
  });

  it('refreshes the dismiss timer when a duplicate coalesces', () => {
    service.showInfo('Working');
    vi.advanceTimersByTime(DEFAULT_DURATION_MS - 100);
    service.showInfo('Working');

    // The original timer would have fired by now; the refreshed one has not.
    vi.advanceTimersByTime(DEFAULT_DURATION_MS - 100);
    expect(service.getAlerts()).toHaveLength(1);
    expect(service.getAlerts()[0].visible()).toBe(true);

    vi.advanceTimersByTime(100 + EXIT_ANIMATION_MS);
    expect(service.getAlerts()).toHaveLength(0);
  });

  it('caps the stack at 3, dropping the oldest first', () => {
    service.showInfo('one');
    service.showInfo('two');
    service.showInfo('three');
    service.showInfo('four');
    // Newest-first internal ordering; 'one' was dropped.
    expect(service.getAlerts().map((a) => a.text)).toEqual(['four', 'three', 'two']);
  });

  it('clears the dismiss timer of a dropped toast', () => {
    service.showInfo('one');
    const oldest = service.getAlerts()[0];
    service.showInfo('two');
    service.showInfo('three');

    const clearSpy = vi.spyOn(globalThis, 'clearTimeout');
    service.showInfo('four');
    expect(clearSpy).toHaveBeenCalledWith(oldest.timeoutId);
  });

  it('dismiss hides the toast immediately and removes it after the exit delay', () => {
    service.showSuccess('Saved');
    const id = service.getAlerts()[0].id;

    service.dismiss(id);
    expect(service.getAlerts()[0].visible()).toBe(false);

    vi.advanceTimersByTime(EXIT_ANIMATION_MS);
    expect(service.getAlerts()).toHaveLength(0);
  });

  it('dismiss with an unknown id is a no-op', () => {
    service.showSuccess('Saved');
    service.dismiss('not-a-real-id');
    vi.advanceTimersByTime(EXIT_ANIMATION_MS);
    expect(service.getAlerts()).toHaveLength(1);
  });

  describe('muteErrorsFor', () => {
    it('drops error toasts within the mute window but still shows info and success', () => {
      service.muteErrorsFor(DEFAULT_DURATION_MS);

      service.showError('Failed to load dashboard metrics');
      expect(service.getAlerts()).toHaveLength(0);

      service.showInfo('Your session has expired. Please sign in again.');
      service.showSuccess('Saved');
      expect(service.getAlerts().map((a) => a.type)).toEqual(['success', 'info']);
    });

    it('shows error toasts again once the mute window has elapsed', () => {
      service.muteErrorsFor(DEFAULT_DURATION_MS);
      vi.advanceTimersByTime(DEFAULT_DURATION_MS);

      service.showError('Something went wrong');
      expect(service.getAlerts()).toHaveLength(1);
    });
  });

  it('keeps a warning longer than other toasts, and an error until it is closed', () => {
    service.showError('Could not save');
    service.showWarn('Check the date');
    vi.advanceTimersByTime(DEFAULT_DURATION_MS + EXIT_ANIMATION_MS);
    expect(service.getAlerts()).toHaveLength(2);

    vi.advanceTimersByTime(3000 + EXIT_ANIMATION_MS);
    expect(service.getAlerts().map((a) => a.type)).toEqual(['error']);

    vi.advanceTimersByTime(60 * 60 * 1000);
    expect(service.getAlerts()).toHaveLength(1);

    service.dismiss(service.getAlerts()[0].id);
    vi.advanceTimersByTime(EXIT_ANIMATION_MS);
    expect(service.getAlerts()).toHaveLength(0);
  });

  it('makes room by dropping a toast that would have gone by itself before an open error', () => {
    service.showError('Could not save');
    service.showInfo('two');
    service.showInfo('three');
    service.showInfo('four');
    expect(service.getAlerts().map((a) => a.text)).toEqual(['four', 'three', 'Could not save']);
  });

  it('never shows more than three errors', () => {
    for (const text of ['one', 'two', 'three', 'four']) service.showError(text);
    expect(service.getAlerts().map((a) => a.text)).toEqual(['four', 'three', 'two']);
  });

  it('stops the timer while a toast is in use and then goes on with the time that was left', () => {
    service.showWarn('Check the date');
    const { id } = service.getAlerts()[0];
    vi.advanceTimersByTime(2000);
    service.pause(id);
    vi.advanceTimersByTime(60_000);
    expect(service.getAlerts()[0].visible()).toBe(true);

    service.resume(id);
    vi.advanceTimersByTime(3999);
    expect(service.getAlerts()[0].visible()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(service.getAlerts()[0].visible()).toBe(false);
  });

  it('gives an error no timer when the pointer leaves it', () => {
    service.showError('Could not save');
    const { id } = service.getAlerts()[0];
    service.pause(id);
    service.resume(id);
    vi.advanceTimersByTime(60_000);
    expect(service.getAlerts()[0].visible()).toBe(true);
  });

  describe('a toast with a button', () => {
    it('stays for at least eight seconds', () => {
      service.showSuccess('Marked done.', { label: 'Undo', run: vi.fn() });
      vi.advanceTimersByTime(7999);
      expect(service.getAlerts()[0].visible()).toBe(true);
      vi.advanceTimersByTime(1);
      expect(service.getAlerts()[0].visible()).toBe(false);
    });

    it('runs its action once, however often the button is pressed', () => {
      const run = vi.fn();
      service.showSuccess('Marked done.', { label: 'Undo', run });
      const { id } = service.getAlerts()[0];
      service.runAction(id);
      service.runAction(id);
      expect(run).toHaveBeenCalledTimes(1);
      expect(service.getAlerts()[0].visible()).toBe(false);
    });

    it('is not merged with the same text, so each Undo belongs to its own change', () => {
      const first = vi.fn();
      const second = vi.fn();
      service.showSuccess('Marked done.', { label: 'Undo', run: first });
      service.showSuccess('Marked done.', { label: 'Undo', run: second });
      expect(service.getAlerts()).toHaveLength(2);
      service.runAction(service.getAlerts()[1].id);
      expect(first).toHaveBeenCalledTimes(1);
      expect(second).not.toHaveBeenCalled();
    });
  });

  it('shows a repeat as a new toast when the first is already fading out', () => {
    service.showError('Could not save');
    service.dismiss(service.getAlerts()[0].id);
    service.showError('Could not save');

    vi.advanceTimersByTime(EXIT_ANIMATION_MS);
    expect(service.getAlerts()).toHaveLength(1);
    expect(service.getAlerts()[0].visible()).toBe(true);
  });
});
