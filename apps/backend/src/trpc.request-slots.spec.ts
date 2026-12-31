import { fastifyTRPCPlugin } from '@trpc/server/adapters/fastify';
import type { FastifyInstance } from 'fastify';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from './app/lib/base.repo';
import {
  MAX_REQUEST_WAIT_MS,
  MAX_WAITING_REQUESTS,
  REQUESTS_AT_ONCE,
  withoutRequestSlot,
} from './app/lib/request-slots';
import { logger } from './app/logger';
import { authProcedure, router } from './trpc';

/**
 * One workspace runs four signed-in calls at a time and the next ones wait, so that its slow lists do
 * not hold every database connection while other workspaces wait (A-4).
 */
const LARGE = '101';
const OTHER = '202';

/** Calls that have started and not ended, by name. */
const running = new Map<string, { end: () => void; fail: (err: Error) => void }>();
const started: string[] = [];

/** Runs until the test ends it. */
const untilEnded = (name: string): Promise<string> =>
  new Promise((resolve, reject) => {
    started.push(name);
    running.set(name, { end: () => resolve(name), fail: reject });
  });

const nameInput = (value: unknown): string => String(value);
const testRouter = router({
  quick: authProcedure.query(() => 'done'),
  slow: authProcedure.input(nameInput).query(({ input }) => untilEnded(input)),
  slowSave: authProcedure.input(nameInput).mutation(({ input }) => untilEnded(input)),
  outside: authProcedure.input(nameInput).query(async ({ input }) => {
    await withoutRequestSlot(() => untilEnded(`${input}: outside`));
    return untilEnded(`${input}: after`);
  }),
  nested: authProcedure.query(({ ctx }) => callerOf(ctx.auth.tenant_id).quick()),
});

const contextOf = (tenant_id: string) => ({ auth: { tenant_id, user_id: `7${tenant_id}`, session_id: 's' } }) as never;
function callerOf(tenantId: string): ReturnType<typeof testRouter.createCaller> {
  return testRouter.createCaller(contextOf(tenantId));
}

const end = (name: string): void => {
  running.get(name)?.end();
  running.delete(name);
};
/** Lets everything that can go on do so. Only `setTimeout` is replaced, so this does not wait for time to pass. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
};
const names = (prefix: string, count: number): string[] => Array.from({ length: count }, (_, i) => `${prefix}${i + 1}`);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  // The user and the session of every call exist.
  const found = (row: unknown) => {
    const query = { select: () => query, where: () => query, executeTakeFirst: () => Promise.resolve(row) };
    return query;
  };
  vi.spyOn(BaseRepository, 'dbInstance', 'get').mockReturnValue({
    selectFrom: (table: string) =>
      found(
        table === 'sessions' ? { id: '1', expires_at: null } : { role: 'owner', verified: true, campaign_id: null },
      ),
  } as never);
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});

afterEach(async () => {
  // Ends what a failed test left, so that the next one starts with free places.
  while (running.size > 0) {
    for (const name of [...running.keys()]) end(name);
    await settle();
  }
  started.length = 0;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('calls of one workspace that arrive together', () => {
  it('run four at a time, in order, while another workspace is served at once', async () => {
    const waiting = names('call ', REQUESTS_AT_ONCE + 2);
    const answers = waiting.map((name) => callerOf(LARGE).slow(name));
    await settle();
    expect(REQUESTS_AT_ONCE).toBe(4);
    expect(started).toEqual(waiting.slice(0, REQUESTS_AT_ONCE));

    await expect(callerOf(OTHER).quick()).resolves.toBe('done');

    end('call 2');
    await settle();
    expect(started).toEqual(waiting.slice(0, REQUESTS_AT_ONCE + 1));
    for (const name of waiting) {
      end(name);
      await settle();
    }
    await expect(Promise.all(answers)).resolves.toEqual(waiting);
  });

  it('are changes and queries together', async () => {
    const saves = names('save ', REQUESTS_AT_ONCE).map((name) => callerOf(LARGE).slowSave(name));
    await settle();
    let answered = false;
    const query = callerOf(LARGE)
      .quick()
      .then(() => (answered = true));
    await settle();
    expect(answered).toBe(false);
    for (const name of names('save ', REQUESTS_AT_ONCE)) end(name);
    await Promise.all([...saves, query]);
    expect(answered).toBe(true);
  });

  it('all succeed when they are quick, however many a page sends', async () => {
    const answers = await Promise.all(names('', 60).map(() => callerOf(LARGE).quick()));
    expect(answers).toHaveLength(60);
  });

  it('leave their place when they fail', async () => {
    const failing = names('fails ', REQUESTS_AT_ONCE).map((name) => callerOf(LARGE).slow(name));
    await settle();
    for (const call of running.values()) call.fail(new Error('query failed'));
    running.clear();
    const results = await Promise.allSettled(failing);
    expect(results.map((result) => result.status)).toEqual(Array(REQUESTS_AT_ONCE).fill('rejected'));
    await expect(callerOf(LARGE).quick()).resolves.toBe('done');
  });
});

describe('a call that finds no place', () => {
  const fill = async (): Promise<Promise<string>[]> => {
    const calls = names('busy ', REQUESTS_AT_ONCE).map((name) => callerOf(LARGE).slow(name));
    await settle();
    return calls;
  };

  it('is told to try again after 15 seconds, without having run', async () => {
    const busy = await fill();
    let refusal: unknown;
    const late = callerOf(LARGE)
      .slowSave('late')
      .catch((err: unknown) => (refusal = err));
    await settle();
    await vi.advanceTimersByTimeAsync(MAX_REQUEST_WAIT_MS - 1);
    await settle();
    expect(refusal).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await late;
    expect(refusal).toMatchObject({ code: 'TOO_MANY_REQUESTS', message: expect.stringMatching(/try again/i) });
    expect(started).not.toContain('late');
    for (const name of names('busy ', REQUESTS_AT_ONCE)) end(name);
    await Promise.all(busy);
  });

  it('is refused at once when 200 others wait already, and those are still served', async () => {
    const busy = await fill();
    const waiting = names('', MAX_WAITING_REQUESTS).map(() => callerOf(LARGE).quick());
    await settle();
    await expect(callerOf(LARGE).quick()).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    await expect(callerOf(OTHER).quick()).resolves.toBe('done');
    for (const name of names('busy ', REQUESTS_AT_ONCE)) end(name);
    await expect(Promise.all(waiting)).resolves.toHaveLength(MAX_WAITING_REQUESTS);
    await Promise.all(busy);
  });
});

describe('a call that has a place', () => {
  it('can make another call of the same workspace while all places are taken', async () => {
    const busy = names('busy ', REQUESTS_AT_ONCE - 1).map((name) => callerOf(LARGE).slow(name));
    await settle();
    await expect(callerOf(LARGE).nested()).resolves.toBe('done');
    for (const name of names('busy ', REQUESTS_AT_ONCE - 1)) end(name);
    await Promise.all(busy);
  });

  it('lends it out while it waits for an outside service, and then goes on without waiting', async () => {
    const outside = names('check ', REQUESTS_AT_ONCE).map((name) => callerOf(LARGE).outside(name));
    await settle();
    expect(started).toHaveLength(REQUESTS_AT_ONCE);
    const busy = names('busy ', REQUESTS_AT_ONCE).map((name) => callerOf(LARGE).slow(name));
    await settle();
    expect(started).toHaveLength(2 * REQUESTS_AT_ONCE);

    for (const name of names('check ', REQUESTS_AT_ONCE)) end(`${name}: outside`);
    await settle();
    expect(started).toEqual(expect.arrayContaining(names('check ', REQUESTS_AT_ONCE).map((name) => `${name}: after`)));

    // Eight places are in use now. The next call starts when fewer than four are.
    let answered = false;
    const next = callerOf(LARGE)
      .quick()
      .then(() => (answered = true));
    for (const name of names('busy ', REQUESTS_AT_ONCE)) end(name);
    await settle();
    expect(answered).toBe(false);
    end('check 1: after');
    await next;
    for (const name of names('check ', REQUESTS_AT_ONCE)) end(`${name}: after`);
    await Promise.all([...outside, ...busy]);
  });
});

describe('over HTTP', () => {
  let app: FastifyInstance;
  let address: string;
  let received = 0;

  beforeEach(async () => {
    received = 0;
    app = Fastify();
    await app.register(fastifyTRPCPlugin, {
      prefix: '/',
      trpcOptions: {
        router: testRouter,
        createContext: () => {
          received++;
          return contextOf(LARGE);
        },
      },
    });
    address = await app.listen({ port: 0, host: '127.0.0.1' });
  });
  afterEach(async () => {
    vi.useRealTimers();
    app.server.closeAllConnections();
    await app.close();
  });

  /** The server has `count` calls, and each one runs or waits. */
  const arrived = async (count: number): Promise<void> => {
    await vi.waitFor(() => expect(received).toBe(count));
    await settle();
  };
  const slowUrl = (name: string): string =>
    `${address}/slow?input=${encodeURIComponent(JSON.stringify({ json: name }))}`;

  it('a caller that goes away while it waits is taken out of the line and does not run', async () => {
    const busy = names('busy ', REQUESTS_AT_ONCE).map((name) => fetch(slowUrl(name)));
    await vi.waitFor(() => expect(started).toHaveLength(REQUESTS_AT_ONCE));
    const warn = vi.mocked(logger.warn);

    const leaving = new AbortController();
    const gone = fetch(slowUrl('gone'), { signal: leaving.signal }).catch(() => 'aborted');
    const waits = fetch(slowUrl('waits'));
    await arrived(REQUESTS_AT_ONCE + 2);
    leaving.abort();
    await expect(gone).resolves.toBe('aborted');
    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith(expect.objectContaining({ code: 'CLIENT_CLOSED_REQUEST' }), 'tRPC Error'),
    );

    end('busy 1');
    await vi.waitFor(() => expect(started).toContain('waits'));
    expect(started).not.toContain('gone');
    end('waits');
    for (const name of names('busy ', REQUESTS_AT_ONCE)) end(name);
    expect((await waits).status).toBe(200);
    await Promise.all(busy);
  });

  it('a caller that goes away while its call runs keeps the place until the call has ended', async () => {
    const leaving = new AbortController();
    const gone = fetch(slowUrl('gone'), { signal: leaving.signal }).catch(() => 'aborted');
    const busy = names('busy ', REQUESTS_AT_ONCE - 1).map((name) => fetch(slowUrl(name)));
    await vi.waitFor(() => expect(started).toHaveLength(REQUESTS_AT_ONCE));
    leaving.abort();
    await expect(gone).resolves.toBe('aborted');
    const waits = fetch(slowUrl('waits'));
    await arrived(REQUESTS_AT_ONCE + 1);
    expect(started).not.toContain('waits');
    end('gone');
    await vi.waitFor(() => expect(started).toContain('waits'));
    end('waits');
    for (const name of names('busy ', REQUESTS_AT_ONCE - 1)) end(name);
    expect((await waits).status).toBe(200);
    await Promise.all(busy);
  });
});
