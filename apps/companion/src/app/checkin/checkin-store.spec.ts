import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CHECKIN_OPS_MAX_PER_BATCH } from '@common/companion';

import { CompanionSessionService } from '../gate/companion-api';
import { CHECKIN_COPY_KEY, CHECKIN_QUEUE_KEY, type QueuedCheckin } from './checkin-storage';
import { CheckinStore, LIST_REFRESH_MS } from './checkin-store';
import { CHECKIN_CODE, CHECKIN_SESSION, CheckinServer, LINK_END, guest } from './checkin-test-server';

const START = new Date('2026-06-06T18:30:00Z');
const FIRST_RETRY_MS = 5_000;
const SECOND_RETRY_MS = 15_000;
const HOUR_MS = 60 * 60 * 1000;

/**
 * What stays on the phone and what is sent from it. A "reload" here is a new store over the same
 * localStorage, which is what a page reload leaves behind.
 */
describe('CheckinStore', () => {
  let server: CheckinServer;
  const sessionToken = vi.fn<() => string | null>();

  function newStore(): CheckinStore {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [CheckinStore, { provide: CompanionSessionService, useValue: { sessionToken } }],
    });
    return TestBed.inject(CheckinStore);
  }

  /** A store whose guest list is open, as after the gate. */
  async function openStore(): Promise<CheckinStore> {
    const store = newStore();
    store.begin(CHECKIN_CODE);
    await store.load();
    return store;
  }

  const stored = (): QueuedCheckin[] => JSON.parse(localStorage.getItem(CHECKIN_QUEUE_KEY) ?? '[]');
  const row = (store: CheckinStore, id: string) => store.rows().find((entry) => entry.registration_id === id);
  /** Lets the requests that are under way finish. */
  const settle = () => vi.advanceTimersByTimeAsync(0);
  const sentOps = () => server.posts.flatMap((post) => post.ops);

  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
    vi.setSystemTime(START);
    server = new CheckinServer();
    vi.stubGlobal('fetch', server.fetch);
    sessionToken.mockReturnValue(CHECKIN_SESSION);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  describe('with no connection', () => {
    it('keeps a check-in on the phone, shows the guest as arrived and sends it when the connection returns', async () => {
      const store = await openStore();
      server.state = 'down';

      expect(store.checkIn('1')).toBe(true);
      await settle();

      expect(stored()).toHaveLength(1);
      expect(store.waiting()).toBe(1);
      expect(store.online()).toBe(false);
      expect(row(store, '1')).toMatchObject({ status: 'attended', by_you: true, waiting: true });
      expect(server.guestById('1')?.status).toBe('registered');

      server.state = 'up';
      await vi.advanceTimersByTimeAsync(FIRST_RETRY_MS);

      expect(server.guestById('1')?.status).toBe('attended');
      expect(stored()).toHaveLength(0);
      expect(store.waiting()).toBe(0);
      expect(row(store, '1')).toMatchObject({ status: 'attended', waiting: false });
    });

    it('keeps the time of the tap, not the time the phone got its connection back', async () => {
      const store = await openStore();
      server.state = 'down';
      store.checkIn('1');
      await settle();

      vi.setSystemTime(new Date(START.getTime() + HOUR_MS));
      server.state = 'up';
      window.dispatchEvent(new Event('online'));
      await settle();

      expect(server.guestById('1')?.checked_in_at).toBe(START.toISOString());
    });

    it('opens the guest list from the phone after a reload, and still holds the unsent check-in', async () => {
      const first = await openStore();
      server.state = 'down';
      first.checkIn('2');
      await settle();

      const reloaded = newStore();
      expect(reloaded.canOpenOffline(CHECKIN_CODE)).toBe(true);
      reloaded.begin(CHECKIN_CODE);

      expect(reloaded.rows()).toHaveLength(3);
      expect(row(reloaded, '2')).toMatchObject({ status: 'attended', waiting: true });

      server.state = 'up';
      await reloaded.sync();
      expect(server.guestById('2')?.status).toBe('attended');
    });

    it('adds a walk-in on the phone and gives the row the server’s id once it is sent', async () => {
      const store = await openStore();
      server.state = 'down';

      const tempId = store.addWalkIn({ first_name: 'Noor', last_name: 'Haddad' });
      await settle();
      expect(tempId).not.toBeNull();
      expect(row(store, tempId ?? '')).toMatchObject({ first_name: 'Noor', status: 'attended', waiting: true });

      server.state = 'up';
      await store.sync();
      await settle();

      expect(row(store, tempId ?? '')).toBeUndefined();
      expect(row(store, '901')).toMatchObject({ first_name: 'Noor', status: 'attended', waiting: false });
    });
  });

  describe('when a request is sent again', () => {
    it('checks a guest in once when the first answer was lost', async () => {
      const store = await openStore();
      server.state = 'lose-answer';
      store.checkIn('1');
      await settle();

      // The server has it; the phone does not know.
      expect(server.guestById('1')?.status).toBe('attended');
      expect(stored()).toHaveLength(1);

      server.state = 'up';
      await vi.advanceTimersByTimeAsync(FIRST_RETRY_MS);

      expect(server.posts).toHaveLength(2);
      expect(server.posts[1]?.ops[0]?.op_id).toBe(server.posts[0]?.ops[0]?.op_id);
      expect(stored()).toHaveLength(0);
      expect(store.notices()).toEqual([]);
      expect(row(store, '1')).toMatchObject({ status: 'attended', by_you: true });
    });

    it('adds a walk-in once when the first answer was lost', async () => {
      const store = await openStore();
      server.state = 'lose-answer';
      store.addWalkIn({ first_name: 'Noor', last_name: 'Haddad' });
      await settle();

      server.state = 'up';
      await vi.advanceTimersByTimeAsync(FIRST_RETRY_MS);

      expect(server.guests.filter((entry) => entry.first_name === 'Noor')).toHaveLength(1);
      expect(store.rows().filter((entry) => entry.first_name === 'Noor')).toHaveLength(1);
      expect(row(store, '901')).toBeDefined();
    });

    it('does not send a check-in a second time once the server has answered for it', async () => {
      const store = await openStore();
      store.checkIn('1');
      await settle();
      await store.sync();
      await store.sync();

      expect(sentOps()).toHaveLength(1);
    });
  });

  describe('two volunteers at one door', () => {
    it('says who was first when this phone’s check-in arrives second', async () => {
      const store = await openStore();
      server.state = 'down';
      store.checkIn('1');
      await settle();
      server.checkInElsewhere('1', 'Priya Nair', '2026-06-06T18:20:00.000Z');

      server.state = 'up';
      await store.sync();
      await settle();

      expect(store.notices()).toHaveLength(1);
      expect(store.notices()[0]?.text).toContain('Maria Lopez was already checked in by Priya Nair');
      expect(row(store, '1')).toMatchObject({ status: 'attended', checked_in_by: 'Priya Nair', by_you: false });
      // The other volunteer's check-in stands as it was.
      expect(server.guestById('1')?.checked_in_at).toBe('2026-06-06T18:20:00.000Z');
    });

    it('shows a guest the other volunteer checked in at the next regular read of the list', async () => {
      const store = await openStore();
      store.watch();
      await settle();
      server.checkInElsewhere('3', 'Priya Nair', '2026-06-06T18:31:00.000Z');

      await vi.advanceTimersByTimeAsync(LIST_REFRESH_MS);

      expect(row(store, '3')).toMatchObject({ status: 'attended', checked_in_by: 'Priya Nair', by_you: false });
    });
  });

  describe('undo', () => {
    /** The browser itself reports no connection, so a request cannot have left the phone. */
    let onLine: ReturnType<typeof vi.spyOn> | null = null;
    const setOnLine = (value: boolean): void => {
      onLine ??= vi.spyOn(navigator, 'onLine', 'get');
      onLine.mockReturnValue(value);
    };
    const goOffline = (): void => {
      setOnLine(false);
      server.state = 'down';
    };
    const comeOnline = (): void => {
      setOnLine(true);
      server.state = 'up';
    };
    afterEach(() => {
      onLine?.mockRestore();
      onLine = null;
    });

    it('withdraws a check-in that has not left the phone, so the server never hears of it', async () => {
      const store = await openStore();
      goOffline();
      store.checkIn('1');
      await settle();

      expect(store.undo('1')).toBe('done');
      comeOnline();
      await store.sync();

      expect(stored()).toHaveLength(0);
      expect(server.posts).toHaveLength(0);
      expect(row(store, '1')).toMatchObject({ status: 'registered', waiting: false });
    });

    // Q11: the request arrived and its answer was lost. Deleting the change on the phone left the guest
    // checked in on the server, and they showed as arrived again after the next read of the list.
    it('undoes on the server a check-in that was sent and never answered', async () => {
      const store = await openStore();
      server.state = 'lose-answer';
      store.checkIn('1');
      await settle();
      expect(server.guestById('1')?.status).toBe('attended');

      expect(store.undo('1')).toBe('done');
      expect(row(store, '1')).toMatchObject({ status: 'registered', waiting: true });
      expect(stored().map((entry) => entry.op.type)).toEqual(['check_in', 'undo_check_in']);

      // The undo was sent at once and its answer was lost too, so this is the second pause.
      await settle();
      server.state = 'up';
      await vi.advanceTimersByTimeAsync(SECOND_RETRY_MS);
      await store.load();

      expect(stored()).toHaveLength(0);
      expect(server.guestById('1')?.status).toBe('registered');
      expect(row(store, '1')).toMatchObject({ status: 'registered', waiting: false });
    });

    it('still knows after a reload that the check-in was sent', async () => {
      const first = await openStore();
      server.state = 'lose-answer';
      first.checkIn('1');
      await settle();
      server.state = 'down';

      const store = await openStore();
      expect(store.undo('1')).toBe('done');
      await settle();
      server.state = 'up';
      await store.sync();
      await settle();

      expect(server.guestById('1')?.status).toBe('registered');
      expect(stored()).toHaveLength(0);
    });

    it('answers busy for a walk-in that was sent and never answered, and undoes it once it has an id', async () => {
      const store = await openStore();
      server.state = 'lose-answer';
      const tempId = store.addWalkIn({ first_name: 'Noor' }) ?? '';
      await settle();

      expect(store.undo(tempId)).toBe('busy');
      expect(stored()).toHaveLength(1);

      server.state = 'up';
      await vi.advanceTimersByTimeAsync(FIRST_RETRY_MS);
      expect(store.undo('901')).toBe('done');
      await settle();

      expect(server.guestById('901')?.status).toBe('registered');
    });

    it('undoes on the server a check-in the server already has', async () => {
      const store = await openStore();
      store.checkIn('1');
      await settle();
      expect(server.guestById('1')?.status).toBe('attended');

      expect(store.undo('1')).toBe('done');
      await settle();

      expect(sentOps().map((op) => op.type)).toEqual(['check_in', 'undo_check_in']);
      expect(server.guestById('1')?.status).toBe('registered');
      expect(row(store, '1')).toMatchObject({ status: 'registered' });
    });

    it('withdraws a walk-in that has not left the phone', async () => {
      const store = await openStore();
      goOffline();
      const tempId = store.addWalkIn({ first_name: 'Noor' }) ?? '';
      await settle();

      expect(store.undo(tempId)).toBe('done');
      expect(store.rows()).toHaveLength(3);
      expect(stored()).toHaveLength(0);
    });
  });

  describe('a refused change', () => {
    it('keeps a check-in the server refused, with the reason, and sends it again as "check in anyway"', async () => {
      server.guests.push(guest('4', 'Ivo', 'Marsh', { status: 'cancelled' }));
      server.refuse.set('4', { error: 'This event is at full capacity.', refusal: 'event_full' });
      const store = await openStore();

      store.checkIn('4');
      await settle();

      expect(store.waiting()).toBe(0);
      expect(store.held()).toHaveLength(1);
      expect(store.held()[0]).toMatchObject({ reason: 'This event is at full capacity.', refusal: 'event_full' });
      expect(server.guestById('4')?.status).toBe('cancelled');

      const refusedId = store.held()[0]?.entry.op.op_id ?? '';
      store.retryHeld(refusedId, true);
      await settle();

      expect(store.held()).toHaveLength(0);
      expect(server.guestById('4')?.status).toBe('attended');
      const last = sentOps().at(-1);
      expect(last).toMatchObject({ type: 'check_in', payload: { registration_id: '4', over_capacity: true } });
      expect(last?.op_id).not.toBe(refusedId);
    });

    it('keeps the refused change after a reload until the volunteer removes it', async () => {
      server.refuse.set('2', { error: 'This guest is not on the list of this event.' });
      const store = await openStore();
      store.checkIn('2');
      await settle();

      const reloaded = newStore();
      expect(reloaded.held()).toHaveLength(1);
      reloaded.discardHeld(reloaded.held()[0]?.entry.op.op_id ?? '');
      expect(newStore().held()).toHaveLength(0);
    });

    it('sends the other changes of a request when one of them is refused', async () => {
      server.refuse.set('2', { error: 'No.' });
      const store = await openStore();
      server.state = 'down';
      store.checkIn('1');
      store.checkIn('2');
      store.checkIn('3');
      await settle();

      server.state = 'up';
      await store.sync();

      expect(server.guestById('1')?.status).toBe('attended');
      expect(server.guestById('3')?.status).toBe('attended');
      expect(store.held().map((held) => held.entry.label)).toEqual(['Sam Okafor']);
      expect(store.waiting()).toBe(0);
    });
  });

  describe('the end of access', () => {
    it('removes the guest list from the phone when the server says the link no longer works', async () => {
      const store = await openStore();
      expect(localStorage.getItem(CHECKIN_COPY_KEY)).not.toBeNull();

      server.state = 404;
      expect(await store.load()).toBe('gone');

      expect(store.access()).toBe('gone');
      expect(store.payload()).toBeNull();
      expect(localStorage.getItem(CHECKIN_COPY_KEY)).toBeNull();
      expect(newStore().canOpenOffline(CHECKIN_CODE)).toBe(false);
    });

    it('keeps a check-in the phone could not send to a link that was turned off, and says why', async () => {
      const store = await openStore();
      server.state = 'down';
      store.checkIn('1');
      await settle();

      server.state = 404;
      await store.sync();

      expect(store.waiting()).toBe(0);
      expect(store.held()).toHaveLength(1);
      expect(store.held()[0]?.reason).toContain('no longer works');
      expect(store.payload()).toBeNull();
    });

    it('removes the guest list when the link’s end passes, with no connection', async () => {
      const store = await openStore();
      server.state = 'down';

      vi.setSystemTime(new Date(new Date(LINK_END).getTime() + 1000));
      expect(await store.load()).toBe('gone');

      expect(store.payload()).toBeNull();
      expect(localStorage.getItem(CHECKIN_COPY_KEY)).toBeNull();
    });

    it('does not open a stored guest list after the link’s end', async () => {
      await openStore();
      vi.setSystemTime(new Date(new Date(LINK_END).getTime() + 1000));

      expect(newStore().canOpenOffline(CHECKIN_CODE)).toBe(false);
      expect(localStorage.getItem(CHECKIN_COPY_KEY)).toBeNull();
    });

    it('still sends a check-in recorded before the end when the phone reconnects after it', async () => {
      const store = await openStore();
      server.state = 'down';
      store.checkIn('1');
      await settle();

      vi.setSystemTime(new Date(new Date(LINK_END).getTime() + HOUR_MS));
      server.state = 'up';
      await store.sync();

      expect(server.guestById('1')).toMatchObject({ status: 'attended', checked_in_at: START.toISOString() });
      expect(stored()).toHaveLength(0);
    });

    it('removes the guest list but keeps unsent check-ins when the server no longer accepts the session', async () => {
      const store = await openStore();
      server.state = 'down';
      store.checkIn('1');
      await settle();

      server.state = 401;
      await store.sync();

      expect(store.access()).toBe('ended');
      expect(store.payload()).toBeNull();
      expect(localStorage.getItem(CHECKIN_COPY_KEY)).toBeNull();
      expect(stored()).toHaveLength(1);
    });

    it('sends those check-ins after the volunteer has signed in again on the phone', async () => {
      const store = await openStore();
      server.state = 'down';
      store.checkIn('1');
      await settle();
      server.deadSessions.add(CHECKIN_SESSION);
      server.state = 'up';
      await store.sync();
      expect(stored()).toHaveLength(1);

      sessionToken.mockReturnValue('device-session-two');
      store.begin(CHECKIN_CODE);
      await store.sync();

      expect(server.posts.at(-1)?.session).toBe('device-session-two');
      expect(server.guestById('1')?.status).toBe('attended');
      expect(stored()).toHaveLength(0);
    });

    it('does not show a guest list that another session stored on this phone', async () => {
      await openStore();
      sessionToken.mockReturnValue('somebody-else');

      const other = newStore();
      expect(other.canOpenOffline(CHECKIN_CODE)).toBe(false);
      expect(localStorage.getItem(CHECKIN_COPY_KEY)).toBeNull();
    });

    it('removes the guest list when the volunteer ends check-in on the phone, and keeps what is unsent', async () => {
      const store = await openStore();
      server.state = 'down';
      store.checkIn('1');
      await settle();

      store.leave();

      expect(localStorage.getItem(CHECKIN_COPY_KEY)).toBeNull();
      expect(stored()).toHaveLength(1);
    });
  });

  it('sends no more changes in one request than the server accepts', async () => {
    server.guests = Array.from({ length: CHECKIN_OPS_MAX_PER_BATCH + 5 }, (_unused, index) =>
      guest(String(index + 1), 'Guest', String(index + 1)),
    );
    const store = await openStore();
    server.state = 'down';
    for (const entry of server.guests) store.checkIn(entry.registration_id);
    await settle();

    server.state = 'up';
    await store.sync();

    expect(server.posts.map((post) => post.ops.length)).toEqual([CHECKIN_OPS_MAX_PER_BATCH, 5]);
    expect(server.guests.every((entry) => entry.status === 'attended')).toBe(true);
  });

  it('keeps only names, ticket types and arrival in the copy on the phone', async () => {
    await openStore();
    const copy = JSON.parse(localStorage.getItem(CHECKIN_COPY_KEY) ?? '{}') as { payload: { guests: object[] } };

    for (const entry of copy.payload.guests) {
      expect(Object.keys(entry).sort()).toEqual([
        'by_you',
        'checked_in_at',
        'checked_in_by',
        'first_name',
        'last_name',
        'registration_id',
        'status',
        'ticket_type_id',
      ]);
    }
  });
});
