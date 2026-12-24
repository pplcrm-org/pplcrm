import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AUTOSAVE_DELAY_MS,
  AUTOSAVE_MAX_WAIT_MS,
  AUTOSAVE_RETRY_MS,
  DraftAutosave,
  autosaveStatusView,
  type AutosaveOutcome,
} from './newsletter-autosave';

describe('DraftAutosave', () => {
  let dirty: boolean;
  let blocked: string | null;
  let save: ReturnType<typeof vi.fn<() => Promise<AutosaveOutcome>>>;
  let autosave: DraftAutosave;

  beforeEach(() => {
    vi.useFakeTimers();
    dirty = false;
    blocked = null;
    save = vi.fn((): Promise<AutosaveOutcome> => {
      dirty = false;
      return Promise.resolve({ ok: true });
    });
    autosave = new DraftAutosave({ isDirty: () => dirty, blockedReason: () => blocked, save });
  });

  afterEach(() => {
    autosave.dispose();
    vi.useRealTimers();
  });

  function change(): void {
    dirty = true;
    autosave.changed();
  }

  it('saves once, a few seconds after the last change', async () => {
    change();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS - 500);
    change();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS - 500);
    expect(save).not.toHaveBeenCalled();
    expect(autosave.state().kind).toBe('pending');

    await vi.advanceTimersByTimeAsync(500);
    expect(save).toHaveBeenCalledTimes(1);
    expect(autosave.state().kind).toBe('saved');
  });

  it('saves after the max wait even while the changes never pause', async () => {
    for (let elapsed = 0; elapsed < AUTOSAVE_MAX_WAIT_MS; elapsed += 1000) {
      change();
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('does nothing when nothing has changed', async () => {
    await vi.advanceTimersByTimeAsync(AUTOSAVE_RETRY_MS * 2);
    expect(save).not.toHaveBeenCalled();
    expect(autosave.state().kind).toBe('idle');
  });

  it('waits while blocked (a send in progress) and saves once unblocked', async () => {
    blocked = 'A send is in progress.';
    change();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 3);
    expect(save).not.toHaveBeenCalled();

    blocked = null;
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('never runs two saves at once, and saves changes made during a save afterwards', async () => {
    let finish: (outcome: AutosaveOutcome) => void = () => undefined;
    save.mockImplementationOnce(
      () =>
        new Promise<AutosaveOutcome>((resolve) => {
          finish = resolve;
        }),
    );
    change();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(autosave.state().kind).toBe('saving');

    change(); // typed while the first save is in flight
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 2);
    expect(save).toHaveBeenCalledTimes(1);

    finish({ ok: true });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('reports a failure in its state and tries again later', async () => {
    save.mockResolvedValueOnce({ ok: false, reason: 'You appear to be offline.' });
    change();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(autosave.state()).toEqual({ kind: 'failed', reason: 'You appear to be offline.' });

    await vi.advanceTimersByTimeAsync(AUTOSAVE_RETRY_MS);
    expect(save).toHaveBeenCalledTimes(2);
    expect(autosave.state().kind).toBe('saved');
  });

  it('cancels a scheduled save when the draft was saved by other means', async () => {
    change();
    dirty = false;
    autosave.savedElsewhere();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MAX_WAIT_MS);
    expect(save).not.toHaveBeenCalled();
    expect(autosave.state().kind).toBe('saved');
  });

  // F6:OUT-9.
  it('still saves a change that the wizard’s own save did not include', async () => {
    change();
    autosave.savedElsewhere(); // the save ended, and a newer change is waiting
    expect(autosave.state().kind).toBe('pending');
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('runs nothing after dispose', async () => {
    change();
    autosave.dispose();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MAX_WAIT_MS);
    expect(save).not.toHaveBeenCalled();
  });
});

describe('autosaveStatusView', () => {
  const time = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });

  it('says nothing for a new newsletter that has not been changed', () => {
    expect(autosaveStatusView({ kind: 'idle' }, false, false, time)).toBeNull();
  });

  it('names the save time once saved', () => {
    const at = new Date('2026-12-20T15:41:00Z');
    expect(autosaveStatusView({ kind: 'saved', at }, false, false, time)).toEqual({
      tone: 'success',
      text: 'Saved at 3:41 PM',
    });
  });

  it('does not say "Saved" while newer changes are waiting', () => {
    const view = autosaveStatusView({ kind: 'saved', at: new Date() }, true, false, time);
    expect(view?.text).toBe('Unsaved changes. Saving in a few seconds.');
  });

  it('gives the reason a save failed', () => {
    const view = autosaveStatusView({ kind: 'failed', reason: 'You appear to be offline.' }, true, true, time);
    expect(view).toEqual({
      tone: 'error',
      text: `Not saved. You appear to be offline. Trying again in ${AUTOSAVE_RETRY_MS / 1000} seconds.`,
    });
  });
});
