import { TRPCClientError } from '@trpc/client';
import type { Operation } from '@trpc/client';
import type { Observer } from '@trpc/server/observable';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { leaveForSignIn } from '../../routing/session-end';
import { registerSessionDiscard } from '../error.service';
import { refreshLink } from './trpc-refreshlink';

vi.mock('../../routing/session-end', () => ({ leaveForSignIn: vi.fn() }));

// A FORBIDDEN answer means "signed in but not allowed". It must not be mistaken for a dead session:
// no token renewal, no retry, no sign-out. The UNAUTHORIZED path is the control.

const validToken = makeToken(Math.floor(Date.now() / 1000) + 3600);
const freshToken = makeToken(Math.floor(Date.now() / 1000) + 7200);

describe('trpc-refreshlink: FORBIDDEN versus UNAUTHORIZED', () => {
  let tokenSvc: any;
  let router: any;
  let renewCalls: number;
  let discardSpy: ReturnType<typeof vi.fn>;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    renewCalls = 0;
    discardSpy = vi.fn();
    registerSessionDiscard(discardSpy);
    tokenSvc = {
      getAuthToken: vi.fn().mockReturnValue(validToken),
      setAuthToken: vi.fn(),
      clearAll: vi.fn(),
    };
    router = { url: '/persons/1' };
    globalThis.fetch = vi.fn().mockImplementation(async () => {
      renewCalls++;
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'Content-Type': 'application/json' }),
        json: async () => ({ result: { data: { json: { auth_token: freshToken } } } }),
      };
    }) as any;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    registerSessionDiscard(() => undefined);
    vi.restoreAllMocks();
  });

  it('passes a FORBIDDEN error through: no renewal, one attempt, session untouched', async () => {
    const forbidden = trpcError('FORBIDDEN', 403);
    const next = errorNext(forbidden);
    const link = refreshLink(tokenSvc, router)({} as any);

    await expect(runLink(link, makeOp('persons.delete'), next)).rejects.toBe(forbidden);

    expect(renewCalls).toBe(0);
    expect(next).toHaveBeenCalledTimes(1);
    expect(tokenSvc.setAuthToken).not.toHaveBeenCalled();
    expect(tokenSvc.clearAll).not.toHaveBeenCalled();
    expect(discardSpy).not.toHaveBeenCalled();
    expect(leaveForSignIn).not.toHaveBeenCalled();
  });

  it('control: an UNAUTHORIZED error renews the token once and retries the call once', async () => {
    let attempts = 0;
    const next = vi.fn().mockImplementation(() => ({
      subscribe: (observer: Observer<any, any>) => {
        attempts++;
        if (attempts === 1) observer.error(trpcError('UNAUTHORIZED', 401) as any);
        else {
          observer.next('ok');
          observer.complete();
        }
        return { unsubscribe: vi.fn() };
      },
    }));
    const link = refreshLink(tokenSvc, router)({} as any);

    await expect(runLink(link, makeOp('persons.delete'), next)).resolves.toBe('ok');

    expect(renewCalls).toBe(1);
    expect(next).toHaveBeenCalledTimes(2);
    expect(tokenSvc.setAuthToken).toHaveBeenCalledWith(freshToken);
    expect(discardSpy).not.toHaveBeenCalled();
  });
});

function trpcError(code: string, httpStatus: number): TRPCClientError<any> {
  return TRPCClientError.from({ error: { message: code, code: -32001, data: { code, httpStatus } } } as any);
}

function makeToken(exp: number): string {
  return 'header.' + btoa(JSON.stringify({ exp })) + '.signature';
}

function makeOp(path: string): Operation {
  return { id: 1, type: 'mutation', path, input: {}, context: {}, signal: new AbortController().signal };
}

function runLink(link: any, op: Operation, next: any): Promise<unknown> {
  return new Promise((resolve, reject) => {
    link({ op, next }).subscribe({ next: resolve, error: reject });
  });
}

function errorNext(err: unknown) {
  return vi.fn().mockReturnValue({
    subscribe: (observer: Observer<any, any>) => {
      observer.error(err as any);
      return { unsubscribe: vi.fn() };
    },
  });
}
