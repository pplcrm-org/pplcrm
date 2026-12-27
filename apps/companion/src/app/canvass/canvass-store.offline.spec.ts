import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CompanionHousehold, CompanionOpAck, CompanionTurfPayload } from '@common/companion';

import { CompanionSessionService } from '../gate/companion-api';
import { REQUEST_TIMEOUT_MS, RESULTS_TIMEOUT_MS } from '../offline/request';
import { TURF_COPY_MAX_AGE_MS } from '../offline/turf-copy';
import { CanvassStore } from './canvass-store';

/**
 * What stays on the phone, for how long, and what is sent from it. A "reload" here is a new store
 * and a new session service over the same localStorage, which is what a page reload leaves behind.
 */

const TOKEN = 'link-one';
const OTHER_TOKEN = 'link-two';
const TURF = '4';
const COPY_KEY = 'pc-canvass-turf';
const QUEUE_KEY = 'pc-canvass-queue';
const TAB_KEY = 'pc-canvass-tab';
const START = new Date('2026-06-01T09:00:00Z');
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const FIRST_RETRY_MS = 5_000;

function door(id: string, over: Partial<CompanionHousehold> = {}): CompanionHousehold {
  return {
    id,
    walk_order: Number(id),
    address: `${id} Alder St`,
    street: 'Alder St',
    street_num: id,
    apt: null,
    lat: null,
    lng: null,
    dnc: false,
    yard_sign: null,
    door_outcome: null,
    hh_survey: null,
    last_knock: null,
    people: [],
    ...over,
  };
}

function turf(over: Partial<CompanionTurfPayload> = {}): CompanionTurfPayload {
  return {
    campaign_name: 'Vote Rivera',
    turf_id: TURF,
    turf_name: 'Turf 4',
    canvasser_name: 'Jordan Rivera',
    script: '',
    issues: [],
    expires_at: null,
    households: [door('10'), door('11')],
    segment_claims: [
      { street_key: 'alder st', street: 'Alder St', canvasser_name: 'Sam Osei', claimed_at: '', mine: false },
    ],
    ...over,
  };
}

function json(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) } as unknown as Response;
}

/** The server: saves each result id once, like the real ledger, and can be made to fail. */
class Server {
  public readonly posts: string[][] = [];
  public readonly saved: string[] = [];
  public payload = turf();
  /** 'down' = no connection, 'hang' = never answers, a number = that status. */
  public state: 'up' | 'down' | 'hang' | number = 'up';
  public results: 'up' | 'down' | 'lose-answer' | number = 'up';
  public gets = 0;

  public readonly fetch = vi.fn((url: string, init?: RequestInit): Promise<Response> => {
    if (this.state === 'down') return Promise.reject(new TypeError('no connection'));
    if (this.state === 'hang') return new Promise(() => undefined);
    if (url.endsWith('/results')) return this.receive(String(init?.body));
    if (init?.method !== 'POST') this.gets++;
    if (typeof this.state === 'number') return Promise.resolve(json({ error: 'No.' }, this.state));
    return Promise.resolve(json(init?.method === 'POST' ? { ok: true } : this.payload));
  });

  private receive(body: string): Promise<Response> {
    const ids = (JSON.parse(body) as { ops: { op_id: string }[] }).ops.map((o) => o.op_id);
    this.posts.push(ids);
    if (this.results === 'down') return Promise.reject(new TypeError('no connection'));
    if (typeof this.results === 'number') return Promise.resolve(json({ error: 'No.' }, this.results));
    const acks = ids.map((op_id): CompanionOpAck => {
      const status = this.saved.includes(op_id) ? 'duplicate' : 'applied';
      if (status === 'applied') this.saved.push(op_id);
      return { op_id, status };
    });
    return this.results === 'lose-answer'
      ? Promise.reject(new TypeError('connection lost'))
      : Promise.resolve(json({ acks }));
  }
}

describe('canvassing with no signal', () => {
  let server: Server;
  let store: CanvassStore;

  const settle = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0);
  const stored = (key: string): string | null => localStorage.getItem(key);
  const queuedIds = (): string[] =>
    (JSON.parse(stored(QUEUE_KEY) ?? '[]') as { op: { op_id: string } }[]).map((e) => e.op.op_id);

  function openApp(): void {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [CanvassStore] });
    store = TestBed.inject(CanvassStore);
  }

  function signIn(token = 'session-one'): void {
    TestBed.inject(CompanionSessionService).saveSession(token, new Date(Date.now() + 30 * DAY).toISOString());
  }

  /** The page reloads with no connection: the gate asks first, then the page loads the turf. */
  async function reloadOffline(token: string | null = TOKEN): Promise<boolean> {
    server.state = 'down';
    openApp();
    if (!store.canOpenOffline(token, null)) return false;
    await (token ? store.load(token) : store.bootstrapFromSession());
    return store.payload() != null;
  }

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
    localStorage.clear();
    server = new Server();
    vi.stubGlobal('fetch', server.fetch);
    openApp();
    signIn();
    await store.load(TOKEN);
    await settle();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    localStorage.clear();
  });

  describe('reload', () => {
    it('opens the stored turf, with a result recorded before the reload still showing', async () => {
      server.state = 'down';
      store.doorOutcome('10', 'refused');
      await settle();

      expect(await reloadOffline()).toBe(true);

      expect(store.online()).toBe(false);
      expect(store.queue()).toHaveLength(1);
      expect(store.householdById('10')?.door_outcome).toBe('refused');
      expect(store.lastRefreshedAt()).toEqual(START);
    });

    it('also opens on /canvass, straight into the list once the shift has started', async () => {
      store.startShift();
      expect(await reloadOffline(null)).toBe(true);
      expect(store.view()).toEqual({ kind: 'list' });
    });

    it('shows a result the server already accepted, although it has left the queue', async () => {
      store.doorOutcome('10', 'refused');
      await settle();
      expect(store.queue()).toHaveLength(0);

      await reloadOffline();

      expect(store.householdById('10')?.door_outcome).toBe('refused');
    });

    it('falls back to the stored turf when the server fails after the gate opened', async () => {
      server.state = 503;
      openApp();
      await store.load(TOKEN);
      expect(store.payload()?.turf_id).toBe(TURF);
    });

    it('sends the waiting results and updates the turf when the signal returns', async () => {
      server.state = 'down';
      store.doorOutcome('10', 'refused');
      await reloadOffline();
      server.state = 'up';

      await vi.advanceTimersByTimeAsync(FIRST_RETRY_MS);

      expect(server.saved).toHaveLength(1);
      expect(store.queue()).toHaveLength(0);
      expect(store.online()).toBe(true);
    });
  });

  describe('the stored turf', () => {
    it('is one copy, without the other volunteers’ names from the street list', async () => {
      server.payload = turf({ turf_id: '9', households: [door('90')] });
      await store.switchTurf('9');

      const copies = Object.keys(localStorage).filter((key) => stored(key)?.includes('Alder St'));
      expect(copies).toEqual([COPY_KEY]);
      expect(stored(COPY_KEY)).toContain('90 Alder St');
      expect(stored(COPY_KEY)).not.toContain('11 Alder St');
      expect(stored(COPY_KEY)).not.toContain('Sam Osei');
      expect(stored(COPY_KEY)).not.toContain('session-one');
    });

    it('opens just under 24 hours after the last sync, and not at 24 hours', async () => {
      vi.setSystemTime(START.getTime() + TURF_COPY_MAX_AGE_MS - 1);
      expect(await reloadOffline()).toBe(true);

      vi.setSystemTime(START.getTime() + TURF_COPY_MAX_AGE_MS);
      expect(await reloadOffline()).toBe(false);
      expect(stored(COPY_KEY)).toBeNull();
    });

    it('does not open when the phone clock was set back', async () => {
      vi.setSystemTime(START.getTime() - MINUTE);
      expect(await reloadOffline()).toBe(false);
    });

    it('closes a turf left open on the screen for 24 hours with no signal', async () => {
      server.state = 'down';
      await vi.advanceTimersByTimeAsync(TURF_COPY_MAX_AGE_MS + MINUTE);
      expect(store.payload()).toBeNull();
      expect(store.loadError()).toContain('more than 24 hours old');
      expect(stored(COPY_KEY)).toBeNull();
    });

    it('does not open through another link, or for another session', async () => {
      expect(await reloadOffline(OTHER_TOKEN)).toBe(false);
      expect(stored(COPY_KEY)).not.toBeNull();

      openApp();
      signIn('session-two');
      expect(stored(COPY_KEY)).toBeNull();
      expect(await reloadOffline()).toBe(false);
    });

    it('does not open after the assignment ended', async () => {
      server.payload = turf({ expires_at: new Date(START.getTime() + MINUTE).toISOString() });
      await store.refresh();
      vi.setSystemTime(START.getTime() + MINUTE);
      expect(await reloadOffline()).toBe(false);
    });

    it('ignores a damaged copy', async () => {
      localStorage.setItem(COPY_KEY, '{"v":1');
      expect(await reloadOffline()).toBe(false);
      expect(stored(COPY_KEY)).toBeNull();
    });
  });

  describe('deleting the stored turf keeps the unsent results', () => {
    let waiting: string[];

    beforeEach(async () => {
      server.results = 'down';
      store.doorOutcome('10', 'refused');
      await settle();
      waiting = queuedIds();
      expect(waiting).toHaveLength(1);
      expect(stored(COPY_KEY)).not.toBeNull();
    });

    function expectOnlyResultsLeft(): void {
      expect(stored(COPY_KEY)).toBeNull();
      expect(queuedIds()).toEqual(waiting);
    }

    it('when the shift ends, at once, even if the server never answers', async () => {
      server.state = 'hang';
      const ending = store.endShift();
      expectOnlyResultsLeft();
      expect(stored('pc-companion-session')).toBeNull();
      expect(store.payload()).toBeNull();
      await vi.advanceTimersByTimeAsync(MINUTE);
      await ending;
      expectOnlyResultsLeft();
    });

    it.each([401, 403])('when the server refuses the session (%i)', async (status) => {
      server.state = status;
      await store.refresh(true);
      expect(store.sessionExpired()).toBe(true);
      expectOnlyResultsLeft();
    });

    it.each([404, 410])('when the volunteer is taken off the turf (%i)', async (status) => {
      server.state = status;
      await store.refresh(true);
      expect(store.payload()).toBeNull();
      expect(store.loadError()).toContain('not on this assignment any more');
      expectOnlyResultsLeft();
    });

    it('when a saved session has expired by the next visit', () => {
      vi.setSystemTime(START.getTime() + 31 * DAY);
      openApp();
      TestBed.inject(CompanionSessionService);
      expectOnlyResultsLeft();
    });

    it('and a refresh that was on its way cannot bring the turf back', async () => {
      let answer: (res: Response) => void = () => undefined;
      server.fetch.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
      const refreshing = store.refresh(true);
      const ending = store.endShift();
      answer(json(turf()));
      await Promise.all([refreshing, ending]);
      expect(store.payload()).toBeNull();
      expectOnlyResultsLeft();
    });

    it('and they are sent after the same volunteer signs in again', async () => {
      await store.endShift();
      server.results = 'up';
      openApp();
      signIn('session-two');
      await store.load(TOKEN);
      await settle();
      expect(server.saved).toEqual(waiting);
      expect(queuedIds()).toEqual([]);
    });

    it('and another volunteer on the phone neither sees nor sends them', async () => {
      await store.endShift();
      server.results = 'up';
      server.payload = turf({ canvasser_name: 'Dana Whitfield' });
      openApp();
      signIn('session-two');
      const sentBefore = server.posts.length;
      await store.load(OTHER_TOKEN);
      await settle();

      expect(server.posts).toHaveLength(sentBefore);
      expect(store.queue()).toHaveLength(0);
      expect(store.othersWaiting()).toBe(1);
      expect(store.householdById('10')?.door_outcome).toBeNull();

      // Their own work does not overwrite what the first volunteer left.
      store.doorOutcome('11', 'no_answer');
      await settle();
      expect(queuedIds()).toEqual(waiting);
    });
  });

  describe('never saved twice', () => {
    it('sends a result again with the same id when the answer was lost', async () => {
      server.results = 'lose-answer';
      store.doorOutcome('10', 'refused');
      await settle();
      expect(store.queue()).toHaveLength(1);

      server.results = 'up';
      await vi.advanceTimersByTimeAsync(FIRST_RETRY_MS);

      expect(server.posts).toHaveLength(2);
      expect(server.posts[1]).toEqual(server.posts[0]);
      expect(server.saved).toHaveLength(1);
      expect(store.queue()).toHaveLength(0);
    });

    it('holds a result older than the server’s memory of saved results, and says why', async () => {
      server.results = 'lose-answer';
      store.doorOutcome('10', 'refused');
      await settle();
      const before = server.posts.length;
      server.results = 'up';

      vi.setSystemTime(START.getTime() + 51 * DAY);
      openApp();
      signIn('session-two');
      await store.load(TOKEN);
      await settle();

      expect(server.posts).toHaveLength(before);
      expect(store.blocked()).toMatchObject([{ retryable: false, reason: expect.stringContaining('50 days') }]);
    });
  });

  describe('retries', () => {
    const recordAndCount = async (): Promise<() => number> => {
      store.doorOutcome('10', 'refused');
      await settle();
      return () => server.posts.length;
    };

    it.each(['down', 408, 429, 500, 503] as const)(
      'tries again, further apart each time, after %s',
      async (failure) => {
        server.results = failure;
        const posts = await recordAndCount();
        expect(posts()).toBe(1);
        for (const [wait, total] of [
          [5_000, 2],
          [15_000, 3],
          [30_000, 4],
          [60_000, 5],
        ] as const) {
          await vi.advanceTimersByTimeAsync(wait - 1);
          expect(posts()).toBe(total - 1);
          await vi.advanceTimersByTimeAsync(1);
          expect(posts()).toBe(total);
        }
        expect(store.queue()).toHaveLength(1);
      },
    );

    it.each([400, 404, 409, 422])('does not try again after %i; it holds the result instead', async (status) => {
      server.results = status;
      const posts = await recordAndCount();
      await vi.advanceTimersByTimeAsync(10 * MINUTE);
      expect(posts()).toBe(1);
      expect(store.queue()).toHaveLength(0);
      expect(store.blocked()).toHaveLength(1);
    });

    it('stops waiting for an answer that never comes, although the browser says it is online', async () => {
      expect(navigator.onLine).toBe(true);
      server.state = 'hang';
      store.doorOutcome('10', 'refused');
      await vi.advanceTimersByTimeAsync(RESULTS_TIMEOUT_MS);
      expect(store.online()).toBe(false);
      expect(store.syncStatus()).toBe('offline');
      expect(store.queue()).toHaveLength(1);
    });

    it('opens the turf by itself once the signal returns, when nothing was stored', async () => {
      localStorage.removeItem(COPY_KEY);
      server.state = 'hang';
      openApp();
      const loading = store.load(TOKEN);
      await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
      await loading;
      expect(store.loadError()).toContain('We couldn’t load your assignment');

      server.state = 'up';
      await vi.advanceTimersByTimeAsync(FIRST_RETRY_MS);
      expect(store.payload()?.turf_id).toBe(TURF);
      expect(store.loadError()).toBeNull();
    });

    it('opens the turf list by itself on /canvass too', async () => {
      localStorage.removeItem(COPY_KEY);
      server.state = 'down';
      openApp();
      await store.bootstrapFromSession(TURF);
      expect(store.loadError()).not.toBeNull();
      server.state = 'up';
      await vi.advanceTimersByTimeAsync(FIRST_RETRY_MS);
      expect(store.payload()?.turf_id).toBe(TURF);
    });

    it('does not repeat a refused turf request', async () => {
      server.state = 400;
      openApp();
      const before = server.gets;
      await store.load(TOKEN);
      await vi.advanceTimersByTimeAsync(10 * MINUTE);
      expect(server.gets).toBe(before + 1);
    });

    it('tries at once when the volunteer looks at the app again', async () => {
      server.results = 'down';
      const posts = await recordAndCount();
      server.results = 'up';
      document.dispatchEvent(new Event('visibilitychange'));
      await settle();
      expect(posts()).toBe(2);
      expect(store.queue()).toHaveLength(0);
    });
  });

  describe('storage the browser refuses', () => {
    const realSetItem = Storage.prototype.setItem;

    it('keeps working and says what is not stored when every write fails', async () => {
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('full', 'QuotaExceededError');
      });
      server.state = 'down';
      store.doorOutcome('10', 'refused');
      await settle();

      expect(store.resultsNotSaved()).toBe(true);
      expect(store.turfNotSaved()).toBe(true);
      expect(store.queue()).toHaveLength(1);

      server.state = 'up';
      await vi.advanceTimersByTimeAsync(FIRST_RETRY_MS);
      expect(server.saved).toHaveLength(1);
    });

    it('opens the app when storage cannot even be read', async () => {
      for (const method of ['getItem', 'setItem', 'removeItem'] as const) {
        vi.spyOn(Storage.prototype, method).mockImplementation(() => {
          throw new DOMException('blocked', 'SecurityError');
        });
      }
      openApp();
      expect(() => signIn()).not.toThrow();
      await store.load(TOKEN);
      expect(store.payload()?.turf_id).toBe(TURF);
      expect(store.turfNotSaved()).toBe(true);
      await expect(store.endShift()).resolves.toBeUndefined();
    });

    it('gives up the turf copy to make room for a result', async () => {
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
        if (key === QUEUE_KEY && this.getItem(COPY_KEY) != null) throw new DOMException('full', 'QuotaExceededError');
        realSetItem.call(this, key, value);
      });
      server.state = 'down';
      store.doorOutcome('10', 'refused');
      await settle();

      expect(queuedIds()).toHaveLength(1);
      expect(store.resultsNotSaved()).toBe(false);
      expect(store.turfNotSaved()).toBe(true);
    });
  });

  describe('two tabs', () => {
    it('lets the newest tab work and stops the older one from writing over its results', async () => {
      server.results = 'down';
      store.doorOutcome('10', 'refused');
      await settle();
      const older = store;

      // The other tab: same storage, its own store. It takes over and records a result.
      localStorage.setItem(TAB_KEY, 'another-tab');
      const both = JSON.parse(stored(QUEUE_KEY) ?? '[]') as unknown[];
      localStorage.setItem(QUEUE_KEY, JSON.stringify([...both, ...both]));
      window.dispatchEvent(new StorageEvent('storage', { key: TAB_KEY }));

      expect(older.openElsewhere()).toBe(true);
      const requests = server.fetch.mock.calls.length;
      older.doorOutcome('11', 'no_answer');
      await older.flush(true);
      await older.refresh(true);
      await vi.advanceTimersByTimeAsync(5 * MINUTE);

      expect(server.fetch.mock.calls).toHaveLength(requests);
      expect(queuedIds()).toHaveLength(2);
    });
  });
});
