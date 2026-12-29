import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CompanionHousehold, CompanionOpAck, CompanionPerson, CompanionTurfPayload } from '@common/companion';
import { COMPANION_OPS_MAX_PER_BATCH } from '@common/companion';
import { AlertService } from '@uxcommon/components/alerts/alert-service';

import { CanvassStore, MAX_UNANSWERED_SENDS, classifyResultsResponse, type ResultsVerdict } from './canvass-store';

// Batch-level failures during sync: the server answers a whole results POST with an HTTP error
// rather than answering per operation. REVIEW8.md CMP-1 / CMP-2, confirmed in REVIEW10.md.
//
// The rules under test: results are sent one turf at a time; a turf the server refuses is set
// aside in the held ("couldn't sync") list and the other turfs are still sent; a turf the server
// cannot take right now stays queued; and nothing a volunteer recorded leaves the phone without
// having been accepted or shown as held.

const TOKEN = 'tok-abc';
const QUEUE_KEY = 'pc-canvass-queue';
const BLOCKED_KEY = 'pc-canvass-blocked';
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
    households: [
      door('10', 1, '218 Alder St', [person('1', 'Alice Door')]),
      door('11', 2, '220 Scott Blvd'),
      door('12', 3, '222 Scott Blvd'),
      door('13', 4, '224 Scott Blvd'),
      door('14', 5, '226 Scott Blvd'),
    ],
    segment_claims: [],
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) } as unknown as Response;
}

/** A response whose body is not JSON at all — an HTML error page from something in front of the API. */
function htmlResponse(status: number): Response {
  return {
    ok: false,
    status,
    json: () => Promise.reject(new SyntaxError('Unexpected token <')),
  } as unknown as Response;
}

interface SentOp {
  op_id: string;
  type: string;
  payload: Record<string, unknown>;
}

interface ResultsPost {
  turfId: string;
  opIds: string[];
}

type Refusal = number | Response | null;

/**
 * A stand-in server. `rejectBatch` decides, per results POST, whether the whole batch is
 * refused — with a bare status (the body is then `{error: 'rejected'}`) or with a full
 * response; anything else is acknowledged operation by operation.
 */
function serverMock(
  rejectBatch: (post: ResultsPost) => Refusal,
  perOp: (op: SentOp) => CompanionOpAck = (op) => ({ op_id: op.op_id, status: 'applied' }),
): {
  fetchMock: ReturnType<typeof vi.fn<(url: string, init?: RequestInit) => Promise<Response>>>;
  posts: ResultsPost[];
  acceptedOps: SentOp[];
  acceptedOpIds: string[];
} {
  const posts: ResultsPost[] = [];
  const acceptedOps: SentOp[] = [];
  const acceptedOpIds: string[] = [];
  const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>((url, init) => {
    const match = /\/api\/canvass\/turf\/([^/]+)\/results$/.exec(String(url));
    if (!match || init?.method !== 'POST') return Promise.resolve(jsonResponse(turfPayload(FIRST_TURF)));
    const ops = (JSON.parse(String(init.body)) as { ops: SentOp[] }).ops;
    const opIds = ops.map((o) => o.op_id);
    const post: ResultsPost = { turfId: decodeURIComponent(match[1] ?? ''), opIds };
    posts.push(post);
    const refusal = rejectBatch(post);
    if (typeof refusal === 'number') return Promise.resolve(jsonResponse({ error: 'rejected' }, refusal));
    if (refusal != null) return Promise.resolve(refusal);
    const acks = ops.map(perOp);
    for (const op of ops) {
      if (acks.find((a) => a.op_id === op.op_id)?.status === 'rejected') continue;
      acceptedOps.push(op);
      acceptedOpIds.push(op.op_id);
    }
    return Promise.resolve(jsonResponse({ acks }));
  });
  return { fetchMock, posts, acceptedOps, acceptedOpIds };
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

  function persistedIds(key: string): string[] {
    const raw = JSON.parse(localStorage.getItem(key) ?? '[]') as {
      op?: { op_id: string };
      entry?: { op: { op_id: string } };
    }[];
    return raw.map((e) => e.op?.op_id ?? e.entry?.op.op_id ?? '');
  }

  describe('how each HTTP status of a results POST is treated', () => {
    it.each<[number, ResultsVerdict]>([
      [200, 'accepted'],
      [401, 'session'],
      [403, 'session'],
      [400, 'body'],
      [413, 'body'],
      [422, 'body'],
      [404, 'turf'],
      [409, 'turf'],
      [410, 'turf'],
      [412, 'turf'],
      [408, 'retry'],
      [429, 'busy'],
      [500, 'retry'],
      [502, 'retry'],
      [503, 'retry'],
      [504, 'retry'],
      [0, 'retry'],
      [302, 'retry'],
    ])('status %i reads as %s', (status, verdict) => {
      expect(classifyResultsResponse({ ok: status >= 200 && status < 300, status })).toBe(verdict);
    });
  });

  describe('CMP-1: the server refuses a batch because one operation is invalid', () => {
    // Was KNOWN DEFECT CMP-1 (REVIEW8.md / REVIEW10.md): one invalid operation made the server
    // reject (HTTP 400) every batch it travelled in, and the client kept the whole batch queued
    // and retried it forever. The current server answers such an operation individually; this is
    // the same promise kept against a server that still answers 400 for the batch.
    it('delivers the valid operation and sets the invalid one aside in the needs-attention list', async () => {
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

    it('finds the one refused operation in a longer batch, delivers every other one, and stops asking', async () => {
      let bad = '';
      const server = serverMock((post) => (post.opIds.includes(bad) ? 400 : null));
      vi.stubGlobal('fetch', server.fetchMock);
      await store.load(TOKEN);
      store.online.set(false);
      for (const id of ['10', '11', '12', '13', '14']) store.doorOutcome(id, 'no_answer');
      const ids = store.queue().map((e) => e.op.op_id);
      bad = ids[2] ?? '';
      store.online.set(true);

      await store.flush();

      expect(server.acceptedOpIds).toEqual(ids.filter((id) => id !== bad));
      expect(store.blocked().map((b) => [b.entry.op.op_id, b.reason, b.retryable])).toEqual([
        [bad, 'pplCRM could not accept this result as it was recorded.', true],
      ]);
      expect(store.queue()).toHaveLength(0);
      expect(store.syncStatus()).toBe('idle');
      // The refused door no longer claims an outcome the server does not have.
      expect(store.householdById('12')?.door_outcome).toBeNull();
      expect(store.householdById('13')?.door_outcome).toBe('no_answer');

      // Not retried without end: another pass posts nothing at all.
      const postsAfterFirstPass = server.posts.length;
      await store.flush();
      expect(server.posts).toHaveLength(postsAfterFirstPass);
    });

    it('sends a batch the server calls too large (413) again in smaller pieces, and holds nothing', async () => {
      const MAX_OPS_THE_SERVER_TAKES = 2;
      const server = serverMock((post) => (post.opIds.length > MAX_OPS_THE_SERVER_TAKES ? 413 : null));
      vi.stubGlobal('fetch', server.fetchMock);
      await store.load(TOKEN);
      store.online.set(false);
      for (const id of ['10', '11', '12', '13', '14']) store.doorOutcome(id, 'no_answer');
      const ids = store.queue().map((e) => e.op.op_id);
      store.online.set(true);

      await store.flush();

      expect(server.acceptedOpIds).toEqual(ids);
      expect(store.blocked()).toHaveLength(0);
      expect(store.queue()).toHaveLength(0);
    });

    // Control, same fixtures: the server answers per operation (what the current server does).
    // The invalid operation is rejected individually and kept for the volunteer.
    it('control: a per-operation rejection sets only that operation aside and delivers the rest', async () => {
      let bad = '';
      const server = serverMock(
        () => null,
        (op) =>
          op.op_id === bad
            ? { op_id: op.op_id, status: 'rejected', error: 'Not allowed' }
            : { op_id: op.op_id, status: 'applied' },
      );
      vi.stubGlobal('fetch', server.fetchMock);
      await store.load(TOKEN);
      const ids = queueTwoDoors();
      bad = ids.first;
      const good = ids.second;

      await store.flush();

      expect(server.posts).toEqual([{ turfId: FIRST_TURF, opIds: [bad, good] }]);
      expect(server.acceptedOpIds).toEqual([good]);
      expect(store.blocked().map((b) => b.entry.op.op_id)).toEqual([bad]);
      expect(store.blocked()[0]?.reason).toBe('Not allowed');
      expect(store.queue()).toHaveLength(0);
      expect(store.syncStatus()).toBe('idle');
    });
  });

  describe('CMP-2: the server refuses the first turf in the queue', () => {
    // Was KNOWN DEFECT CMP-2 (REVIEW8.md / REVIEW10.md): a permanent 4xx (here 404, "not on this
    // turf") for the head of the queue was treated like a network error — retried forever, with
    // the entries for a second turf behind it never sent.
    it('still sends the second turf entry after the first turf answers 404', async () => {
      const server = serverMock((post) => (post.turfId === FIRST_TURF ? 404 : null));
      vi.stubGlobal('fetch', server.fetchMock);
      await store.load(TOKEN);
      const { first, second } = queueAcrossTwoTurfs();

      await store.flush();

      expect(server.acceptedOpIds).toContain(second);
      // The refused entry is kept (recoverable) rather than lost.
      expect(store.blocked().map((b) => b.entry.op.op_id)).toEqual([first]);
    });

    it.each([404, 409])(
      'sets the refused turf aside with the server reason, clears the other turf, and does not ask again (%i)',
      async (status) => {
        const alerts = TestBed.inject(AlertService);
        const showError = vi.spyOn(alerts, 'showError');
        const server = serverMock((post) =>
          post.turfId === FIRST_TURF ? jsonResponse({ error: 'You are not assigned to these doors.' }, status) : null,
        );
        vi.stubGlobal('fetch', server.fetchMock);
        await store.load(TOKEN);
        const { first, second } = queueAcrossTwoTurfs();

        await store.flush();

        // Turf B: sent to its own endpoint and gone from the queue.
        expect(server.acceptedOpIds).toEqual([second]);
        expect(store.queue()).toHaveLength(0);
        expect(persistedIds(QUEUE_KEY)).toEqual([]);
        // Turf A: held where the volunteer can see it, with the reason, still retryable, and
        // written to storage so a reload does not lose it.
        expect(store.blocked().map((b) => [b.entry.op.op_id, b.reason, b.retryable])).toEqual([
          [first, 'You are not assigned to these doors.', true],
        ]);
        expect(persistedIds(BLOCKED_KEY)).toEqual([first]);
        expect(store.unsyncedCount()).toBe(1);
        expect(showError).toHaveBeenCalledWith(
          'We couldn’t sync "Refused · 218 Alder St": You are not assigned to these doors. It is kept under Sync in the Me tab.',
        );
        // The pass finished: nothing is left that a retry on its own would send.
        expect(store.syncStatus()).toBe('idle');

        const postsAfterFirstPass = server.posts.length;
        await store.flush();
        await store.flush();
        expect(server.posts).toHaveLength(postsAfterFirstPass);
        expect(server.posts.filter((p) => p.turfId === FIRST_TURF)).toHaveLength(1);
      },
    );

    // Q12: a retired turf never comes back, so a result recorded on it can never be sent.
    it('holds the results of a retired turf (410) as final: no Try again, and it says what to do', async () => {
      const showError = vi.spyOn(TestBed.inject(AlertService), 'showError');
      const server = serverMock((post) => (post.turfId === FIRST_TURF ? jsonResponse({ error: 'Gone' }, 410) : null));
      vi.stubGlobal('fetch', server.fetchMock);
      await store.load(TOKEN);
      const { first, second } = queueAcrossTwoTurfs();

      await store.flush();

      expect(server.acceptedOpIds).toEqual([second]);
      expect(store.blocked().map((b) => [b.entry.op.op_id, b.reason, b.retryable])).toEqual([
        [first, 'This turf was retired. Tell your organizer what you recorded.', false],
      ]);
      expect(persistedIds(BLOCKED_KEY)).toEqual([first]);
      expect(showError).toHaveBeenCalledWith(
        'We couldn’t sync "Refused · 218 Alder St": This turf was retired. Tell your organizer what you recorded. It is kept under Sync in the Me tab.',
      );
      // The session stays: a retired turf is not a reason to verify again.
      expect(store.sessionExpired()).toBe(false);

      // "Try again" has nothing to send, so the server is not asked again.
      const postsBefore = server.posts.length;
      await store.retryBlocked();
      await store.flush();
      expect(server.posts).toHaveLength(postsBefore);
      expect(store.blocked().map((b) => b.entry.op.op_id)).toEqual([first]);
    });

    it('falls back to its own sentence when the refusal carries no readable reason', async () => {
      const server = serverMock((post) => (post.turfId === FIRST_TURF ? htmlResponse(404) : null));
      vi.stubGlobal('fetch', server.fetchMock);
      await store.load(TOKEN);
      const { first, second } = queueAcrossTwoTurfs();

      await store.flush();

      expect(server.acceptedOpIds).toEqual([second]);
      expect(store.blocked().map((b) => [b.entry.op.op_id, b.reason])).toEqual([
        [
          first,
          'pplCRM did not accept these results. Ask your organizer whether you are still on this assignment, then try again.',
        ],
      ]);
    });

    it('sets every queued result of the refused turf aside in one request, in the order recorded', async () => {
      const server = serverMock((post) => (post.turfId === FIRST_TURF ? 404 : null));
      vi.stubGlobal('fetch', server.fetchMock);
      await store.load(TOKEN);
      store.online.set(false);
      // A person added at the door, a survey for them (waiting on their id), and another door.
      store.addPerson('11', 'Casey New');
      const tempId = store.householdById('11')?.people[0]?.id ?? '';
      store.quickSurvey('11', tempId, 'supporter');
      store.doorOutcome('12', 'no_answer');
      const turfA = store.queue().map((e) => e.op.op_id);
      store.payload.set(turfPayload(SECOND_TURF));
      store.doorOutcome('13', 'refused');
      const turfB = store.queue().map((e) => e.op.op_id)[3] ?? '';
      store.online.set(true);

      await store.flush();

      expect(server.posts.filter((p) => p.turfId === FIRST_TURF)).toHaveLength(1);
      expect(server.acceptedOpIds).toEqual([turfB]);
      // The survey travels with the person it was recorded for, and stays retryable with them.
      expect(store.blocked().map((b) => [b.entry.op.op_id, b.retryable])).toEqual(turfA.map((id) => [id, true]));
      // The stand-in server's reason has no full stop; one is added, because the toast and the
      // held list put another sentence after it.
      expect([...new Set(store.blocked().map((b) => b.reason))]).toEqual(['rejected.']);
      expect(store.queue()).toHaveLength(0);
    });

    it('sends the held results once the volunteer is back on the turf and taps Try again', async () => {
      let onTurf = false;
      const server = serverMock(
        (post) => (post.turfId === FIRST_TURF && !onTurf ? 404 : null),
        (op) =>
          op.type === 'person_create'
            ? { op_id: op.op_id, status: 'applied', person_id: '900' }
            : { op_id: op.op_id, status: 'applied' },
      );
      vi.stubGlobal('fetch', server.fetchMock);
      await store.load(TOKEN);
      store.online.set(false);
      store.addPerson('11', 'Casey New');
      const tempId = store.householdById('11')?.people[0]?.id ?? '';
      store.quickSurvey('11', tempId, 'supporter');
      const queued = store.queue().map((e) => e.op.op_id);
      store.online.set(true);
      await store.flush(true);
      expect(store.blocked().map((b) => b.entry.op.op_id)).toEqual(queued);

      onTurf = true;
      await store.retryBlocked();

      expect(store.blocked()).toHaveLength(0);
      expect(store.queue()).toHaveLength(0);
      expect(server.acceptedOps.map((op) => [op.type, op.payload['person_id'] ?? null])).toEqual([
        ['person_create', null],
        ['survey', '900'],
      ]);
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

  describe('more results than one request may carry', () => {
    const OVER = COMPANION_OPS_MAX_PER_BATCH + 10;

    async function queueMany(): Promise<string[]> {
      await store.load(TOKEN);
      store.online.set(false);
      // Alternating outcomes, because the same one twice clears the door.
      for (let i = 0; i < OVER; i++) store.doorOutcome('10', i % 2 === 0 ? 'refused' : 'no_answer');
      store.online.set(true);
      return store.queue().map((e) => e.op.op_id);
    }

    it('go out in several requests, each within the limit, in the order recorded', async () => {
      const server = serverMock(() => null);
      vi.stubGlobal('fetch', server.fetchMock);
      const recorded = await queueMany();
      expect(recorded).toHaveLength(OVER);

      await store.flush();

      expect(server.posts.map((p) => p.opIds.length)).toEqual([COMPANION_OPS_MAX_PER_BATCH, 10]);
      expect(server.acceptedOpIds).toEqual(recorded);
      expect(store.queue()).toHaveLength(0);
    });

    it('stop going out when the shift ends during the first request, and the rest stay on the phone', async () => {
      let ended: Promise<void> | null = null;
      const server = serverMock(() => {
        ended ??= store.endShift();
        return null;
      });
      vi.stubGlobal('fetch', server.fetchMock);
      const recorded = await queueMany();

      await store.flush();
      await ended;

      expect(server.posts).toHaveLength(1);
      expect(persistedIds(QUEUE_KEY)).toEqual(recorded.slice(COMPANION_OPS_MAX_PER_BATCH));
    });
  });

  // The person was never on the server, so a code recorded for them has to wait for their id.
  it('sends a one-tap code for a person added at the door under the id the server gave them', async () => {
    const server = serverMock(
      () => null,
      (op) => ({ op_id: op.op_id, status: 'applied', ...(op.type === 'person_create' ? { person_id: '900' } : {}) }),
    );
    vi.stubGlobal('fetch', server.fetchMock);
    await store.load(TOKEN);
    store.online.set(false);
    store.addPerson('11', 'Casey New');
    store.personResult('11', store.householdById('11')?.people[0]?.id ?? '', 'refused');
    store.online.set(true);

    await store.flush();

    expect(server.acceptedOps.map((op) => [op.type, op.payload['person_id'] ?? null])).toEqual([
      ['person_create', null],
      ['person_result', '900'],
    ]);
    expect(store.blocked()).toHaveLength(0);
  });

  describe('a turf the server cannot take right now', () => {
    it.each([500, 503, 408])(
      'keeps that turf queued, still sends the other turf, and delivers it on a later pass (%i)',
      async (status) => {
        let down = true;
        const server = serverMock((post) => (post.turfId === FIRST_TURF && down ? status : null));
        vi.stubGlobal('fetch', server.fetchMock);
        await store.load(TOKEN);
        const { first, second } = queueAcrossTwoTurfs();

        await store.flush();

        // Turf B went through on the same pass.
        expect(server.acceptedOpIds).toEqual([second]);
        // Turf A: still queued, still persisted, not held, and the door still shows the result.
        expect(store.queue().map((e) => e.op.op_id)).toEqual([first]);
        expect(persistedIds(QUEUE_KEY)).toEqual([first]);
        expect(store.blocked()).toHaveLength(0);
        expect(store.syncStatus()).toBe('error');

        down = false;
        await store.flush();

        // The same operation id is sent again — the server's ledger makes that safe.
        expect(server.posts.filter((p) => p.turfId === FIRST_TURF).map((p) => p.opIds)).toEqual([[first], [first]]);
        expect(server.acceptedOpIds).toEqual([second, first]);
        expect(store.queue()).toHaveLength(0);
        expect(store.syncStatus()).toBe('idle');
      },
    );

    it('stops the pass on 429 — the limit is per device — and keeps every result queued', async () => {
      let limited = true;
      const server = serverMock(() => (limited ? 429 : null));
      vi.stubGlobal('fetch', server.fetchMock);
      await store.load(TOKEN);
      const { first, second } = queueAcrossTwoTurfs();

      await store.flush();

      expect(server.posts).toEqual([{ turfId: FIRST_TURF, opIds: [first] }]);
      expect(store.queue().map((e) => e.op.op_id)).toEqual([first, second]);
      expect(store.blocked()).toHaveLength(0);
      expect(store.syncStatus()).toBe('error');

      limited = false;
      await store.flush();
      expect(server.acceptedOpIds).toEqual([first, second]);
      expect(store.queue()).toHaveLength(0);
    });

    it('stops the pass when there is no connection, and keeps every result queued', async () => {
      vi.stubGlobal('fetch', serverMock(() => null).fetchMock);
      await store.load(TOKEN);
      const { first, second } = queueAcrossTwoTurfs();
      const fetchMock = vi.fn(() => Promise.reject(new TypeError('network down')));
      vi.stubGlobal('fetch', fetchMock);

      await store.flush();

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(store.queue().map((e) => e.op.op_id)).toEqual([first, second]);
      expect(store.blocked()).toHaveLength(0);
      expect(store.syncStatus()).toBe('offline');
    });
  });

  describe('a session the server refuses', () => {
    it.each([401, 403])(
      'sends the volunteer back through the gate on %i, holds nothing, and keeps every result queued',
      async (status) => {
        const server = serverMock((post) => (post.turfId === FIRST_TURF ? status : null));
        vi.stubGlobal('fetch', server.fetchMock);
        await store.load(TOKEN);
        const { first, second } = queueAcrossTwoTurfs();

        await store.flush();

        expect(store.sessionExpired()).toBe(true);
        // The pass ended at the refusal: the second turf was not attempted with a dead session.
        expect(server.posts).toEqual([{ turfId: FIRST_TURF, opIds: [first] }]);
        expect(store.queue().map((e) => e.op.op_id)).toEqual([first, second]);
        expect(persistedIds(QUEUE_KEY)).toEqual([first, second]);
        expect(store.blocked()).toHaveLength(0);
      },
    );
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
      expect(persistedIds(QUEUE_KEY)).toEqual([first, second]);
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

  // O1:OFF-9: the server leaves a result without an answer when saving it failed on its side.
  describe('a result the server did not answer', () => {
    /** Answers every op except those `unanswered` names. */
    function partialServer(unanswered: () => readonly string[]) {
      const posts: string[][] = [];
      const fetchMock = vi.fn((url: string, init?: RequestInit) => {
        if (init?.method !== 'POST' || !String(url).endsWith('/results')) {
          return Promise.resolve(jsonResponse(turfPayload(FIRST_TURF)));
        }
        const ids = (JSON.parse(String(init.body)) as { ops: SentOp[] }).ops.map((op) => op.op_id);
        posts.push(ids);
        const acks = ids.filter((id) => !unanswered().includes(id)).map((op_id) => ({ op_id, status: 'applied' }));
        return Promise.resolve(jsonResponse({ acks }));
      });
      return { fetchMock, posts };
    }

    it('stays queued and visible while the others are saved, and goes out on the next sync', async () => {
      vi.stubGlobal('fetch', serverMock(() => null).fetchMock);
      await store.load(TOKEN);
      const { first, second } = queueTwoDoors();
      let failing: string[] = [first];
      const server = partialServer(() => failing);
      vi.stubGlobal('fetch', server.fetchMock);

      await store.flush();
      expect(server.posts).toEqual([[first, second]]);
      expect(store.queue().map((e) => e.op.op_id)).toEqual([first]);
      expect(store.blocked()).toHaveLength(0);

      failing = [];
      await store.flush();
      expect(store.queue()).toHaveLength(0);
      expect(store.syncStatus()).toBe('idle');
    });

    it('is set aside where the volunteer can see it once it has failed again and again', async () => {
      vi.stubGlobal('fetch', serverMock(() => null).fetchMock);
      await store.load(TOKEN);
      const { first } = queueTwoDoors();
      const server = partialServer(() => [first]);
      vi.stubGlobal('fetch', server.fetchMock);

      for (let i = 0; i < MAX_UNANSWERED_SENDS - 1; i++) await store.flush();
      expect(store.queue().map((e) => e.op.op_id)).toEqual([first]);
      await store.flush();

      expect(store.queue()).toHaveLength(0);
      expect(store.blocked().map((b) => [b.entry.op.op_id, b.retryable])).toEqual([[first, true]]);

      // "Try again" starts the count over instead of setting it aside at the first failure.
      await store.retryBlocked();
      expect(store.queue().map((e) => e.op.op_id)).toEqual([first]);
    });
  });

  describe('a survey with no support level (CMP-1: what the volunteer typed is kept)', () => {
    const noteOnly = {
      support: null,
      issues: [],
      wants_volunteer: false,
      wants_yard_sign: false,
      yard_sign_delivered: false,
      set_dnc: false,
      senior: false,
      contact_phone: null,
      contact_email: null,
      subscribe: false,
      notes: 'Dog in the yard. Use the side gate.',
    };

    it.each([
      ['only a note', noteOnly],
      ['only an issue', { ...noteOnly, notes: null, issues: ['Transit'] }],
      ['only a phone number', { ...noteOnly, notes: null, contact_phone: '555-0100' }],
      ['only "wants to volunteer"', { ...noteOnly, notes: null, wants_volunteer: true }],
      ['only a yard-sign request', { ...noteOnly, notes: null, wants_yard_sign: true }],
    ])('sends a survey carrying %s, and it survives a reload while still queued', async (_label, draft) => {
      const server = serverMock(() => null);
      vi.stubGlobal('fetch', server.fetchMock);
      await store.load(TOKEN);
      store.online.set(false);
      const opId = store.saveSurveyDraft('10', '1', draft);
      store.commitSurveyDraft(opId);

      // A reload before the connection returns: the survey is still there. (It used to be
      // dropped here — the stored entry was checked against a rule that required a support level.)
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({ providers: [CanvassStore] });
      const reloaded = TestBed.inject(CanvassStore);
      // `load` starts the sync itself; wait for that pass to finish.
      await reloaded.load(TOKEN);
      await vi.waitFor(() => expect(reloaded.syncStatus()).toBe('idle'));

      expect(server.acceptedOps.map((op) => op.op_id)).toEqual([opId]);
      const sent = server.acceptedOps[0]?.payload ?? {};
      expect(sent['support']).toBeNull();
      expect({
        notes: sent['notes'],
        issues: sent['issues'],
        contact_phone: sent['contact_phone'],
        wants_volunteer: sent['wants_volunteer'],
        wants_yard_sign: sent['wants_yard_sign'],
      }).toEqual({
        notes: draft.notes,
        issues: draft.issues,
        contact_phone: draft.contact_phone,
        wants_volunteer: draft.wants_volunteer,
        wants_yard_sign: draft.wants_yard_sign,
      });
      expect(reloaded.queue()).toHaveLength(0);
      expect(reloaded.blocked()).toHaveLength(0);
    });

    it('keeps a result the server will refuse through a reload, and through another once it is held', async () => {
      // An email the server's rule refuses, as a build before the survey screen used that rule
      // could have queued it.
      const refusedByServer = { ...noteOnly, contact_email: 'sam@example.com,' };
      const server = serverMock(
        () => null,
        (op) => ({ op_id: op.op_id, status: 'rejected', error: 'The email address is not one pplCRM can accept.' }),
      );
      vi.stubGlobal('fetch', server.fetchMock);
      await store.load(TOKEN);
      store.online.set(false);
      const opId = store.saveSurveyDraft('10', '1', refusedByServer);
      store.commitSurveyDraft(opId);

      const reload = async (): Promise<CanvassStore> => {
        TestBed.resetTestingModule();
        TestBed.configureTestingModule({ providers: [CanvassStore] });
        const next = TestBed.inject(CanvassStore);
        // `load` starts the sync itself; wait for that pass to finish.
        await next.load(TOKEN);
        await vi.waitFor(() => expect(next.syncStatus()).toBe('idle'));
        return next;
      };

      // Reload while queued: it is still sent, and the server's refusal puts it in the held list.
      const afterFirstReload = await reload();
      expect(server.posts.map((p) => p.opIds)).toEqual([[opId]]);
      expect(afterFirstReload.blocked().map((b) => [b.entry.op.op_id, b.reason])).toEqual([
        [opId, 'The email address is not one pplCRM can accept.'],
      ]);

      // Reload while held: still listed for the volunteer, not silently gone.
      const afterSecondReload = await reload();
      expect(afterSecondReload.blocked().map((b) => b.entry.op.op_id)).toEqual([opId]);
      expect(afterSecondReload.blocked()[0]?.entry.label).toBe('Alice Door · 218 Alder St');
    });

    it('still discards a stored entry that is not an operation at all', async () => {
      vi.stubGlobal('fetch', serverMock(() => null).fetchMock);
      localStorage.setItem(
        QUEUE_KEY,
        JSON.stringify([
          { label: 'Unknown type', op: { op_id: 'stored-op-0001', type: 'teleport', payload: { household_id: '10' } } },
          {
            label: 'Wrong shape',
            op: { op_id: 'stored-op-0002', type: 'survey', payload: { household_id: '10', issues: 'Transit' } },
          },
          { label: 'No payload', op: { op_id: 'stored-op-0003', type: 'door_outcome' } },
        ]),
      );

      await store.load(TOKEN);

      expect(store.queue()).toHaveLength(0);
      expect(store.households().map((h) => h.id)).toEqual(['10', '11', '12', '13', '14']);
    });
  });
});
