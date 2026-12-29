import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { STALL_ENTRIES_MAX_PER_BATCH } from '@common/companion';

import { CompanionSessionService } from '../gate/companion-api';
import { STALL_QUEUE_KEY, STALL_STATE_KEY, type StallQueuedEntry } from './stall-storage';
import { StallStore } from './stall-store';
import { STALL_CODE, STALL_SESSION, StallServer, stallConfig } from './stall-test-server';

const START = new Date('2026-06-06T10:00:00Z');
const MINUTE = 60_000;
const FIRST_RETRY_MS = 5_000;

/**
 * What stays on the tablet and what is sent from it. A "reload" here is a new store over the same
 * localStorage, which is what a page reload leaves behind.
 */
describe('StallStore', () => {
  let server: StallServer;
  const sessionToken = vi.fn<() => string | null>();

  function newStore(): StallStore {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [StallStore, { provide: CompanionSessionService, useValue: { sessionToken } }],
    });
    return TestBed.inject(StallStore);
  }

  /** A store whose sheet is open, as after the gate and the PIN. */
  async function openStore(): Promise<StallStore> {
    const store = newStore();
    store.begin(STALL_CODE);
    await store.loadConfig();
    store.setPin('4821');
    return store;
  }

  const stored = (): StallQueuedEntry[] => JSON.parse(localStorage.getItem(STALL_QUEUE_KEY) ?? '[]');
  const person = (n: number) => ({ full_name: `Person ${n}`, email: `person${n}@example.com` });
  /** Lets the requests that are under way finish. */
  const settle = () => vi.advanceTimersByTimeAsync(0);

  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
    vi.setSystemTime(START);
    server = new StallServer();
    vi.stubGlobal('fetch', server.fetch);
    sessionToken.mockReturnValue(STALL_SESSION);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('saves entries on the tablet with no connection and uploads them when it returns', async () => {
    const store = await openStore();
    server.state = 'down';

    for (const n of [1, 2, 3]) expect(store.add(person(n))).toBe(true);
    await settle();

    expect(store.waiting()).toBe(3);
    expect(store.online()).toBe(false);
    expect(stored().map((entry) => entry.answers['email'])).toEqual([
      'person1@example.com',
      'person2@example.com',
      'person3@example.com',
    ]);
    expect(server.saved).toHaveLength(0);

    server.state = 'up';
    window.dispatchEvent(new Event('online'));
    await settle();

    expect(server.saved).toHaveLength(3);
    expect(store.waiting()).toBe(0);
    expect(store.online()).toBe(true);
    expect(stored()).toEqual([]);
  });

  it('tries again by itself after a pause, without anyone touching the tablet', async () => {
    const store = await openStore();
    server.state = 'down';
    store.add(person(1));
    await settle();

    server.state = 'up';
    await vi.advanceTimersByTimeAsync(FIRST_RETRY_MS);

    expect(server.saved).toHaveLength(1);
    expect(store.waiting()).toBe(0);
  });

  it('still holds the waiting entries after the page is reloaded with no connection', async () => {
    const store = await openStore();
    server.state = 'down';
    store.add(person(1));
    store.add(person(2));
    await settle();

    const reloaded = newStore();

    expect(reloaded.isRunning(STALL_CODE)).toBe(true);
    expect(reloaded.waiting()).toBe(2);
    expect(reloaded.config()?.form?.name).toBe('Market sign-up');
    server.state = 'up';
    await reloaded.sync();
    expect(server.saved).toHaveLength(2);
  });

  it('sends an entry again when the answer was lost, with the same id, so the server keeps one', async () => {
    const store = await openStore();
    server.state = 'lose-answer';
    store.add(person(1));
    await settle();

    expect(server.saved).toHaveLength(1);
    expect(store.waiting()).toBe(1);

    server.state = 'up';
    await vi.advanceTimersByTimeAsync(FIRST_RETRY_MS);

    expect(server.uploads).toHaveLength(2);
    expect(server.uploads[1]?.entries[0]?.op_id).toBe(server.uploads[0]?.entries[0]?.op_id);
    expect(server.saved).toHaveLength(1);
    expect(store.waiting()).toBe(0);
  });

  it('gives each entry the time the person submitted, not the time of the upload', async () => {
    const store = await openStore();
    server.state = 'down';
    store.add(person(1));
    vi.setSystemTime(new Date(START.getTime() + 10 * MINUTE));
    store.add(person(2));
    await settle();

    vi.setSystemTime(new Date(START.getTime() + 180 * MINUTE));
    server.state = 'up';
    await store.sync();

    expect(server.uploads[0]?.entries.map((entry) => entry.submitted_at)).toEqual([
      START.toISOString(),
      new Date(START.getTime() + 10 * MINUTE).toISOString(),
    ]);
  });

  it('uploads many waiting entries in batches and reports how many remain each time', async () => {
    const store = await openStore();
    server.state = 'down';
    const total = STALL_ENTRIES_MAX_PER_BATCH * 2 + 10;
    for (let n = 0; n < total; n++) store.add(person(n));
    await settle();

    server.state = 'up';
    await store.sync();

    expect(server.uploads.map((upload) => upload.entries.length)).toEqual([25, 25, 10]);
    expect(server.uploads.map((upload) => upload.waiting)).toEqual([35, 10, 0]);
    expect(server.uploads.every((upload) => upload.session === STALL_SESSION && upload.code === STALL_CODE)).toBe(true);
    expect(server.saved).toHaveLength(total);
    expect(store.waiting()).toBe(0);
  });

  it('removes an entry the server holds for staff review, since the server has it', async () => {
    const store = await openStore();
    server.answerFor = (email) => (email.startsWith('person2') ? 'review' : 'accepted');

    store.add(person(1));
    store.add(person(2));
    await settle();

    expect(store.waiting()).toBe(0);
    expect(stored()).toEqual([]);
  });

  it('keeps an entry the server could not save this time and sends it again later', async () => {
    const store = await openStore();
    server.answerFor = () => 'retry';
    store.add(person(1));
    await settle();
    expect(store.waiting()).toBe(1);

    server.answerFor = () => 'accepted';
    await vi.advanceTimersByTimeAsync(FIRST_RETRY_MS);

    expect(store.waiting()).toBe(0);
    expect(server.saved).toHaveLength(1);
  });

  it('keeps an entry the server refuses for good, counts it, and does not send it again by itself', async () => {
    const store = await openStore();
    server.answerFor = () => 'refused';
    store.add(person(1));
    await settle();
    await vi.advanceTimersByTimeAsync(10 * MINUTE);

    expect(store.waiting()).toBe(1);
    expect(store.refused()).toBe(1);
    expect(stored()[0]?.refused).toBe(true);
    const sent = server.uploads.filter((upload) => upload.entries.length > 0);
    expect(sent).toHaveLength(1);

    server.answerFor = () => 'accepted';
    await store.retryRefused();

    expect(store.waiting()).toBe(0);
    expect(store.refused()).toBe(0);
  });

  it('keeps the reason the server gives for refusing an entry, and drops it when the entry is offered again', async () => {
    const store = await openStore();
    server.answerFor = (email) => (email.startsWith('person1') ? 'accepted' : 'refused');
    server.refusalReason = 'An answer is longer than 2,000 characters.';
    for (const n of [1, 2, 3]) store.add(person(n));
    await settle();

    expect(store.refusedReasons()).toEqual([{ reason: 'An answer is longer than 2,000 characters.', count: 2 }]);
    expect(stored().map((entry) => entry.refused_reason)).toEqual([
      'An answer is longer than 2,000 characters.',
      'An answer is longer than 2,000 characters.',
    ]);

    server.answerFor = () => 'accepted';
    await store.retryRefused();

    expect(store.refusedReasons()).toEqual([]);
    expect(store.waiting()).toBe(0);
  });

  it('gives no reason when the server gives none', async () => {
    const store = await openStore();
    server.answerFor = () => 'refused';
    store.add(person(1));
    await settle();

    expect(store.refused()).toBe(1);
    expect(store.refusedReasons()).toEqual([]);
  });

  it.each([
    ['cannot read one entry', 400],
    ['finds a request with one entry too large', 413],
  ])('sets one entry aside and uploads the others when the server %s', async (_case, status) => {
    const store = await openStore();
    server.state = 'down';
    for (const n of [1, 2, 3]) store.add(person(n));
    await settle();
    server.unreadable = (email) => (email.startsWith('person2') ? status : null);

    server.state = 'up';
    await store.sync();

    // The two others reached the server; the one it will not read stays here, counted for the volunteer.
    expect(server.saved).toHaveLength(2);
    expect(store.waiting()).toBe(1);
    expect(store.refused()).toBe(1);
    expect(stored().map((entry) => [entry.answers['email'], entry.refused])).toEqual([['person2@example.com', true]]);
    // The tablet says why itself: the server sent no answer it could read for this entry.
    expect(store.refusedReasons()).toEqual([
      { reason: 'An answer in this entry is too long or cannot be read.', count: 1 },
    ]);

    // Entries taken afterwards are not kept waiting behind it.
    store.add(person(4));
    await settle();
    expect(server.saved).toHaveLength(3);
    expect(store.waiting()).toBe(1);

    // And the request the server would not read is not sent again by itself.
    const sentBefore = server.uploads.length;
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    const sentLater = server.uploads.slice(sentBefore).filter((upload) => upload.entries.length > 0);
    expect(sentLater).toEqual([]);
    expect(store.refused()).toBe(1);
  });

  it('keeps every entry when the server no longer accepts the device, and says access ended', async () => {
    const store = await openStore();
    server.state = 'down';
    store.add(person(1));
    store.add(person(2));
    await settle();

    server.state = 401;
    await store.sync();

    expect(store.access()).toBe('ended');
    expect(store.waiting()).toBe(2);
    expect(store.refused()).toBe(2);
    expect(stored()).toHaveLength(2);
  });

  it('uploads the entries it had to keep once an approved volunteer signs in again on the tablet', async () => {
    const store = await openStore();
    server.state = 'down';
    store.add(person(1));
    store.add(person(2));
    await settle();
    server.state = 401;
    await store.sync();
    expect(store.refused()).toBe(2);

    // Staff approved the volunteer again; the gate gave this tablet a new session.
    server.state = 'up';
    sessionToken.mockReturnValue('device-session-new');
    store.begin(STALL_CODE);
    await store.sync();

    expect(server.uploads.at(-1)?.session).toBe('device-session-new');
    expect(server.saved).toHaveLength(2);
    expect(store.waiting()).toBe(0);
    expect(store.access()).toBe('ok');
    expect(stored()).toHaveLength(0);
  });

  it('uploads entries with the device session that took them, also after someone else signs in', async () => {
    const store = await openStore();
    server.state = 'down';
    store.add(person(1));
    await settle();

    sessionToken.mockReturnValue('device-session-two');
    store.add(person(2));
    await settle();
    server.state = 'up';
    await store.sync();

    expect(server.uploads.map((upload) => [upload.session, upload.entries.length])).toEqual([
      [STALL_SESSION, 1],
      ['device-session-two', 1],
    ]);
  });

  it('takes no new entry once the link is turned off, and still uploads what it holds', async () => {
    const store = await openStore();
    server.state = 'down';
    store.add(person(1));
    await settle();

    server.state = 'up';
    server.config = stallConfig({ link: 'closed', form: null });
    await store.sync();

    expect(server.saved).toHaveLength(1);
    expect(store.closed()).toBe(true);
    expect(store.add(person(2))).toBe(false);
    expect(store.waiting()).toBe(0);
  });

  it('says so when the browser cannot store an entry, and counts nothing that is not stored', async () => {
    const store = await openStore();
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });

    expect(store.add(person(1))).toBe(false);

    write.mockRestore();
    expect(store.waiting()).toBe(0);
    expect(server.uploads).toHaveLength(0);
  });

  it('keeps the waiting entries when the volunteer leaves sign-up mode', async () => {
    const store = await openStore();
    server.state = 'down';
    store.add(person(1));
    await settle();

    store.leave();

    expect(localStorage.getItem(STALL_STATE_KEY)).toBeNull();
    expect(stored()).toHaveLength(1);
    expect(newStore().isRunning(STALL_CODE)).toBe(false);
  });
});
