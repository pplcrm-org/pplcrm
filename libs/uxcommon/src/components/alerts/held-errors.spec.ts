import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AlertService } from './alert-service';
import { GENERAL_ERROR_HOLD_MS, HeldErrors, type HeldErrorKind } from './held-errors';

const REFUSED = 'Only admins can do this.';
const OFFLINE = 'You’re offline. Reconnect to continue.';

describe('one failed request gives one message', () => {
  let alerts: AlertService;
  let held: HeldErrors;

  beforeEach(() => {
    vi.useFakeTimers();
    alerts = TestBed.inject(AlertService);
    held = TestBed.inject(HeldErrors);
  });

  afterEach(() => vi.useRealTimers());

  const fail = (text: string, kind?: HeldErrorKind): void => held.hold(text, (t) => alerts.showError(t), kind);
  /** The code that waited for the request has run; the browser goes on to something else. */
  const nextTask = (): void => void vi.advanceTimersByTime(5);
  /** Every message shown, oldest first, with its count. */
  const shown = (): string[] => {
    vi.advanceTimersByTime(GENERAL_ERROR_HOLD_MS);
    return alerts
      .getAlerts()
      .map((a) => (a.count() > 1 ? `${a.text} ×${a.count()}` : a.text))
      .reverse();
  };

  it('shows the general message when no page reports the failure', () => {
    fail(REFUSED);
    expect(shown()).toEqual([REFUSED]);
  });

  it('shows only the page’s message, with the same words or its own', () => {
    fail(REFUSED);
    alerts.showError(REFUSED);
    expect(shown()).toEqual([REFUSED]);

    fail('The file is in use.');
    alerts.showError('Failed to delete file');
    expect(shown()).toEqual([REFUSED, 'Failed to delete file']);
  });

  it('recognises the same words when the page reports a little later', () => {
    fail(REFUSED);
    nextTask();
    alerts.showError(REFUSED);
    expect(shown()).toEqual([REFUSED]);
  });

  it('counts two failures with the same text, whether a page reports both, one or none', () => {
    fail(REFUSED);
    alerts.showError(REFUSED);
    fail(REFUSED);
    alerts.showError(REFUSED);
    expect(shown()).toEqual([`${REFUSED} ×2`]);

    fail('B');
    fail('B');
    alerts.showError('B');
    expect(shown()).toEqual([`${REFUSED} ×2`, 'B ×2']);

    fail('C');
    fail('C');
    expect(shown()).toEqual([`${REFUSED} ×2`, 'B ×2', 'C ×2']);
  });

  it('keeps a silent failure when the page’s message is about something else', () => {
    fail(REFUSED);
    nextTask();
    alerts.showError('Give the list a name.');
    expect(shown()).toEqual(['Give the list a name.', REFUSED]);
  });

  it('keeps a silent failure when a page reports another request that it handles itself', () => {
    fail(REFUSED);
    held.leaveToCaller('Not found');
    alerts.showError('We couldn’t open the file.');
    expect(shown()).toEqual(['We couldn’t open the file.', REFUSED]);
  });

  it('drops no message when it is not known which of two failures the page reports', () => {
    fail('A');
    fail('B');
    alerts.showError('Could not load the page');
    expect(shown()).toEqual(['Could not load the page', 'A', 'B']);
  });

  it('leaves both out once the page has reported both', () => {
    fail('A');
    fail('B');
    alerts.showError('Could not load tags');
    alerts.showError('Could not load lists');
    expect(shown()).toEqual(['Could not load tags', 'Could not load lists']);
  });

  it('shows the offline message in place of the page’s own words', () => {
    fail(OFFLINE, 'replace');
    alerts.showError('We couldn’t save that change. The old value is back.');
    expect(shown()).toEqual([OFFLINE]);
  });

  it('adds the server’s reason to the page’s own words, once', () => {
    fail(REFUSED, 'reason');
    alerts.showError('Failed to delete file');
    expect(shown()).toEqual([`Failed to delete file. ${REFUSED}`]);

    fail(REFUSED, 'reason');
    alerts.showError('Not deleted: only admins can do this');
    expect(shown()).toEqual([`Failed to delete file. ${REFUSED}`, 'Not deleted: only admins can do this']);
  });

  it('leaves out the page’s advice to try again when the server says why it refused', () => {
    fail(REFUSED, 'reason');
    alerts.showError('We couldn’t delete the file. Try again in a few minutes.');
    fail(REFUSED, 'reason');
    alerts.showError('We couldn’t load the file. Refresh the page to try again.');
    fail('Something went wrong. Reference: 3F2A9C1B7D4E');
    alerts.showError('We couldn’t rename the file. Try again.');
    expect(shown()).toEqual([
      `We couldn’t delete the file. ${REFUSED}`,
      `We couldn’t load the file. ${REFUSED}`,
      'We couldn’t rename the file. Try again. Reference: 3F2A9C1B7D4E',
    ]);
  });

  it('still shows the reasons when it is not known which message belongs to which failure', () => {
    fail('Reason A', 'reason');
    fail('Reason B', 'reason');
    alerts.showError('Could not load tags');
    alerts.showError('Could not load lists');
    vi.advanceTimersByTime(GENERAL_ERROR_HOLD_MS);
    // The stack holds three messages, and the newest are kept.
    expect(shown()).toEqual(expect.arrayContaining(['Reason A', 'Reason B']));
  });

  it('keeps the support reference after the page’s own words', () => {
    fail('Something went wrong, please try again. Reference: 3F2A9C1B7D4E');
    alerts.showError('Failed to delete file');
    expect(shown()).toEqual(['Failed to delete file. Reference: 3F2A9C1B7D4E']);
  });

  it('knows a failure by its support reference when the page reports it later or among others', () => {
    fail('Something went wrong. Reference: 3F2A9C1B7D4E');
    fail('Something went wrong. Reference: 77AA88BB99CC');
    nextTask();
    alerts.showError('Could not load tags. Reference: 77AA88BB99CC');
    alerts.showError('Could not load lists. Reference: 3F2A9C1B7D4E');
    expect(shown()).toEqual([
      'Could not load tags. Reference: 77AA88BB99CC',
      'Could not load lists. Reference: 3F2A9C1B7D4E',
    ]);
  });
});
