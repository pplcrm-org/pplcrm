import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CompanionTurfPayload } from '@common/companion';

import { CompanionSessionService } from '../gate/companion-api';
import { CanvassPage } from './canvass-page';
import { CanvassStore } from './canvass-store';

// The turf screens have nothing to do with these tests, and drag in maps and forms.
const stub = vi.hoisted(() => async (name: string, selector: string) => {
  const { Component } = await import('@angular/core');
  return { [name]: Component({ selector, template: '' })(class {}) };
});
vi.mock('./canvass-building', () => stub('CanvassBuilding', 'pc-canvass-building'));
vi.mock('./canvass-household', () => stub('CanvassHousehold', 'pc-canvass-household'));
vi.mock('./canvass-list', () => stub('CanvassList', 'pc-canvass-list'));
vi.mock('./canvass-map', () => stub('CanvassMap', 'pc-canvass-map'));
vi.mock('./canvass-survey', () => stub('CanvassSurvey', 'pc-canvass-survey'));
vi.mock('./canvass-turf-picker', () => stub('CanvassTurfPicker', 'pc-canvass-turf-picker'));
vi.mock('./delivery-household', () => stub('DeliveryHousehold', 'pc-delivery-household'));
vi.mock('./drive-list', () => stub('DriveList', 'pc-drive-list'));
vi.mock('./gotv-household', () => stub('GotvHousehold', 'pc-gotv-household'));

/** What the volunteer reads when there is no signal, from the gate to the end of the shift. */

const PAYLOAD: CompanionTurfPayload = {
  campaign_name: 'Vote Rivera',
  turf_id: '4',
  turf_name: 'Turf 4',
  canvasser_name: 'Jordan Rivera',
  script: '',
  issues: [],
  expires_at: null,
  households: ['10', '11'].map((id) => ({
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
  })),
  segment_claims: [],
};

function json(body: unknown): Response {
  return { ok: true, status: 200, json: () => Promise.resolve(body) } as unknown as Response;
}

describe('CanvassPage with no signal', () => {
  let online: boolean;
  let access: string;
  let fixture: ComponentFixture<CanvassPage>;
  let store: CanvassStore;

  async function open(token: string): Promise<void> {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ imports: [CanvassPage], providers: [provideRouter([])] });
    const session = TestBed.inject(CompanionSessionService);
    if (session.sessionToken() == null) session.saveSession('session-one', '2099-01-01T00:00:00Z');
    fixture = TestBed.createComponent(CanvassPage);
    fixture.componentRef.setInput('token', token);
    store = fixture.debugElement.injector.get(CanvassStore);
    await settle();
  }

  async function settle(): Promise<void> {
    for (let i = 0; i < 5; i++) {
      fixture.detectChanges();
      await new Promise((resolve) => setTimeout(resolve));
    }
    fixture.detectChanges();
  }

  const text = (): string => String(fixture.nativeElement.textContent).replace(/\s+/g, ' ');

  beforeEach(() => {
    localStorage.clear();
    online = true;
    access = 'ready';
    vi.stubGlobal('fetch', (url: string) => {
      if (!online) return Promise.reject(new TypeError('no connection'));
      return Promise.resolve(json(url.includes('/access') ? { state: access } : PAYLOAD));
    });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('counts the waiting results in words that fit 0, 1 and 2, and opens after a reload', async () => {
    await open('link-one');
    online = false;
    await open('link-one');
    expect(text()).toContain('No signal, no results waiting');
    expect(text()).toContain('You’re assigned Turf 4');

    store.doorOutcome('10', 'refused');
    await settle();
    expect(text()).toContain('No signal, 1 result waiting');
    expect(text()).toContain('Keep working. Your results are sent when the signal returns.');

    store.doorOutcome('11', 'refused');
    await settle();
    expect(text()).toContain('No signal, 2 results waiting');
  });

  it('says how many results are waiting when the turf cannot be opened', async () => {
    await open('link-one');
    online = false;
    store.doorOutcome('10', 'refused');
    await settle();

    await open('link-two');

    expect(text()).toContain('No signal, 1 result waiting');
    expect(text()).toContain('We couldn’t open this page');
    expect(text()).not.toContain('Alder St');
  });

  it('deletes the turf when the gate is refused, and says the result is still here', async () => {
    await open('link-one');
    online = false;
    store.doorOutcome('10', 'refused');
    await settle();
    online = true;
    access = 'dead';

    await open('link-one');

    expect(localStorage.getItem('pc-canvass-turf')).toBeNull();
    expect(text()).toContain('1 result is waiting on this phone. To send it, tap Continue where you left off.');
  });

  it('says what stayed on the phone once the shift has ended', async () => {
    await open('link-one');
    online = false;
    store.doorOutcome('10', 'refused');
    await settle();
    await store.endShift();
    await settle();

    expect(text()).toContain('This phone is signed out, and the names and addresses are deleted from it.');
    expect(text()).toContain('1 result has not reached pplCRM. To send it, sign in here again.');
    expect(text()).not.toContain('Alder St');
  });

  it('states on the Me tab what this phone keeps, and no longer says that nothing stays', async () => {
    await open('link-one');
    store.view.set({ kind: 'me' });
    await settle();
    expect(text()).toContain('It keeps a copy of the names and addresses on your list');
    expect(text()).toContain('Results that have not been sent stay on this phone');
    expect(text()).not.toContain('No voter data stays');
  });

  it('warns when the browser stores nothing', async () => {
    await open('link-one');
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    await store.refresh(true);
    await settle();
    expect(text()).toContain('This phone can’t store your list. Keep this page open.');

    online = false;
    store.doorOutcome('10', 'refused');
    await settle();
    setItem.mockRestore();
    expect(text()).toContain('This phone can’t store your results. Keep this page open until they are sent.');
  });

  it('offers to continue here when another tab took over', async () => {
    await open('link-one');
    localStorage.setItem('pc-canvass-tab', 'another-tab');
    window.dispatchEvent(new StorageEvent('storage', { key: 'pc-canvass-tab' }));
    await settle();
    expect(text()).toContain('Use one tab at a time. Go to the other tab, or continue here.');
    expect(text()).not.toContain('You’re assigned Turf 4');
  });
});
