import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CompanionTurfPayload } from '@common/companion';

import { CompanionSessionService } from '../gate/companion-api';
import { CanvassStore } from './canvass-store';
import { CanvassTurfPicker } from './canvass-turf-picker';

/** Starting on a turf that nobody assigned to the volunteer: what each answer of the server leads to. */

const FREE_TURF = { turf_id: '9', name: 'Turf 9', attempted: 0, doors: 12, canvassers: 0, campaign_name: null };

const PAYLOAD: CompanionTurfPayload = {
  campaign_name: 'Vote Rivera',
  turf_id: '9',
  turf_name: 'Turf 9',
  canvasser_name: 'Jordan Rivera',
  script: '',
  issues: [],
  expires_at: null,
  households: [],
  segment_claims: [],
};

describe('CanvassTurfPicker', () => {
  let fixture: ComponentFixture<CanvassTurfPicker>;
  let store: CanvassStore;
  let session: CompanionSessionService;
  let mayRoam: boolean;
  let answer: () => Promise<Response>;
  let claims: string[];

  const reply = (body: unknown, status = 200): Promise<Response> =>
    Promise.resolve(new Response(JSON.stringify(body), { status }));

  beforeEach(() => {
    localStorage.clear();
    mayRoam = true;
    claims = [];
    answer = () => reply({ ok: true });
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        if (url.endsWith('/my-turfs')) {
          return reply({ may_roam: mayRoam, mine: [], available: [FREE_TURF], boundary_label: 'Ward' });
        }
        if (url.endsWith('/claim')) {
          claims.push(String(init?.body));
          return answer();
        }
        return reply(PAYLOAD);
      }),
    );
    TestBed.configureTestingModule({ imports: [CanvassTurfPicker], providers: [CanvassStore] });
    store = TestBed.inject(CanvassStore);
    session = TestBed.inject(CompanionSessionService);
    session.saveSession('device-session', '2999-01-01T00:00:00Z');
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  async function open(): Promise<void> {
    fixture = TestBed.createComponent(CanvassTurfPicker);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect((fixture.nativeElement as HTMLElement).querySelector('pc-loading-block')).toBeNull();
    });
  }

  const text = (): string => String(fixture.nativeElement.textContent).replace(/\s+/g, ' ');

  function turfButton(): HTMLButtonElement | undefined {
    const all = [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')];
    return all.find((b) => b.textContent?.includes(FREE_TURF.name));
  }

  it('starts on the turf with one request, however often it is tapped, and opens its first screen', async () => {
    await open();
    turfButton()?.click();
    turfButton()?.click();
    await vi.waitFor(() => expect(store.payload()?.turf_id).toBe('9'));
    expect(claims).toEqual([JSON.stringify({ turf_id: '9' })]);
    // That screen says what is shared, before the phone asks for the location.
    expect(store.view()).toEqual({ kind: 'landing' });
  });

  it('shows why the server refused, and keeps the volunteer signed in', async () => {
    answer = () => reply({ error: 'Your organizer assigns turfs here.' }, 403);
    await open();
    turfButton()?.click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(text()).toContain('Your organizer assigns turfs here.');
    });
    expect({ payload: store.payload(), expired: store.sessionExpired(), token: session.sessionToken() }).toEqual({
      payload: null,
      expired: false,
      token: 'device-session',
    });
  });

  it('goes back to signing in when the session has ended', async () => {
    answer = () => reply({ error: 'Sign in again.' }, 401);
    await open();
    turfButton()?.click();
    await vi.waitFor(() => expect(store.sessionExpired()).toBe(true));
    expect(session.sessionToken()).toBeNull();
  });

  it('says so when there was no connection, and can be tapped again', async () => {
    answer = () => Promise.reject(new TypeError('no connection'));
    await open();
    turfButton()?.click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(text()).toContain('Check your connection and try again.');
    });
    answer = () => reply({ ok: true });
    turfButton()?.click();
    await vi.waitFor(() => expect(store.payload()?.turf_id).toBe('9'));
  });

  it('offers no turf to start on when the organizer assigns them', async () => {
    mayRoam = false;
    await open();
    expect(text()).toContain('Check again');
    expect(turfButton()).toBeUndefined();
  });
});
