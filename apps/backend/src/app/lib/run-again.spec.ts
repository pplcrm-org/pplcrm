import { describe, expect, it, vi } from 'vitest';

import { LOCK_TIMEOUT, MISSING_REFERENCE, runAgainAfterCollision } from './run-again';

const databaseError = (code: string): Error => Object.assign(new Error(`database error ${code}`), { code });

/** Fails with each code in turn, then returns 'saved'. */
function failing(...codes: string[]) {
  const left = [...codes];
  return vi.fn(async (_willRunAgain: (err: unknown) => boolean) => {
    const code = left.shift();
    if (code !== undefined) throw databaseError(code);
    return 'saved';
  });
}

describe('runAgainAfterCollision', () => {
  it('runs once when nothing fails', async () => {
    const run = failing();
    expect(await runAgainAfterCollision(run)).toBe('saved');
    expect(run).toHaveBeenCalledTimes(1);
  });

  it.each(['40P01', '40001'])('runs again after %s, three more times at most', async (code) => {
    const saved = failing(code, code, code);
    expect(await runAgainAfterCollision(saved)).toBe('saved');
    expect(saved).toHaveBeenCalledTimes(4);

    const lost = failing(code, code, code, code);
    await expect(runAgainAfterCollision(lost)).rejects.toMatchObject({ code });
    expect(lost).toHaveBeenCalledTimes(4);
  });

  it('runs again for a missing record or a lock timeout only when asked', async () => {
    for (const code of [MISSING_REFERENCE, LOCK_TIMEOUT] as const) {
      const once = failing(code);
      await expect(runAgainAfterCollision(once)).rejects.toMatchObject({ code });
      expect(once).toHaveBeenCalledTimes(1);
      expect(await runAgainAfterCollision(failing(code), { also: [code] })).toBe('saved');
    }
  });

  it('runs once more at most after a lock timeout', async () => {
    const run = failing(LOCK_TIMEOUT, LOCK_TIMEOUT);
    await expect(runAgainAfterCollision(run, { also: [LOCK_TIMEOUT] })).rejects.toMatchObject({ code: LOCK_TIMEOUT });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('throws any other error at once', async () => {
    const run = failing('23505');
    await expect(runAgainAfterCollision(run)).rejects.toMatchObject({ code: '23505' });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('tells the work whether an error will lead to another run', async () => {
    const answers: boolean[] = [];
    await expect(
      runAgainAfterCollision(async (willRunAgain) => {
        const err = databaseError('40P01');
        answers.push(willRunAgain(err));
        throw err;
      }),
    ).rejects.toMatchObject({ code: '40P01' });
    expect(answers).toEqual([true, true, true, false]);
  });
});
