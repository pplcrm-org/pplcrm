import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CompanionHousehold, CompanionOpAck, CompanionPerson, CompanionTurfPayload } from '@common/companion';

import { CanvassStore } from './canvass-store';

// Retry guarantees of the offline queue: stable idempotency keys, queue order, clean drain.

const TOKEN = 'tok-abc';
const QUEUE_KEY = 'pc-canvass-queue';
const FIRST_TURF = '4';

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

function postedBatches(fetchMock: { mock: { calls: unknown[][] } }): string[][] {
  return fetchMock.mock.calls
    .filter((c) => (c[1] as RequestInit | undefined)?.method === 'POST' && String(c[0]).endsWith('/results'))
    .map((c) =>
      (JSON.parse(String((c[1] as RequestInit).body)) as { ops: { op_id: string }[] }).ops.map((o) => o.op_id),
    );
}

describe('CanvassStore sync retries', () => {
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

  /** A server whose results endpoint behaves as `results` says; everything else is the turf. */
  function stubServer(
    results: (body: { ops: { op_id: string }[] }) => Promise<Response>,
  ): ReturnType<typeof vi.fn<(url: string, init?: RequestInit) => Promise<Response>>> {
    const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>((url, init) => {
      if (init?.method === 'POST' && String(url).endsWith('/results')) {
        return results(JSON.parse(String(init.body)) as { ops: { op_id: string }[] });
      }
      return Promise.resolve(jsonResponse(turfPayload(FIRST_TURF)));
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  const ackAll = (body: { ops: { op_id: string }[] }): Promise<Response> =>
    Promise.resolve(
      jsonResponse({ acks: body.ops.map((o): CompanionOpAck => ({ op_id: o.op_id, status: 'applied' })) }),
    );

  function queueThree(): string[] {
    store.online.set(false);
    store.doorOutcome('10', 'refused');
    store.doorOutcome('11', 'no_answer');
    store.quickSurvey('10', '1', 'supporter');
    store.online.set(true);
    return store.queue().map((e) => e.op.op_id);
  }

  it.each([
    ['a network failure', () => Promise.reject(new TypeError('network down'))],
    ['a 503 response', () => Promise.resolve(jsonResponse({ error: 'down' }, 503))],
  ])('re-sends the same operation ids after %s, never new ones', async (_label, failure) => {
    stubServer(ackAll);
    await store.load(TOKEN);
    const queued = queueThree();
    expect(queued).toHaveLength(3);

    const fetchMock = stubServer(failure);
    await store.flush();
    expect(store.queue().map((e) => e.op.op_id)).toEqual(queued);

    fetchMock.mockImplementation((url: string, init?: RequestInit) =>
      init?.method === 'POST' ? ackAll(JSON.parse(String(init.body))) : Promise.resolve(jsonResponse(null)),
    );
    await store.flush(true);

    const batches = postedBatches(fetchMock);
    expect(batches).toHaveLength(2);
    expect(batches[0]).toEqual(queued);
    expect(batches[1]).toEqual(queued);
  });

  it('sends operations in the order they were queued', async () => {
    const fetchMock = stubServer(ackAll);
    await store.load(TOKEN);
    const queued = queueThree();

    await store.flush();

    expect(postedBatches(fetchMock)).toEqual([queued]);
  });

  it('empties the queue and the persisted copy after a successful sync', async () => {
    stubServer(ackAll);
    await store.load(TOKEN);
    queueThree();
    const persistedBefore = JSON.parse(localStorage.getItem(QUEUE_KEY) ?? '[]') as unknown[];
    expect(persistedBefore).toHaveLength(3);

    await store.flush();

    expect(store.queue()).toHaveLength(0);
    expect(store.syncStatus()).toBe('idle');
    expect(JSON.parse(localStorage.getItem(QUEUE_KEY) ?? '[]')).toEqual([]);
  });
});
