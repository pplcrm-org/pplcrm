import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  CompanionHousehold,
  CompanionOpAck,
  CompanionOpType,
  CompanionPerson,
  CompanionTurfPayload,
} from '@common/companion';
import { AlertService } from '@uxcommon/components/alerts/alert-service';

import { CompanionSessionService } from '../gate/companion-api';
import { isAttempted } from './canvass-derive';
import { MY_DOORS_KEY_PREFIX } from './canvass-queue-storage';
import { performQuickAction, type QuickActionId } from './canvass-quick-actions';
import { CanvassStore, type BlockedOp, type QueuedOp, type SurveyDraft } from './canvass-store';
import { CanvassSurvey } from './canvass-survey';

/**
 * Results recorded on the phone and what other people, a refusal, a reload or a new sign-in do to
 * them: none may be lost, sent twice or sent under another name, and the screen has to agree with
 * the server. A "reload" is a new store and session service over the same localStorage.
 */

const LINK = 'link-one';
const TURF = '4';
const OTHER_TURF = '9';
const QUEUE_KEY = 'pc-canvass-queue';
const BLOCKED_KEY = 'pc-canvass-blocked';
const TAB_KEY = 'pc-canvass-tab';
const COPY_KEY = 'pc-canvass-turf';
const START = new Date('2026-06-01T09:00:00Z');
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const NOT_ON_TURF = 'You are not assigned to these doors.';

const at = (minutes: number): string => new Date(START.getTime() + minutes * MINUTE).toISOString();

function person(id: string, name: string, over: Partial<CompanionPerson> = {}): CompanionPerson {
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
    ...over,
  };
}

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

/** Door 10, where Alice lives, as the server describes it. */
const alicesDoor = (over: Partial<CompanionHousehold> = {}): CompanionHousehold =>
  door('10', { people: [person('1', 'Alice Door')], ...over });

function turf(over: Partial<CompanionTurfPayload> = {}): CompanionTurfPayload {
  return {
    campaign_name: 'Vote Rivera',
    turf_id: TURF,
    turf_name: 'Turf 4',
    canvasser_name: 'Jordan Rivera',
    volunteer_id: '70',
    script: '',
    issues: [],
    expires_at: null,
    households: [alicesDoor(), door('11')],
    segment_claims: [],
    ...over,
  };
}

function draft(over: Partial<SurveyDraft> = {}): SurveyDraft {
  return {
    support: 'supporter',
    issues: [],
    wants_volunteer: false,
    wants_yard_sign: false,
    yard_sign_delivered: false,
    set_dnc: false,
    contact_phone: null,
    contact_email: null,
    subscribe: false,
    notes: null,
    ...over,
  };
}

function json(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) } as unknown as Response;
}

/** Saves each operation id once and remembers what it returned, as `companion_ops` does. */
class Server {
  public readonly applied: CompanionOpType[] = [];
  public readonly turfs = new Map<string, CompanionTurfPayload>([[TURF, turf()]]);
  public choices = { may_roam: false, mine: [{ turf_id: TURF }], available: [], volunteer_id: '70' };
  public down = false;
  /** A reason refuses that operation, by name. */
  public refuse: (op: CompanionOpType) => string | null = () => null;
  public notOnTurf = false;
  public reads = 0;
  private readonly results = new Map<string, Partial<CompanionOpAck>>();
  private nextPersonId = 500;

  public readonly fetch = vi.fn((url: string, init?: RequestInit): Promise<Response> => {
    if (this.down) return Promise.reject(new TypeError('no connection'));
    if (url.endsWith('/my-turfs')) return Promise.resolve(json(this.choices));
    if (url.endsWith('/results')) return Promise.resolve(this.receive(String(init?.body)));
    if (init?.method === 'POST') return Promise.resolve(json({ ok: true }));
    this.reads++;
    if (this.notOnTurf) return Promise.resolve(json({ error: NOT_ON_TURF }, 404));
    const id = /\/turf\/([^/]+)/.exec(url)?.[1] ?? TURF;
    return Promise.resolve(json(structuredClone(this.turfs.get(id))));
  });

  public ids(): string[] {
    return this.applied.map((op) => op.op_id);
  }

  public types(): string[] {
    return this.applied.map((op) => op.type);
  }

  private receive(body: string): Response {
    if (this.notOnTurf) return json({ error: NOT_ON_TURF }, 404);
    const { ops } = JSON.parse(body) as { ops: CompanionOpType[] };
    return json({ acks: ops.map((op) => this.apply(op)) });
  }

  private apply(op: CompanionOpType): CompanionOpAck {
    const known = this.results.get(op.op_id);
    if (known) return { op_id: op.op_id, status: 'duplicate', ...known };
    const error = this.refuse(op);
    if (error != null) return { op_id: op.op_id, status: 'rejected', error };
    const result = op.type === 'person_create' ? { person_id: String(this.nextPersonId++) } : {};
    this.results.set(op.op_id, result);
    this.applied.push(op);
    return { op_id: op.op_id, status: 'applied', ...result };
  }
}

describe('results recorded on the phone', () => {
  let server: Server;
  let store: CanvassStore;

  const settle = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0);
  const alice = (): CompanionPerson | undefined => store.householdById('10')?.people[0];
  const heldTypes = (): string[] => store.blocked().map((b) => b.entry.op.type);
  const stored = <T>(key: string): T[] => JSON.parse(localStorage.getItem(key) ?? '[]') as T[];

  function openApp(): void {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ imports: [CanvassSurvey], providers: [CanvassStore] });
    store = TestBed.inject(CanvassStore);
  }

  function signIn(token = 'session-one'): void {
    TestBed.inject(CompanionSessionService).saveSession(token, new Date(Date.now() + 30 * DAY).toISOString());
  }

  async function reload(): Promise<void> {
    openApp();
    await store.load(LINK);
    await settle();
  }

  async function signInAgain(): Promise<void> {
    openApp();
    signIn('session-two');
    await store.load(LINK);
    await settle();
  }

  /** What the office and the other volunteers did in the meantime, read by the minute's refresh. */
  async function refreshWith(over: Partial<CompanionTurfPayload>): Promise<void> {
    server.turfs.set(TURF, turf(over));
    await store.refresh(true);
    await settle();
  }

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
    localStorage.clear();
    server = new Server();
    vi.stubGlobal('fetch', server.fetch);
    openApp();
    signIn();
    await store.load(LINK);
    await settle();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    localStorage.clear();
  });

  // S6:FIELD-1, O1:OFF-4, P1:FE-2
  describe('on a turf that others walk too', () => {
    it('shows a teammate’s newer result over this phone’s accepted one', async () => {
      store.doorOutcome('10', 'no_answer');
      await settle();
      await refreshWith({ households: [alicesDoor({ door_outcome: 'refused', door_recorded_at: at(5) })] });
      expect(store.householdById('10')?.door_outcome).toBe('refused');
    });

    it('records the same outcome again instead of undoing the newer one', async () => {
      store.doorOutcome('10', 'no_answer');
      await settle();
      vi.setSystemTime(START.getTime() + 10 * MINUTE);
      await refreshWith({ households: [alicesDoor({ door_outcome: 'refused', door_recorded_at: at(5) })] });
      expect(store.doorOutcome('10', 'no_answer')).toBe('set');
      await settle();
      expect(server.types()).toEqual(['door_outcome', 'door_outcome']);
      expect(store.householdById('10')?.door_outcome).toBe('no_answer');
    });

    it('shows a teammate’s delivery over this phone’s failed attempt', async () => {
      await refreshWith({ mode: 'delivery', households: [door('10', { delivery_status: 'pending' })] });
      store.deliveryResult('10', 'Gate locked');
      await settle();
      expect(store.householdById('10')?.delivery_status).toBe('undeliverable');
      await refreshWith({ mode: 'delivery', households: [door('10', { delivery_status: 'delivered' })] });
      expect(store.householdById('10')?.delivery_status).toBe('delivered');
    });

    it('keeps showing an accepted result until the server has sent a turf that includes it', async () => {
      const before = json(turf());
      let answer: (res: Response) => void = () => undefined;
      server.fetch.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
      const refreshing = store.refresh(true);
      store.doorOutcome('10', 'refused');
      await settle();
      expect(server.types()).toEqual(['door_outcome']);
      answer(before);
      await refreshing;
      expect(store.householdById('10')?.door_outcome).toBe('refused');
    });

    it('compares the recorded times of a result that is still waiting', async () => {
      store.setWorkOffline(true);
      store.doorOutcome('10', 'no_answer');
      store.personResult('10', '1', 'not_home');
      await refreshWith({ households: [alicesDoor({ door_outcome: 'refused', door_recorded_at: at(-1) })] });
      expect(store.householdById('10')?.door_outcome).toBe('no_answer');

      const newer = [person('1', 'Alice Door', { result: 'refused', recorded_at: at(5) })];
      await refreshWith({
        households: [door('10', { door_outcome: 'moved', door_recorded_at: at(5), people: newer })],
      });
      expect(store.householdById('10')?.door_outcome).toBe('moved');
      expect(alice()?.result).toBe('refused');

      // Nothing was given up: the waiting results are still sent, and the server orders them by time.
      store.setWorkOffline(false);
      await settle();
      expect(server.types()).toEqual(['door_outcome', 'person_result']);
    });

    it('does not hide a teammate’s later delivery behind a failed attempt or an undo that is still waiting', async () => {
      const outing = (delivery_status: 'pending' | 'delivered', minutes: number): Partial<CompanionTurfPayload> => ({
        mode: 'delivery',
        households: [door('10', { delivery_status, door_recorded_at: at(minutes) })],
      });
      await refreshWith(outing('pending', -5));
      store.setWorkOffline(true);
      store.deliveryResult('10', 'Gate locked');
      expect(store.householdById('10')?.delivery_status).toBe('undeliverable');
      await refreshWith(outing('delivered', 5));
      expect(store.householdById('10')?.delivery_status).toBe('delivered');

      vi.setSystemTime(START.getTime() + 10 * MINUTE);
      store.deliverDoor('10', false);
      await refreshWith(outing('delivered', 5));
      expect(store.householdById('10')?.delivery_status).toBe('pending');
      await refreshWith(outing('delivered', 15));
      expect(store.householdById('10')?.delivery_status).toBe('delivered');
    });

    it('does not put "Nobody home" back on a door where somebody talked to a resident later', async () => {
      store.setWorkOffline(true);
      store.doorOutcome('10', 'no_answer');
      const talked = [person('1', 'Alice Door', { result: 'canvassed', recorded_at: at(5) })];
      await refreshWith({ households: [door('10', { door_recorded_at: null, people: talked })] });
      expect(store.householdById('10')?.door_outcome).toBeNull();
    });

    it('offers undo for this phone’s own door result, not for a newer one', async () => {
      store.doorOutcome('10', 'refused');
      await settle();
      await refreshWith({ households: [alicesDoor({ door_outcome: 'refused', door_recorded_at: at(0) })] });
      expect(store.canUndo()).toBe(true);
      await refreshWith({ households: [alicesDoor({ door_outcome: 'refused', door_recorded_at: at(5) })] });
      expect(store.canUndo()).toBe(false);
      expect(store.undo()).toBe(false);
      expect(server.types()).toEqual(['door_outcome']);
    });
  });

  // O1:OFF-5
  describe('for a household that is on two turfs', () => {
    beforeEach(() => {
      server.turfs.set(OTHER_TURF, turf({ turf_id: OTHER_TURF, mode: 'gotv' }));
    });

    it('marks the door on the turf it was recorded on only', async () => {
      store.setWorkOffline(true);
      store.doorOutcome('10', 'no_answer');
      await store.switchTurf(OTHER_TURF);
      const here = store.householdById('10');
      expect(here && isAttempted(here)).toBe(false);

      await store.switchTurf(TURF);
      expect(store.householdById('10')?.door_outcome).toBe('no_answer');
    });

    it('still shows on both that a person asked not to be contacted, or has died', async () => {
      store.setWorkOffline(true);
      store.commitSurveyDraft(store.saveSurveyDraft('10', '1', draft({ set_dnc: true })));
      await store.switchTurf(OTHER_TURF);
      expect(alice()).toMatchObject({ dnc: true, result: null, survey: null });
      store.personResult('10', '1', 'deceased');
      await store.switchTurf(TURF);
      expect(alice()).toMatchObject({ dnc: true, deceased: true, result: 'canvassed' });
    });

    it('still shows on both a person added at the door and a sign handed over there', async () => {
      const owed = [alicesDoor({ yard_sign: { status: 'requested', requested_at: null } })];
      server.turfs.set(OTHER_TURF, turf({ turf_id: OTHER_TURF, households: owed }));
      await refreshWith({ households: owed });
      store.setWorkOffline(true);
      store.addPerson('10', 'New Neighbour');
      store.yardSign('10', true);
      await store.switchTurf(OTHER_TURF);
      const here = store.householdById('10');
      expect(here?.people.map((p) => p.name)).toEqual(['Alice Door', 'New Neighbour']);
      expect(here?.yard_sign?.status).toBe('delivered');
      expect(here && isAttempted(here)).toBe(false);
    });

    it('counts a result without a turf, from an old version of the app, for the open turf', async () => {
      server.down = true;
      store.doorOutcome('10', 'refused');
      await settle();
      const old = stored<QueuedOp>(QUEUE_KEY).map(({ op, label }) => ({ op, label }));
      localStorage.setItem(QUEUE_KEY, JSON.stringify(old));
      await reload();
      expect(store.householdById('10')?.door_outcome).toBe('refused');
    });
  });

  // O1:OFF-3
  describe('and whose they are after a new sign-in', () => {
    beforeEach(async () => {
      server.down = true;
      store.doorOutcome('10', 'refused');
      await settle();
    });

    async function endShift(): Promise<string[]> {
      const mine = stored<QueuedOp>(QUEUE_KEY).map((e) => e.op.op_id);
      await store.endShift();
      server.down = false;
      return mine;
    }

    /** Leave the stored results as the version before volunteer ids wrote them. */
    function storeInOldForm(): void {
      const old = stored<QueuedOp>(QUEUE_KEY).map((e) => {
        const copy = { ...e };
        delete copy.volunteer_id;
        return copy;
      });
      localStorage.setItem(QUEUE_KEY, JSON.stringify(old));
    }

    it('sends them although staff corrected the volunteer’s name', async () => {
      const mine = await endShift();
      server.turfs.set(TURF, turf({ canvasser_name: 'Jordan Rivera-Smith' }));
      await signInAgain();
      expect({ sent: server.ids(), others: store.othersWaiting() }).toEqual({ sent: mine, others: 0 });
    });

    it('does not send them for another volunteer with the same name', async () => {
      const mine = await endShift();
      server.turfs.set(TURF, turf({ volunteer_id: '71' }));
      await signInAgain();
      expect({ sent: server.ids(), others: store.othersWaiting() }).toEqual({ sent: [], others: 1 });
      expect(stored<QueuedOp>(QUEUE_KEY).map((e) => e.op.op_id)).toEqual(mine);
    });

    it('recognizes results stored by the old version by name', async () => {
      const mine = await endShift();
      storeInOldForm();
      await signInAgain();
      expect(server.ids()).toEqual(mine);
    });

    it('adds the id to results of the old version while the same sign-in still proves whose they are', async () => {
      storeInOldForm();
      server.down = false;
      openApp();
      store.setWorkOffline(true);
      await store.load(LINK);
      await settle();
      expect(stored<QueuedOp>(QUEUE_KEY).map((e) => e.volunteer_id)).toEqual(['70']);

      const mine = await endShift();
      server.turfs.set(TURF, turf({ canvasser_name: 'Jordan Rivera-Smith' }));
      await signInAgain();
      expect(server.ids()).toEqual(mine);
    });

    it('waits when the server does not say who the volunteer is', async () => {
      await endShift();
      const unnamed = turf({ canvasser_name: 'Someone Else' });
      delete unnamed.volunteer_id;
      server.turfs.set(TURF, unnamed);
      await signInAgain();
      expect({ sent: server.ids(), others: store.othersWaiting() }).toEqual({ sent: [], others: 1 });

      await refreshWith({});
      expect(server.types()).toEqual(['door_outcome']);
    });

    it('recognizes them on the turf list, before any turf is open', async () => {
      const mine = await endShift();
      server.choices = { ...server.choices, mine: [] };
      openApp();
      signIn('session-two');
      await store.bootstrapFromSession();
      await settle();
      expect(store.view()).toEqual({ kind: 'picker' });
      expect(server.ids()).toEqual(mine);
    });
  });

  describe('that are held, on a phone that two volunteers use', () => {
    const heldIds = (): string[] => stored<BlockedOp>(BLOCKED_KEY).map((b) => b.entry.op.op_id);

    async function signInAs(volunteer_id: string, session: string): Promise<void> {
      server.turfs.set(TURF, turf({ volunteer_id }));
      openApp();
      signIn(session);
      await store.load(LINK);
      await settle();
    }

    it('are kept out of sight for the first one, whatever the second one does with their own', async () => {
      server.refuse = () => 'refused';
      store.doorOutcome('10', 'refused');
      await settle();
      const first = heldIds();
      expect(first).toHaveLength(1);
      await store.endShift();

      await signInAs('71', 'session-of-the-second');
      expect({ held: store.blocked(), others: store.othersWaiting() }).toEqual({ held: [], others: 1 });
      store.doorOutcome('11', 'no_answer');
      await settle();
      expect(heldIds()).toHaveLength(2);
      store.discardAllBlocked();
      expect(heldIds()).toEqual(first);
      await store.endShift();

      await signInAs('70', 'session-three');
      expect(store.blocked().map((b) => b.entry.op.op_id)).toEqual(first);
    });
  });

  it('are not listed as held as well once they wait to be sent again', async () => {
    server.refuse = () => 'refused';
    store.doorOutcome('10', 'refused');
    await settle();
    expect(store.blocked()).toHaveLength(1);

    server.down = true;
    await store.retryBlocked();
    await reload();

    expect({ held: store.blocked().length, waiting: store.queue().length }).toEqual({ held: 0, waiting: 1 });
  });

  it('are not sent twice when the server needs twenty seconds to save them', async () => {
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const answer = await server.fetch(url, init);
      if (url.endsWith('/results')) await new Promise((resolve) => setTimeout(resolve, 20_000));
      return answer;
    });
    store.doorOutcome('10', 'refused');
    await vi.advanceTimersByTimeAsync(21_000);

    expect(store.queue()).toEqual([]);
    expect(server.fetch.mock.calls.filter(([url]) => url.endsWith('/results'))).toHaveLength(1);
  });

  it('are counted for the turf on which they were recorded', async () => {
    server.turfs.set(OTHER_TURF, turf({ turf_id: OTHER_TURF }));
    store.doorOutcome('10', 'refused');
    await settle();
    openApp();
    await store.bootstrapFromSession(OTHER_TURF);
    await settle();
    expect({ turf: store.payload()?.turf_id, mine: store.myDoorCount() }).toEqual({ turf: OTHER_TURF, mine: 0 });

    openApp();
    await store.bootstrapFromSession(TURF);
    await settle();
    expect({ turf: store.payload()?.turf_id, mine: store.myDoorCount() }).toEqual({ turf: TURF, mine: 1 });
  });

  describe('and changing turfs', () => {
    beforeEach(() => server.turfs.set(OTHER_TURF, turf({ turf_id: OTHER_TURF })));

    it('leaves the turf open that was chosen last, when the answer for an earlier choice comes late', async () => {
      let release = (): void => undefined;
      const slow = new Promise<void>((resolve) => (release = resolve));
      vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
        if (url.endsWith(`/turf/${TURF}`)) await slow;
        return server.fetch(url, init);
      });
      const earlier = store.switchTurf(TURF);
      expect(await store.switchTurf(OTHER_TURF)).toBe(true);
      release();

      expect(await earlier).toBe(false);
      expect(store.payload()?.turf_id).toBe(OTHER_TURF);
    });

    // The control is "are counted for the turf on which they were recorded", where the app is reloaded.
    it('starts the tally of a turf on which nothing was recorded at zero', async () => {
      store.doorOutcome('10', 'refused');
      await settle();
      expect(await store.switchTurf(OTHER_TURF)).toBe(true);
      expect(store.myDoorCount()).toBe(0);
    });

    it('shows the tally of the first turf again when the volunteer goes back to it', async () => {
      store.doorOutcome('10', 'refused');
      await settle();
      expect(store.myDoorCount()).toBe(1);
      expect(await store.switchTurf(OTHER_TURF)).toBe(true);
      expect(await store.switchTurf(TURF)).toBe(true);
      expect(store.myDoorCount()).toBe(1);
    });

    it('starts the tally at zero when what is stored for the next turf cannot be read', async () => {
      store.doorOutcome('10', 'refused');
      await settle();
      localStorage.setItem(`${MY_DOORS_KEY_PREFIX}${OTHER_TURF}`, '{not a list');
      expect(await store.switchTurf(OTHER_TURF)).toBe(true);
      expect(store.myDoorCount()).toBe(0);
    });

    it('keeps the tally of a turf that is opened again when the phone could not store it', async () => {
      const setItem = Storage.prototype.setItem;
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
        if (key.startsWith(MY_DOORS_KEY_PREFIX)) throw new Error('The storage is full');
        setItem.call(this, key, value);
      });
      store.doorOutcome('10', 'refused');
      await settle();
      expect(await store.switchTurf(TURF)).toBe(true);
      expect(store.myDoorCount()).toBe(1);
      expect(await store.switchTurf(OTHER_TURF)).toBe(true);
      expect(store.myDoorCount()).toBe(0);
    });

    it('deletes the stored names and addresses of a turf that the volunteer was taken off', async () => {
      expect(localStorage.getItem(COPY_KEY)).toContain('Alice Door');
      openApp();
      server.notOnTurf = true;
      server.choices = { ...server.choices, mine: [] };
      await store.bootstrapFromSession(TURF);
      await settle();

      expect(store.view()).toEqual({ kind: 'picker' });
      expect(localStorage.getItem(COPY_KEY)).toBeNull();
    });
  });

  it('announces the end of the shift before the session that proves it is revoked', async () => {
    const asked: string[] = [];
    let release = (): void => undefined;
    const slow = new Promise<void>((resolve) => (release = resolve));
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      asked.push(url);
      if (url.endsWith('/shift/end')) await slow;
      return server.fetch(url, init);
    });
    const ended = store.endShift();
    await settle();
    expect(asked).toContain('/api/canvass/shift/end');
    expect(asked).not.toContain('/api/companion/session/end');

    release();
    await ended;
    expect(asked.at(-1)).toBe('/api/companion/session/end');
  });

  // S6:FIELD-5, O1:OFF-1
  describe('for a person the server first refused to create', () => {
    /** Add a neighbour at door 11 with no signal. Returns the id the phone uses until it is saved. */
    async function addNeighbour(): Promise<string> {
      server.down = true;
      store.addPerson('11', 'New Neighbour');
      await settle();
      return store.householdById('11')?.people[0]?.id ?? '';
    }

    async function refuseThePerson(): Promise<void> {
      server.down = false;
      server.refuse = (op) => (op.type === 'person_create' ? 'That household is not part of this turf.' : null);
      await store.flush(true);
    }

    async function tryAgain(): Promise<void> {
      server.refuse = () => null;
      server.notOnTurf = false;
      await store.retryBlocked();
      await settle();
    }

    const surveyedPerson = (): unknown =>
      server.applied.flatMap((op) => (op.type === 'survey' ? [String(op.payload.person_id)] : []));

    it('"Try again" sends the person and the survey recorded for them', async () => {
      const id = await addNeighbour();
      store.quickSurvey('11', id, 'supporter');
      await refuseThePerson();
      expect(store.blocked().map((b) => [b.entry.op.type, b.retryable])).toEqual([
        ['person_create', true],
        ['survey', true],
      ]);

      await tryAgain();
      expect(server.types()).toEqual(['person_create', 'survey']);
      expect(surveyedPerson()).toEqual(['500']);
      expect(store.unsyncedCount()).toBe(0);
    });

    it('also after a reload, and for results held by the old version', async () => {
      const id = await addNeighbour();
      store.quickSurvey('11', id, 'supporter');
      await refuseThePerson();
      const old = stored<BlockedOp>(BLOCKED_KEY).map((b) => ({
        ...b,
        retryable: b.entry.op.type === 'person_create',
      }));
      localStorage.setItem(BLOCKED_KEY, JSON.stringify(old));
      await reload();

      await tryAgain();
      expect(server.types()).toEqual(['person_create', 'survey']);
      expect(surveyedPerson()).toEqual(['500']);
    });

    it.each(['the person', 'the whole turf'])('also for a survey still open when %s was refused', async (refused) => {
      const id = await addNeighbour();
      const open = store.saveSurveyDraft('11', id, draft());
      if (refused === 'the person') await refuseThePerson();
      else {
        server.down = false;
        server.notOnTurf = true;
        await store.flush(true);
      }
      // The volunteer changes an answer after the refusal, then leaves the screen.
      expect(store.saveSurveyDraft('11', id, draft({ notes: 'Call after 6' }), open)).toBe(open);
      store.commitSurveyDraft(open);
      await settle();
      expect(heldTypes()).toEqual(['person_create', 'survey']);
      expect(store.blocked().map((b) => b.entry.label)[1]).toBe('New Neighbour · 11 Alder St');

      await tryAgain();
      expect(server.types()).toEqual(['person_create', 'survey']);
      expect(store.unsyncedCount()).toBe(0);
    });

    it('uses the person’s real id in a survey that is still in the held list when they are created', async () => {
      const id = await addNeighbour();
      store.quickSurvey('11', id, 'supporter');
      const [created, survey] = stored<QueuedOp>(QUEUE_KEY);
      localStorage.setItem(QUEUE_KEY, JSON.stringify([created]));
      localStorage.setItem(BLOCKED_KEY, JSON.stringify([{ entry: survey, reason: 'Held.', retryable: false }]));
      server.down = false;
      await reload();
      expect(server.types()).toEqual(['person_create']);
      await reload();
      await tryAgain();
      expect(surveyedPerson()).toEqual(['500']);
    });

    it('stops offering the survey once the volunteer discards the person', async () => {
      const id = await addNeighbour();
      store.quickSurvey('11', id, 'supporter');
      await refuseThePerson();
      store.discardBlocked(store.blocked()[0]?.entry.op.op_id ?? '');
      expect(store.blocked()).toMatchObject([{ entry: { op: { type: 'survey' } }, retryable: false }]);
    });
  });

  // O1:OFF-13
  it('keeps the name and address of a survey that is open when its turf closes', async () => {
    const open = store.saveSurveyDraft('10', '1', draft());
    await settle();
    server.notOnTurf = true;
    await store.refresh(true);
    // The survey screen closes with the turf, and saves what is on it as it goes.
    store.commitSurveyDraft(store.saveSurveyDraft('10', '1', draft({ notes: 'Call after 6' }), open));
    await settle();
    expect(store.blocked().map((b) => b.entry.label)).toEqual(['Alice Door · 10 Alder St']);
  });

  // O1:OFF-13
  it('names the door and the turf of a survey first saved while its turf closes', async () => {
    store.view.set({ kind: 'survey', household_id: '10', person_id: '1' });
    server.notOnTurf = true;
    await store.refresh(true);
    store.commitSurveyDraft(store.saveSurveyDraft('10', '1', draft()));
    await settle();
    expect(store.blocked().map((b) => [b.entry.label, b.entry.turf_id, b.entry.by])).toEqual([
      ['Alice Door · 10 Alder St', TURF, 'Jordan Rivera'],
    ]);
  });

  // O1:OFF-11
  describe('in a survey interrupted by a reload', () => {
    let screen: ComponentFixture<CanvassSurvey> | null = null;

    function openSurvey(personId = '1'): HTMLElement {
      store.view.set({ kind: 'survey', household_id: '10', person_id: personId });
      screen = TestBed.createComponent(CanvassSurvey);
      screen.detectChanges();
      return screen.nativeElement as HTMLElement;
    }

    async function closeSurvey(): Promise<void> {
      screen?.destroy();
      store.view.set({ kind: 'list' });
      await settle();
    }

    const toggle = (root: HTMLElement, text: string): HTMLInputElement => {
      const label = [...root.querySelectorAll('label')].find((l) => l.textContent?.includes(text));
      const input = label?.querySelector('input');
      if (!input) throw new Error(`No toggle "${text}"`);
      return input;
    };
    const tap = (root: HTMLElement, text: string): void => {
      const input = toggle(root, text);
      input.checked = !input.checked;
      input.dispatchEvent(new Event('change'));
    };
    const notes = (root: HTMLElement): HTMLTextAreaElement => {
      const field = root.querySelector('textarea');
      if (!field) throw new Error('No notes field');
      return field;
    };
    const surveys = (): Record<string, unknown>[] =>
      server.applied.flatMap((op) => (op.type === 'survey' ? [op.payload as Record<string, unknown>] : []));

    /** Answers are saved as they are tapped; then the page reloads with the screen open. */
    async function interrupt(): Promise<void> {
      const root = openSurvey();
      tap(root, 'Wants to volunteer');
      notes(root).value = 'Call after 6';
      notes(root).dispatchEvent(new Event('input'));
      await vi.advanceTimersByTimeAsync(MINUTE);
      expect(server.applied).toHaveLength(0);
      // The old page is simply gone: nothing on it runs, so its screen is not closed.
      const left = { queue: localStorage.getItem(QUEUE_KEY), session: localStorage.getItem('pc-companion-session') };
      server.down = true;
      openApp();
      localStorage.setItem(QUEUE_KEY, left.queue ?? '[]');
      localStorage.setItem('pc-companion-session', left.session ?? '');
      server.down = false;
      openApp();
      await store.load(LINK);
      await settle();
    }

    it('continues with every answer, notes included, and is one conversation', async () => {
      await interrupt();
      expect(server.applied).toHaveLength(0);
      const root = openSurvey();
      expect(toggle(root, 'Wants to volunteer').checked).toBe(true);
      expect(notes(root).value).toBe('Call after 6');
      tap(root, 'Wants a yard sign');
      await closeSurvey();
      await vi.advanceTimersByTimeAsync(30 * MINUTE);
      expect(surveys()).toHaveLength(1);
      expect(surveys()[0]).toMatchObject({ wants_volunteer: true, wants_yard_sign: true, notes: 'Call after 6' });
    });

    it('is sent as it was when the screen is opened and closed without a change', async () => {
      await interrupt();
      openSurvey();
      await closeSurvey();
      expect(surveys()).toEqual([expect.objectContaining({ wants_volunteer: true, notes: 'Call after 6' })]);
    });

    it('is withdrawn when every answer is put back', async () => {
      await interrupt();
      const root = openSurvey();
      tap(root, 'Wants to volunteer');
      notes(root).value = '';
      notes(root).dispatchEvent(new Event('input'));
      await closeSurvey();
      expect(surveys()).toEqual([]);
      expect(store.unsyncedCount()).toBe(0);
    });

    it('is sent by itself when nobody continues it', async () => {
      await interrupt();
      await vi.advanceTimersByTimeAsync(10 * MINUTE);
      expect(surveys()).toEqual([expect.objectContaining({ wants_volunteer: true, notes: 'Call after 6' })]);
      expect(store.unsyncedCount()).toBe(0);
    });

    it('is sent at once by "Sync now"', async () => {
      await interrupt();
      await store.flush(true);
      expect(surveys()).toHaveLength(1);
    });

    it('is sent at once when the app is opened again later', async () => {
      store.saveSurveyDraft('10', '1', draft());
      await settle();
      vi.setSystemTime(START.getTime() + 10 * MINUTE);
      await reload();
      expect(surveys()).toHaveLength(1);
    });
  });

  // O1:OFF-10
  describe('when the only turf cannot be opened', () => {
    async function openOnlyTurf(): Promise<void> {
      openApp();
      localStorage.removeItem(COPY_KEY);
      await store.bootstrapFromSession();
    }

    it('opens it by itself after the signal dropped between the list and the turf', async () => {
      const answer = server.fetch.getMockImplementation();
      server.fetch.mockImplementation((url: string, init?: RequestInit) =>
        url.endsWith('/my-turfs') && answer ? answer(url, init) : Promise.reject(new TypeError('no connection')),
      );
      await openOnlyTurf();
      expect(store.payload()).toBeNull();
      expect(store.loadError()).not.toBeNull();

      if (answer) server.fetch.mockImplementation(answer);
      await vi.advanceTimersByTimeAsync(5 * MINUTE);
      expect(store.payload()?.turf_id).toBe(TURF);
      expect(store.view()).toEqual({ kind: 'landing' });
      expect(store.loadError()).toBeNull();
    });

    it('opens it by itself when there was no signal for the list either', async () => {
      server.down = true;
      await openOnlyTurf();
      expect(store.loadError()).not.toBeNull();
      server.down = false;
      await vi.advanceTimersByTimeAsync(5 * MINUTE);
      expect(store.payload()?.turf_id).toBe(TURF);
    });

    it('does not ask again when the server says the volunteer is not on it', async () => {
      server.notOnTurf = true;
      const before = server.reads;
      await openOnlyTurf();
      await vi.advanceTimersByTimeAsync(5 * MINUTE);
      expect(server.reads).toBe(before + 1);
    });
  });

  // O1:OFF-12
  describe('in a tab that a newer tab replaced', () => {
    it.each<QuickActionId>(['not_home', 'supporter', 'reminded', 'already_voted', 'delivered'])(
      'does not confirm "%s", which it refused to record',
      async (action) => {
        await refreshWith({ households: [alicesDoor({ delivery_status: 'pending' })] });
        const alerts = TestBed.inject(AlertService);
        const error = vi.spyOn(alerts, 'showError');
        const h = store.householdById('10');
        if (!h) throw new Error('expected the door');
        localStorage.setItem(TAB_KEY, 'a-newer-tab');

        performQuickAction(store, h, action);

        expect(store.queue()).toHaveLength(0);
        expect(error).toHaveBeenCalledTimes(1);
        expect(alerts.getAlerts().filter((a) => a.type === 'success')).toEqual([]);
      },
    );

    it('says so for every other kind of result, and confirms them in the open tab', async () => {
      await refreshWith({
        households: [
          alicesDoor({ delivery_status: 'pending', yard_sign: { status: 'requested', requested_at: null } }),
        ],
      });
      const recordAll = (): unknown[] => [
        store.doorOutcome('11', 'refused'),
        store.addPerson('11', 'New Neighbour'),
        store.personResult('10', '1', 'not_home'),
        store.yardSign('10', true),
        store.deliveryResult('10', 'Gate locked'),
        store.saveSurveyDraft('10', '1', draft()),
      ];
      localStorage.setItem(TAB_KEY, 'a-newer-tab');
      expect(recordAll()).toEqual([null, false, false, false, false, null]);

      openApp();
      await store.load(LINK);
      expect(recordAll()).toEqual(['set', true, true, true, true, expect.any(String)]);
    });

    it('does not say that the last answers of an open survey were saved', async () => {
      store.view.set({ kind: 'survey', household_id: '10', person_id: '1' });
      const success = vi.spyOn(TestBed.inject(AlertService), 'showSuccess');
      const screen = TestBed.createComponent(CanvassSurvey);
      screen.detectChanges();
      const notes = (screen.nativeElement as HTMLElement).querySelector('textarea');
      if (!notes) throw new Error('No notes field');
      notes.value = 'Call after 6';
      notes.dispatchEvent(new Event('input'));
      localStorage.setItem(TAB_KEY, 'a-newer-tab');
      screen.destroy();
      expect(success).not.toHaveBeenCalled();
      expect(store.queue()).toHaveLength(0);
    });
  });
});
