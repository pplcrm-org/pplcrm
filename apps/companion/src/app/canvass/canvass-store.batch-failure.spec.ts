import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CompanionHousehold, CompanionOpAck, CompanionPerson, CompanionTurfPayload } from '@common';

import { CanvassStore } from './canvass-store';

// Batch-level failures during sync: the server rejects a whole POST (HTTP 400/404) rather
// than answering per operation. REVIEW8.md CMP-1 / CMP-2, confirmed in REVIEW10.md.

const TOKEN = 'tok-abc';
const QUEUE_KEY = 'pc-canvass-queue';
const FIRST_TURF = '4';
const SECOND_TURF = '5';

function person(id: string, name: string): CompanionPerson {
  return {
    id,
    name,
    last_name: null,
    dnc: false,
    support: null,
    voting_status: null,
    deceased: false,
    senior: null,
    result: null,
    survey: null,
  };
}

function door(id: string, walk_order: number, address: string, people: CompanionPerson[] = []): CompanionHousehold {
  return {
    id,
    walk_order,
    address,
    street: null,
    street_num: null,
    apt: null,
    lat: null,
    lng: null,
    dnc: false,
    yard_sign: null,
    door_outcome: null,
    hh_survey: null,
    last_knock: null,
    people,
  };
}

function turfPayload(turfId: string): CompanionTurfPayload {
  return {
    campaign_name: 'Vote Rivera',
    turf_id: turfId,
    turf_name: `Turf ${turfId}`,
    canvasser_name: 'Jordan Rivera',
    script: '',
    issues: [],
    expires_at: null,
    households: [door('10', 1, '218 Alder St', [person('1', 'Alice Door')]), door('11', 2, '220 Scott Blvd')],
    segment_claims: [],
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) } as unknown as Response;
}

interface ResultsPost {
  turfId: string;
  opIds: string[];
}

/**
 * A stand-in server. `rejectBatch` decides, per results POST, whether the whole batch is
 * refused and with which status; anything else is acknowledged operation by operation.
 */
function serverMock(
  rejectBatch: (post: ResultsPost) => number | null,
  perOpStatus: (opId: string) => CompanionOpAck['status'] = () => 'applied',
): {
  fetchMock: ReturnType<typeof vi.fn<(url: string, init?: RequestInit) => Promise<Response>>>;
  posts: ResultsPost[];
  acceptedOpIds: string[];
} {
  const posts: ResultsPost[] = [];
  const acceptedOpIds: string[] = [];
  const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>((url, init) => {
    const match = /\/api\/canvass\/turf\/([^/]+)\/results$/.exec(String(url));
    if (!match || init?.method !== 'POST') return Promise.resolve(jsonResponse(turfPayload(FIRST_TURF)));
    const opIds = (JSON.parse(String(init.body)) as { ops: { op_id: string }[] }).ops.map((o) => o.op_id);
    const post: ResultsPost = { turfId: decodeURIComponent(match[1] ?? ''), opIds };
    posts.push(post);
    const status = rejectBatch(post);
    if (status != null) return Promise.resolve(jsonResponse({ error: 'rejected' }, status));
    acceptedOpIds.push(...opIds);
    const acks: CompanionOpAck[] = opIds.map((op_id) => {
      const s = perOpStatus(op_id);
      return s === 'rejected' ? { op_id, status: s, error: 'Not allowed' } : { op_id, status: s };
    });
    return Promise.resolve(jsonResponse({ acks }));
  });
  return { fetchMock, posts, acceptedOpIds };
}

describe('CanvassStore sync, batch-level rejection', () => {
  let store: CanvassStore;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({ providers: [CanvassStore] });
    store = TestBed.inject(CanvassStore);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  /** Queue two doors' results offline, in order, and return their op ids. */
  function queueTwoDoors(): { first: string; second: string } {
    store.online.set(false);
    store.doorOutcome('10', 'refused');
    store.doorOutcome('11', 'no_answer');
    const ids = store.queue().map((e) => e.op.op_id);
    store.online.set(true);
    return { first: ids[0] ?? '', second: ids[1] ?? '' };
  }

  describe('CMP-1: the server refuses a batch because one operation is invalid', () => {
    // KNOWN DEFECT CMP-1 (REVIEW8.md / REVIEW10.md) — one invalid operation makes the server
    // reject (HTTP 400) every batch it travels in; the client keeps the whole batch queued and
    // retries it forever, so the valid operation recorded alongside it is never delivered.
    // Asserts the correct behaviour; expected to fail until fixed. When this starts failing
    // because the code now passes, change it.fails to it.
    it.fails('delivers the valid operation and sets the invalid one aside in the needs-attention list', async () => {
      let bad = '';
      const server = serverMock((post) => (post.opIds.includes(bad) ? 400 : null));
      vi.stubGlobal('fetch', server.fetchMock);
      await store.load(TOKEN);
      const ids = queueTwoDoors();
      bad = ids.first;
      const good = ids.second;

      await store.flush();

      expect(server.acceptedOpIds).toContain(good);
      expect(store.blocked().map((b) => b.entry.op.op_id)).toEqual([bad]);
      expect(store.queue()).toHaveLength(0);
    });

    // Control, same fixtures: the server answers per operation (the path the client handles
    // today). The invalid operation is rejected individually and kept for the volunteer.
    it('control: a per-operation rejection sets only that operation aside and delivers the rest', async () => {
      let bad = '';
      const server = serverMock(
        () => null,
        (opId) => (opId === bad ? 'rejected' : 'applied'),
      );
      vi.stubGlobal('fetch', server.fetchMock);
      await store.load(TOKEN);
      const ids = queueTwoDoors();
      bad = ids.first;
      const good = ids.second;

      await store.flush();

      expect(server.acceptedOpIds).toEqual([bad, good]);
      expect(store.blocked().map((b) => b.entry.op.op_id)).toEqual([bad]);
      expect(store.blocked()[0]?.reason).toBe('Not allowed');
      expect(store.queue()).toHaveLength(0);
      expect(store.syncStatus()).toBe('idle');
    });
  });

  describe('CMP-2: the server refuses the first turf in the queue', () => {
    /** Door 10 recorded on the first turf, door 11 on a second turf opened afterwards. */
    function queueAcrossTwoTurfs(): { first: string; second: string } {
      store.online.set(false);
      store.doorOutcome('10', 'refused');
      store.payload.set(turfPayload(SECOND_TURF));
      store.doorOutcome('11', 'no_answer');
      const ids = store.queue().map((e) => e.op.op_id);
      store.online.set(true);
      return { first: ids[0] ?? '', second: ids[1] ?? '' };
    }

    // KNOWN DEFECT CMP-2 (REVIEW8.md / REVIEW10.md) — a permanent 4xx (here 404, "not on this
    // turf") for the head of the queue is treated like a network error: it is retried forever
    // and the entries for a second turf behind it are never sent.
    // Asserts the correct behaviour; expected to fail until fixed. When this starts failing
    // because the code now passes, change it.fails to it.
    it.fails('still sends the second turf entry after the first turf answers 404', async () => {
      const server = serverMock((post) => (post.turfId === FIRST_TURF ? 404 : null));
      vi.stubGlobal('fetch', server.fetchMock);
      await store.load(TOKEN);
      const { first, second } = queueAcrossTwoTurfs();

      await store.flush();

      expect(server.acceptedOpIds).toContain(second);
      // The refused entry is kept (recoverable) rather than lost.
      expect(store.blocked().map((b) => b.entry.op.op_id)).toEqual([first]);
    });

    // Control, same fixtures: with no refusal the queue spans both turfs and each entry goes
    // to the endpoint of the turf it was recorded on, in order.
    it('control: entries recorded on two turfs are each posted to their own turf', async () => {
      const server = serverMock(() => null);
      vi.stubGlobal('fetch', server.fetchMock);
      await store.load(TOKEN);
      const { first, second } = queueAcrossTwoTurfs();

      await store.flush();

      expect(server.posts).toEqual([
        { turfId: FIRST_TURF, opIds: [first] },
        { turfId: SECOND_TURF, opIds: [second] },
      ]);
      expect(store.queue()).toHaveLength(0);
    });
  });

  describe('failures that must keep the queue for a retry', () => {
    it.each([
      ['a 503 from the server', () => Promise.resolve(jsonResponse({ error: 'down' }, 503))],
      ['a network failure', () => Promise.reject(new TypeError('network down'))],
    ])('keeps both operations queued and persisted after %s', async (_label, respond) => {
      vi.stubGlobal('fetch', serverMock(() => null).fetchMock);
      await store.load(TOKEN);
      const { first, second } = queueTwoDoors();
      vi.stubGlobal(
        'fetch',
        vi.fn(() => respond()),
      );

      await store.flush();

      expect(store.queue().map((e) => e.op.op_id)).toEqual([first, second]);
      expect(store.blocked()).toHaveLength(0);
      const persisted = JSON.parse(localStorage.getItem(QUEUE_KEY) ?? '[]') as { op: { op_id: string } }[];
      expect(persisted.map((e) => e.op.op_id)).toEqual([first, second]);
    });

    it('reports status 0 (an opaque failed response) as a retry, not a rejection', async () => {
      vi.stubGlobal('fetch', serverMock(() => null).fetchMock);
      await store.load(TOKEN);
      const { first, second } = queueTwoDoors();
      vi.stubGlobal(
        'fetch',
        vi.fn(() => Promise.resolve(jsonResponse(null, 0))),
      );

      await store.flush();

      expect(store.queue().map((e) => e.op.op_id)).toEqual([first, second]);
      expect(store.blocked()).toHaveLength(0);
    });
  });
});
