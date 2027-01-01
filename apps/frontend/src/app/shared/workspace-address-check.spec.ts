import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { WorkspaceAddressCheck } from '@common';

import {
  ADDRESS_CHECK_PAUSE_MS,
  createWorkspaceAddressChecker,
  type WorkspaceAddressChecker,
} from './workspace-address-check';

const ask = vi.fn<(slug: string) => Promise<WorkspaceAddressCheck>>();

@Component({ template: '' })
class Host {
  public readonly checker: WorkspaceAddressChecker = createWorkspaceAddressChecker(ask);
}

describe('the check of an address while it is typed', () => {
  let checker: WorkspaceAddressChecker;
  let destroy: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    ask.mockReset();
    ask.mockImplementation((slug) => Promise.resolve({ available: true, slug }));
    const fixture = TestBed.createComponent(Host);
    checker = fixture.componentInstance.checker;
    destroy = () => fixture.destroy();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const pause = (ms = ADDRESS_CHECK_PAUSE_MS) => vi.advanceTimersByTimeAsync(ms);

  it('says nothing about an empty box or about the address the workspace has', async () => {
    checker.look('');
    checker.look('  Grace-Chapel ', 'grace-chapel');
    await pause();
    expect(checker.state()).toEqual({ kind: 'idle' });
    expect(ask).not.toHaveBeenCalled();
  });

  it('says at once what is wrong with the writing, without asking the server', async () => {
    checker.look('grace chapel');
    expect(checker.state()).toEqual({
      kind: 'invalid',
      message: 'Use only letters, numbers and hyphens, with no hyphen at the start or the end.',
    });
    checker.look('ab');
    expect(checker.state()).toEqual({ kind: 'invalid', message: 'Use at least 3 characters.' });
    await pause();
    expect(ask).not.toHaveBeenCalled();
  });

  it('asks once, after the typing pauses, about what the box holds then', async () => {
    for (const typed of ['gra', 'grace', 'Grace-Chapel']) {
      checker.look(typed);
      await pause(ADDRESS_CHECK_PAUSE_MS - 1);
    }
    expect(checker.state()).toEqual({ kind: 'checking' });
    expect(ask).not.toHaveBeenCalled();

    await pause(1);
    expect(ask.mock.calls).toEqual([['grace-chapel']]);
    expect(checker.state()).toEqual({ kind: 'free', slug: 'grace-chapel' });
  });

  it('passes on why an address cannot be taken', async () => {
    ask.mockResolvedValue({ available: false, slug: 'grace', message: 'That address is already in use. Try another.' });
    checker.look('grace');
    await pause();
    expect(checker.state()).toEqual({ kind: 'taken', message: 'That address is already in use. Try another.' });
  });

  it('drops an answer that arrives after the box has changed', async () => {
    let answerFirst: (answer: WorkspaceAddressCheck) => void = () => undefined;
    ask.mockImplementationOnce((slug) =>
      new Promise((resolve) => (answerFirst = resolve)).then(() => ({ available: false, slug, message: 'Late' })),
    );
    checker.look('grace');
    await pause();
    checker.look('grace-chapel');
    answerFirst({ available: true, slug: 'grace' });
    await pause(0);
    expect(checker.state()).toEqual({ kind: 'checking' });
    await pause();
    expect(checker.state()).toEqual({ kind: 'free', slug: 'grace-chapel' });
  });

  it('stops nobody when the server cannot be asked', async () => {
    ask.mockRejectedValue(new Error('offline'));
    checker.look('grace');
    await pause();
    expect(checker.state()).toEqual({ kind: 'unknown' });
  });

  it('asks at once when told to settle, and waits for the answer', async () => {
    checker.look('grace');
    const settled = checker.settle();
    expect(ask.mock.calls).toEqual([['grace']]);
    await settled;
    expect(checker.state()).toEqual({ kind: 'free', slug: 'grace' });
    // The pause that was running asks nothing more.
    await pause();
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('asks nothing after its component is gone', async () => {
    checker.look('grace');
    destroy();
    await pause(ADDRESS_CHECK_PAUSE_MS * 3);
    expect(ask).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
