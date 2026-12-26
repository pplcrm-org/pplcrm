import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CompanionOpAck, CompanionTurfPayload } from '@common/companion';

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
vi.mock('./delivery-household', () => stub('DeliveryHousehold', 'pc-delivery-household'));
vi.mock('./drive-list', () => stub('DriveList', 'pc-drive-list'));
vi.mock('./gotv-household', () => stub('GotvHousehold', 'pc-gotv-household'));

const PAYLOAD: CompanionTurfPayload = {
  campaign_name: 'Vote Rivera',
  turf_id: '4',
  turf_name: 'Turf 4',
  canvasser_name: 'Jordan Rivera',
  volunteer_id: '70',
  script: '',
  issues: [],
  expires_at: null,
  households: [
    {
      id: '10',
      walk_order: 1,
      address: '10 Alder St',
      street: 'Alder St',
      street_num: '10',
      apt: null,
      lat: null,
      lng: null,
      dnc: false,
      yard_sign: null,
      door_outcome: null,
      hh_survey: null,
      last_knock: null,
      people: [],
    },
  ],
  segment_claims: [],
};

function json(body: unknown, status = 200): Response {
  return { ok: status === 200, status, json: () => Promise.resolve(body) } as unknown as Response;
}

/** What a volunteer can still see and do about unsent results once their turf is closed (O1:OFF-2). */
describe('CanvassPage with unsent results and no turf', () => {
  let server: 'up' | 'down' | 'busy' | 'removed';
  let volunteer: string;
  let fixture: ComponentFixture<CanvassPage>;
  let store: CanvassStore;

  async function settle(): Promise<void> {
    for (let i = 0; i < 5; i++) {
      fixture.detectChanges();
      await new Promise((resolve) => setTimeout(resolve));
    }
    fixture.detectChanges();
  }

  async function open(token: string | undefined, session?: string): Promise<void> {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ imports: [CanvassPage] });
    if (session) TestBed.inject(CompanionSessionService).saveSession(session, '2099-01-01T00:00:00Z');
    fixture = TestBed.createComponent(CanvassPage);
    fixture.componentRef.setInput('token', token);
    store = fixture.debugElement.injector.get(CanvassStore);
    await settle();
  }

  const text = (): string => String(fixture.nativeElement.textContent).replace(/\s+/g, ' ');
  const button = (label: string): HTMLButtonElement => {
    const buttons = [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')];
    const found = buttons.find((b) => b.textContent?.trim() === label);
    if (!found) throw new Error(`No button "${label}"`);
    return found;
  };

  beforeEach(async () => {
    localStorage.clear();
    server = 'up';
    volunteer = '70';
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
      if (server === 'down') return Promise.reject(new TypeError('no connection'));
      if (url.includes('/access')) return Promise.resolve(json({ state: 'ready' }));
      if (url.endsWith('/my-turfs')) {
        return Promise.resolve(json({ may_roam: false, mine: [], available: [], volunteer_id: volunteer }));
      }
      if (url.endsWith('/results')) {
        if (server === 'busy') return Promise.resolve(json({}, 503));
        if (server === 'up') {
          const { ops } = JSON.parse(String(init?.body)) as { ops: { op_id: string }[] };
          return Promise.resolve(
            json({ acks: ops.map((o): CompanionOpAck => ({ op_id: o.op_id, status: 'applied' })) }),
          );
        }
      }
      if (server !== 'up') return Promise.resolve(json({ error: 'You are not assigned to these doors.' }, 404));
      return Promise.resolve(json(PAYLOAD));
    });
    await open('link-one', 'session-one');
    // One result recorded with no signal; meanwhile the organizer takes the turf away.
    server = 'down';
    store.doorOutcome('10', 'refused');
    await settle();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('control: shows the held result while a turf is open', async () => {
    server = 'removed';
    await store.flush(true);
    await settle();
    expect(text()).toContain('We couldn’t sync 1 result');
  });

  it('names the result and the reason on the screen that says the turf is closed, and sends it again', async () => {
    server = 'removed';
    await store.refresh(true);
    await settle();
    expect(text()).toContain('We couldn’t load your assignment');
    expect(text()).toContain('We couldn’t sync 1 result. It is still on this phone.');
    expect(text()).toContain('Refused · 10 Alder St');
    expect(text()).toContain('You are not assigned to these doors.');

    server = 'up';
    button('Try it again (1)').click();
    await settle();
    expect(store.unsyncedCount()).toBe(0);
    expect(text()).not.toContain('couldn’t sync');
  });

  it('says how many results are still waiting to be sent', async () => {
    server = 'busy';
    await store.refresh(true);
    await settle();
    expect(text()).toContain('We couldn’t load your assignment');
    expect(text()).toContain('1 result is waiting to be sent.');
  });

  it('offers the held result on the screen for choosing another turf', async () => {
    server = 'removed';
    await store.refresh(true);
    await settle();
    button('Choose another assignment').click();
    await settle();
    expect(text()).toContain('Choose where to help');
    expect(text()).toContain('We couldn’t sync 1 result. It is still on this phone.');
    button('Discard this one').click();
    await settle();
    expect(store.unsyncedCount()).toBe(0);
  });

  it.each([
    ['shows it to the same volunteer after a new sign-in with no turf left', '70', true],
    ['does not show it to another volunteer', '71', false],
  ])('%s', async (_name, who, shown) => {
    server = 'removed';
    await store.refresh(true);
    volunteer = who;
    await open(undefined, 'session-two');
    expect(text()).toContain('Choose where to help');
    expect(text().includes('10 Alder St')).toBe(shown);

    // A link to a turf that is gone names nobody, so nothing is shown there.
    await open('link-two', 'session-three');
    expect(text()).toContain('We couldn’t load your assignment');
    expect(text()).not.toContain('10 Alder St');
    expect(store.storedResultCount()).toBe(1);
  });
});
