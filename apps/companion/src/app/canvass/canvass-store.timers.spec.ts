import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CompanionHousehold, CompanionTurfPayload } from '@common/companion';
import { LOCATION_PING_INTERVAL_MS } from '@common/companion';

import { CompanionSessionService } from '../gate/companion-api';
import { OrganizerPage } from '../gate/organizer-page';
import { CanvassStore } from './canvass-store';

// Timers that must not outlive the thing that started them: the location broadcast stops
// when the shift ends or the store is destroyed, and the organizer page's poll stops when
// the page is destroyed. No other companion spec covers any of these.

const ORGANIZER_POLL_MS = 20_000;
const TOKEN = 'tok-abc';
const TURF = '4';
const LATER_INTERVALS = 5;

function door(id: string, order: number): CompanionHousehold {
  return {
    id,
    walk_order: order,
    address: `${id} Alder St`,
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
    people: [],
  };
}

const PAYLOAD: CompanionTurfPayload = {
  campaign_name: 'Vote Rivera',
  turf_id: TURF,
  turf_name: 'Turf 4',
  canvasser_name: 'Jordan Rivera',
  script: '',
  issues: [],
  expires_at: null,
  households: [door('10', 1)],
  segment_claims: [],
};

function jsonResponse(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) } as unknown as Response;
}

type GeoSuccess = (pos: GeolocationPosition) => void;
type GeoError = (err: GeolocationPositionError) => void;

describe('companion timers stop with their owner', () => {
  let originalGeolocation: PropertyDescriptor | undefined;
  let onFix: GeoSuccess | null;
  let onGeoError: GeoError | null;
  let fetchMock: ReturnType<typeof vi.fn<(url: string, init?: RequestInit) => Promise<Response>>>;
  let locationStatus: number;

  const locationPosts = (): number => fetchMock.mock.calls.filter((c) => String(c[0]).endsWith('/location')).length;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    localStorage.clear();
    onFix = null;
    onGeoError = null;
    locationStatus = 200;
    originalGeolocation = Object.getOwnPropertyDescriptor(navigator, 'geolocation');
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: {
        watchPosition: (ok: GeoSuccess, fail: GeoError): number => {
          onFix = ok;
          onGeoError = fail;
          return 1;
        },
        clearWatch: vi.fn(),
      },
    });
    fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>((url) =>
      Promise.resolve(String(url).endsWith('/location') ? jsonResponse({}, locationStatus) : jsonResponse(PAYLOAD)),
    );
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    if (originalGeolocation) Object.defineProperty(navigator, 'geolocation', originalGeolocation);
    else Reflect.deleteProperty(navigator, 'geolocation');
    localStorage.clear();
  });

  function deliverFix(): void {
    onFix?.({
      coords: { latitude: 45.4, longitude: -75.7, accuracy: 10 },
      timestamp: Date.now(),
    } as unknown as GeolocationPosition);
  }

  it('asks for the location and sends it only after the start button', async () => {
    TestBed.configureTestingModule({ providers: [CanvassStore] });
    const store = TestBed.inject(CanvassStore);
    await store.load(TOKEN);
    await vi.advanceTimersByTimeAsync(LOCATION_PING_INTERVAL_MS * 2);
    expect(onFix).toBeNull();
    expect(locationPosts()).toBe(0);
    expect(store.view()).toEqual({ kind: 'landing' });

    store.startShift();
    deliverFix();
    await vi.advanceTimersByTimeAsync(0);

    expect(store.view()).toEqual({ kind: 'list' });
    expect(store.locationSharing()).toBe(true);
    expect(locationPosts()).toBeGreaterThanOrEqual(1);
  });

  it('continues a started shift after a reload, for the same volunteer only', async () => {
    const reopen = async (session: string): Promise<CanvassStore> => {
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({ providers: [CanvassStore] });
      TestBed.inject(CompanionSessionService).saveSession(session, '2099-01-01T00:00:00Z');
      const store = TestBed.inject(CanvassStore);
      await store.load(TOKEN);
      return store;
    };
    (await reopen('session-one')).startShift();
    expect((await reopen('session-one')).view()).toEqual({ kind: 'list' });
    onFix = null;
    expect((await reopen('session-two')).view()).toEqual({ kind: 'landing' });
    expect(onFix).toBeNull();
  });

  it('location pings repeat every interval while the shift runs, then stop after end of shift', async () => {
    TestBed.configureTestingModule({ providers: [CanvassStore] });
    const store = TestBed.inject(CanvassStore);
    await store.load(TOKEN);
    store.startShift();
    deliverFix();

    await vi.advanceTimersByTimeAsync(LOCATION_PING_INTERVAL_MS * 2);
    const whileRunning = locationPosts();
    // Guard: the broadcast really was running, so "no more" below means something.
    expect(whileRunning).toBeGreaterThanOrEqual(2);

    await store.endShift();
    const atEnd = locationPosts();
    await vi.advanceTimersByTimeAsync(LOCATION_PING_INTERVAL_MS * LATER_INTERVALS);

    expect(locationPosts()).toBe(atEnd);
  });

  it('location pings stop when the store is destroyed', async () => {
    // A denied permission survives the geolocation service's own cleanup, and a failing
    // POST is never marked as reported, so only the store's timer decides whether pings
    // continue after teardown.
    locationStatus = 500;
    TestBed.configureTestingModule({ providers: [CanvassStore] });
    const store = TestBed.inject(CanvassStore);
    await store.load(TOKEN);
    store.startShift();
    onGeoError?.({ code: 1, message: 'denied' } as GeolocationPositionError);
    await vi.advanceTimersByTimeAsync(LOCATION_PING_INTERVAL_MS * 2);
    expect(locationPosts()).toBeGreaterThanOrEqual(2);

    TestBed.resetTestingModule();
    const atDestroy = locationPosts();
    await vi.advanceTimersByTimeAsync(LOCATION_PING_INTERVAL_MS * LATER_INTERVALS);

    expect(locationPosts()).toBe(atDestroy);
  });

  it('says once that location is off, and sends no position', async () => {
    TestBed.configureTestingModule({ providers: [CanvassStore] });
    const store = TestBed.inject(CanvassStore);
    await store.load(TOKEN);
    store.startShift();
    onGeoError?.({ code: 1, message: 'denied' } as GeolocationPositionError);
    await vi.advanceTimersByTimeAsync(LOCATION_PING_INTERVAL_MS * LATER_INTERVALS);

    const bodies = fetchMock.mock.calls.filter((c) => String(c[0]).endsWith('/location')).map((c) => c[1]?.body);
    expect(bodies).toEqual([JSON.stringify({ denied: true })]);
  });

  it('the organizer page polls on its interval and stops polling once destroyed', async () => {
    const organizerGets = (): number =>
      fetchMock.mock.calls.filter((c) => String(c[0]).includes('/api/companion/organizer/')).length;
    const fixture = TestBed.createComponent(OrganizerPage);
    fixture.componentRef.setInput('token', 'org-token');
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(0);
    const afterLoad = organizerGets();
    expect(afterLoad).toBe(1);

    await vi.advanceTimersByTimeAsync(ORGANIZER_POLL_MS * 2);
    expect(organizerGets()).toBe(afterLoad + 2);

    fixture.destroy();
    const atDestroy = organizerGets();
    await vi.advanceTimersByTimeAsync(ORGANIZER_POLL_MS * LATER_INTERVALS);

    expect(organizerGets()).toBe(atDestroy);
  });
});
