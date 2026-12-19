import { TRPCClientError, type Operation } from '@trpc/client';
import type { Observer } from '@trpc/server/observable';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { leaveForSignIn } from '../../routing/session-end';
import { TokenService } from './token-service';
import { refreshLink } from './trpc-refreshlink';

vi.mock('../../routing/session-end', () => ({ leaveForSignIn: vi.fn() }));

// NET-1 (REVIEW10.md): a renewal retires the session the other tabs' tokens point to, so the tab
// that renewed sends the new token to the others. Each TokenService below stands for one tab.

const NOW = Math.floor(Date.now() / 1000);

/** Replaces the real channel, which is asynchronous and reaches spec files in other worker threads. */
class FakeChannel {
  public static open: FakeChannel[] = [];
  public static sent: unknown[] = [];
  public onmessage: ((event: { data: unknown }) => void) | null = null;

  constructor(public readonly name: string) {
    FakeChannel.open.push(this);
  }

  public postMessage(data: unknown): void {
    FakeChannel.sent.push(data);
    for (const other of FakeChannel.open) {
      if (other !== this && other.name === this.name) other.onmessage?.({ data });
    }
  }

  public close(): void {
    FakeChannel.open = FakeChannel.open.filter((channel) => channel !== this);
  }
}

describe('sharing the access token between tabs (NET-1)', () => {
  const originalFetch = globalThis.fetch;
  let tabs: TokenService[];

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    tabs = [];
    vi.stubGlobal('BroadcastChannel', FakeChannel);
  });

  afterEach(() => {
    tabs.forEach((tab) => tab.ngOnDestroy());
    expect(FakeChannel.open).toEqual([]);
    FakeChannel.sent = [];
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    globalThis.fetch = originalFetch;
    localStorage.clear();
  });

  function openTab(token: string | null): TokenService {
    const tab = new TokenService();
    tabs.push(tab);
    // Opened without telling the others, so each test decides what is sent.
    (tab as any).authToken = token;
    return tab;
  }

  it('gives a new token to another tab of the same account, after a renewal and after a sign-in', () => {
    const [a, b] = [openTab(tokenFor('u1', 0)), openTab(tokenFor('u1', 0))];

    a.setAuthToken(tokenFor('u1', 10));
    expect(b.getAuthToken()).toBe(tokenFor('u1', 10));

    b.set({ auth_token: tokenFor('u1', 20) });
    expect(a.getAuthToken()).toBe(tokenFor('u1', 20));

    // One message per new token: the tab that received it does not send it again.
    expect(FakeChannel.sent).toHaveLength(2);
  });

  it('takes a token issued in the same second, such as from two tabs opened at once', () => {
    const [a, b] = [openTab(null), openTab(tokenFor('u1', 0))];
    const sameSecond = tokenFor('u1', 0, 't1', 1801);

    a.setAuthToken(sameSecond);

    expect(b.getAuthToken()).toBe(sameSecond);
  });

  it('writes the token to no browser storage', () => {
    const [a] = [openTab(tokenFor('u1', 0)), openTab(tokenFor('u1', 0))];

    a.setAuthToken(tokenFor('u1', 10));

    const stored = [...Object.values({ ...localStorage }), ...Object.values({ ...sessionStorage })];
    expect(stored.join()).not.toContain('signature');
  });

  it('ignores a token for another user, and for the same user id in another workspace', () => {
    const [a, b] = [openTab(null), openTab(tokenFor('u1', 0))];

    a.setAuthToken(tokenFor('u2', 10));
    a.setAuthToken(tokenFor('u1', 10, 't2'));

    expect(b.getAuthToken()).toBe(tokenFor('u1', 0));
  });

  it('keeps a signed-out tab signed out', () => {
    const [a, neverSignedIn, signedOut] = [openTab(null), openTab(null), openTab(tokenFor('u1', 0))];
    signedOut.clearAll();

    a.setAuthToken(tokenFor('u1', 10));

    expect(neverSignedIn.getAuthToken()).toBeNull();
    expect(signedOut.getAuthToken()).toBeNull();
  });

  it('neither sends nor takes a token while a sign-out is unfinished', () => {
    const [a, b] = [openTab(tokenFor('u1', 0)), openTab(tokenFor('u1', 0))];
    a.markSignOutPending();

    a.setAuthToken(tokenFor('u1', 10));
    expect(FakeChannel.sent).toEqual([]);

    FakeChannel.open[0]?.postMessage(tokenFor('u1', 20));
    expect(b.getAuthToken()).toBe(tokenFor('u1', 0));
  });

  it('does not replace a newer token with an older one, or with something that is not a token', () => {
    const [a, b] = [openTab(null), openTab(tokenFor('u1', 50))];

    a.setAuthToken(tokenFor('u1', 10));
    for (const data of [null, 42, { token: 'x' }, 'not-a-token']) FakeChannel.open[0]?.postMessage(data);

    expect(b.getAuthToken()).toBe(tokenFor('u1', 50));
  });

  it.each([
    ['is missing', undefined],
    [
      'cannot be opened',
      class {
        constructor() {
          throw new Error('blocked');
        }
      },
    ],
    [
      'refuses to send',
      class {
        public close = vi.fn();
        public postMessage(): void {
          throw new Error('closed');
        }
      },
    ],
  ])('each tab keeps its own token where BroadcastChannel %s', (_case, channel) => {
    vi.stubGlobal('BroadcastChannel', channel);
    const [a, b] = [openTab(tokenFor('u1', 0)), openTab(tokenFor('u1', 0))];

    a.setAuthToken(tokenFor('u1', 10));

    expect(a.getAuthToken()).toBe(tokenFor('u1', 10));
    expect(b.getAuthToken()).toBe(tokenFor('u1', 0));
  });

  describe('when the server refuses a call with UNAUTHORIZED', () => {
    const router = { url: '/people' } as any;

    it('retries with a token received meanwhile, without renewing', async () => {
      const [a, b] = [openTab(tokenFor('u1', 0)), openTab(tokenFor('u1', 0))];
      const fetchSpy = renewWith(tokenFor('u1', 99));
      const used: (string | null)[] = [];
      const next = answers(b, used, [() => a.setAuthToken(tokenFor('u1', 10)), 'ok']);

      await expect(run(b, router, next)).resolves.toBe('result');

      expect(used).toEqual([tokenFor('u1', 0), tokenFor('u1', 10)]);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('renews when the received token is refused too, instead of signing the user out', async () => {
      const [a, b] = [openTab(tokenFor('u1', 0)), openTab(tokenFor('u1', 0))];
      const fetchSpy = renewWith(tokenFor('u1', 99));
      const used: (string | null)[] = [];
      const next = answers(b, used, [() => a.setAuthToken(tokenFor('u1', 10)), () => undefined, 'ok']);

      await expect(run(b, router, next)).resolves.toBe('result');

      expect(used).toEqual([tokenFor('u1', 0), tokenFor('u1', 10), tokenFor('u1', 99)]);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      // The other tab gets the renewed token.
      expect(a.getAuthToken()).toBe(tokenFor('u1', 99));
    });

    it('gives up after one renewal when the renewed token is refused as well', async () => {
      const b = openTab(tokenFor('u1', 0));
      const fetchSpy = renewWith(tokenFor('u1', 99));
      const used: (string | null)[] = [];

      await expect(run(b, router, answers(b, used, [() => undefined, () => undefined]))).rejects.toBeInstanceOf(
        TRPCClientError,
      );

      expect(used).toHaveLength(2);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it('still leaves when another account signed in from this browser', async () => {
      const [a, b] = [openTab(null), openTab(tokenFor('u1', 0))];
      renewWith(tokenFor('u2', 99));
      const next = answers(b, [], [() => a.set({ auth_token: tokenFor('u2', 10) })]);

      await expect(run(b, router, next)).rejects.toBeInstanceOf(TRPCClientError);

      expect(next).toHaveBeenCalledTimes(1);
      expect(b.getAuthToken()).toBeNull();
      expect(leaveForSignIn).toHaveBeenCalledWith('expired');
    });
  });

  describe('when a newer token arrives while this tab is renewing', () => {
    const router = { url: '/people' } as any;

    it('keeps the newer one if its own renewal returns an older token', async () => {
      const [a, b] = [openTab(null), openTab(tokenFor('u1', 0, 't1', -60))];
      renewWith(tokenFor('u1', 10), () => a.setAuthToken(tokenFor('u1', 20)));

      await expect(run(b, router, answers(b, [], ['ok']))).resolves.toBe('result');

      expect(b.getAuthToken()).toBe(tokenFor('u1', 20));
    });

    it('uses it if its own renewal fails', async () => {
      const [a, b] = [openTab(null), openTab(tokenFor('u1', 0, 't1', -60))];
      globalThis.fetch = vi.fn().mockImplementation((): Promise<never> => {
        a.setAuthToken(tokenFor('u1', 20));
        return Promise.reject(new TypeError('Failed to fetch'));
      }) as typeof fetch;

      await expect(run(b, router, answers(b, [], ['ok']))).resolves.toBe('result');

      expect(b.getAuthToken()).toBe(tokenFor('u1', 20));
    });
  });
});

/** A token issued `issuedAfter` seconds after NOW, as the server would sign it. */
function tokenFor(user_id: string, issuedAfter: number, tenant_id = 't1', expiresIn = 1800): string {
  return `header.${btoa(JSON.stringify({ user_id, tenant_id, iat: NOW + issuedAfter, exp: NOW + expiresIn }))}.signature`;
}

function renewWith(auth_token: string, beforeAnswer?: () => void): ReturnType<typeof vi.fn> {
  const spy = vi.fn().mockImplementation(async () => {
    beforeAnswer?.();
    return {
      ok: true,
      status: 200,
      headers: new Headers({ 'Content-Type': 'application/json' }),
      json: async () => ({ result: { data: { json: { auth_token } } } }),
    };
  });
  globalThis.fetch = spy as typeof fetch;
  return spy;
}

/** One entry per attempt: 'ok' succeeds; a function runs and the attempt is then refused with a 401. */
function answers(tab: TokenService, used: (string | null)[], script: ('ok' | (() => void))[]) {
  let attempt = 0;
  return vi.fn().mockImplementation(() => ({
    subscribe: (observer: Observer<any, any>) => {
      used.push(tab.getAuthToken());
      const step = script[attempt++];
      if (typeof step === 'function') {
        step();
        observer.error(
          TRPCClientError.from({
            error: { message: 'UNAUTHORIZED', code: -32001, data: { code: 'UNAUTHORIZED', httpStatus: 401 } },
          } as any),
        );
      } else {
        observer.next('result');
        observer.complete();
      }
      return { unsubscribe: vi.fn() };
    },
  }));
}

function run(tab: TokenService, router: any, next: any): Promise<unknown> {
  const op: Operation = {
    id: 1,
    type: 'query',
    path: 'persons.getAll',
    input: {},
    context: {},
    signal: new AbortController().signal,
  };
  const link: any = refreshLink(tab, router)({} as any);
  return new Promise((resolve, reject) => {
    link({ op, next }).subscribe({ next: resolve, error: reject });
  });
}
