import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { UnauthorizedError } from '../../errors/app-errors';
import { AuthController } from './controller';
import { AuthRouter } from './trpc.router';

/**
 * The limit on access-token renewals (NET-1). The controller is replaced: which tokens it accepts,
 * including the 60-second reuse, is covered in controller.spec.ts.
 */

const MIN15 = 15 * 60 * 1000;
const PER_TOKEN = 60;
const FAILURES_PER_ADDRESS = 300;

describe('renewAuthToken rate limit', () => {
  // The counters live for the whole process, so every test uses its own address and tokens.
  let testNumber = 0;
  let ip: string;
  let renew: ReturnType<typeof vi.spyOn>;

  const attempt = async (token?: string, from = ip): Promise<string> => {
    const caller = AuthRouter.createCaller({
      req: { ip: from, headers: {}, cookies: token ? { pc_refresh: token } : {} },
      res: { setCookie: vi.fn(), clearCookie: vi.fn() },
    } as any);
    try {
      await caller.renewAuthToken();
      return 'ok';
    } catch (err) {
      return String((err as { code?: unknown }).code);
    }
  };

  const attempts = async (count: number, tokenOf: (i: number) => string | undefined): Promise<string[]> => {
    const seen = new Set<string>();
    for (let i = 0; i < count; i++) seen.add(await attempt(tokenOf(i)));
    return [...seen];
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2025-03-01T12:00:00Z') });
    ip = `192.0.2.${++testNumber}`;
    renew = vi
      .spyOn(AuthController.prototype, 'renewAuthToken')
      .mockImplementation((token) =>
        token?.startsWith('good')
          ? Promise.resolve({ auth_token: 'a', refresh_token: 'r', refresh_expires_at: null })
          : Promise.reject(new UnauthorizedError()),
      );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("does not let people behind one address use up each other's renewals", async () => {
    expect(await attempts(FAILURES_PER_ADDRESS * 2, (i) => `good-colleague-${i}`)).toEqual(['ok']);
  });

  it('limits one refresh token, and lets it through again after the window although it kept trying', async () => {
    expect(await attempts(PER_TOKEN, () => 'good-busy')).toEqual(['ok']);
    for (let minute = 1; minute < 15; minute++) {
      vi.advanceTimersByTime(60_000);
      expect(await attempts(5, () => 'good-busy')).toEqual(['TOO_MANY_REQUESTS']);
    }
    expect(await attempt('good-other')).toBe('ok');
    vi.advanceTimersByTime(60_000);
    expect(await attempt('good-busy')).toBe('ok');
  });

  it('limits requests without a refresh token by address, without blocking signed-in colleagues', async () => {
    expect(await attempts(FAILURES_PER_ADDRESS, () => undefined)).toEqual(['UNAUTHORIZED']);
    vi.advanceTimersByTime(MIN15 - 1000);
    expect(await attempt()).toBe('TOO_MANY_REQUESTS');
    expect(await attempt('good-signed-in')).toBe('ok');
    expect(await attempt(undefined, '198.51.100.1')).toBe('UNAUTHORIZED');
    vi.advanceTimersByTime(1000);
    expect(await attempt()).toBe('UNAUTHORIZED');
  });

  it('limits unknown refresh tokens by address before they reach the database', async () => {
    expect(await attempts(FAILURES_PER_ADDRESS, (i) => `guess-${i}`)).toEqual(['UNAUTHORIZED']);
    renew.mockClear();
    expect(await attempt('guess-next')).toBe('TOO_MANY_REQUESTS');
    expect(renew).not.toHaveBeenCalled();
    vi.advanceTimersByTime(MIN15);
    expect(await attempt('guess-next')).toBe('UNAUTHORIZED');
  });
});
