import argon2 from 'argon2';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TooManyRequestsError } from '../errors/app-errors';
import { verifyPassword } from './password-hash';

describe('password checks running at the same time', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Checks that stay open until `finish` is called, so the number running can be counted. */
  function holdChecks(): { finish: () => void; peak: () => number } {
    let running = 0;
    let peak = 0;
    let open = false;
    const held: (() => void)[] = [];
    vi.spyOn(argon2, 'verify').mockImplementation(async () => {
      running++;
      peak = Math.max(peak, running);
      if (!open) await new Promise<void>((resolve) => held.push(resolve));
      running--;
      return true;
    });
    return {
      finish: () => {
        open = true;
        for (const release of held.splice(0)) release();
      },
      peak: () => peak,
    };
  }

  it('are limited to three, and the others still get their answer', async () => {
    const checks = holdChecks();
    const all = Promise.all(Array.from({ length: 20 }, () => verifyPassword('p', 'h')));
    checks.finish();
    expect(await all).toEqual(Array.from({ length: 20 }, () => true));
    expect(checks.peak()).toBe(3);
  });

  it('refuse a caller when too many are waiting, and recover afterwards', async () => {
    const checks = holdChecks();
    const accepted = Array.from({ length: 103 }, () => verifyPassword('p', 'h'));
    await expect(verifyPassword('p', 'h')).rejects.toBeInstanceOf(TooManyRequestsError);
    checks.finish();
    await Promise.all(accepted);
    await expect(verifyPassword('p', 'h')).resolves.toBe(true);
  });

  it('free their place when a check fails', async () => {
    const verify = vi.spyOn(argon2, 'verify').mockRejectedValue(new Error('bad hash'));
    for (let i = 0; i < 5; i++) await expect(verifyPassword('p', 'h')).rejects.toThrow('bad hash');
    verify.mockResolvedValue(true);
    await expect(verifyPassword('p', 'h')).resolves.toBe(true);
  });
});
