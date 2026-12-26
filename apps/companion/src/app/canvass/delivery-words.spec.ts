import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CompanionHousehold, CompanionTurfPayload } from '@common/companion';

import { CompanionSessionService } from '../gate/companion-api';
import { CanvassPage } from './canvass-page';
import { CanvassStore } from './canvass-store';
import type { CanvassView } from './canvass-store.types';

/** A volunteer who delivers yard signs must not be told to walk a turf or canvass a door. */

const door = (id: string, delivery_status: CompanionHousehold['delivery_status'], apt: string | null) =>
  ({
    id,
    walk_order: Number(id),
    address: apt ? `30 Elm St, ${apt}` : `${id} Elm St`,
    street: 'Elm St',
    street_num: apt ? '30' : id,
    apt,
    lat: 45.4,
    lng: -75.7,
    dnc: false,
    yard_sign: null,
    door_outcome: null,
    delivery_status,
    hh_survey: null,
    last_knock: null,
    people: [],
  }) satisfies CompanionHousehold;

const PAYLOAD: CompanionTurfPayload = {
  campaign_name: 'Vote Rivera',
  turf_id: '4',
  turf_name: 'Elm Street signs',
  canvasser_name: 'Jordan Rivera',
  mode: 'delivery',
  travel: 'walk',
  script: '',
  issues: [],
  expires_at: null,
  households: [
    door('10', 'pending', null),
    door('12', 'delivered', null),
    door('14', 'undeliverable', null),
    door('30', 'pending', '101'),
    door('31', 'pending', '102'),
  ],
  segment_claims: [],
};

const VIEWS: CanvassView[] = [
  { kind: 'landing' },
  { kind: 'list' },
  { kind: 'map' },
  { kind: 'me' },
  { kind: 'picker' },
  { kind: 'household', household_id: '10' },
  { kind: 'household', household_id: 'gone' },
  { kind: 'building', building_key: 'gone' },
];
const CANVASSING_WORDS = /\b(walk\w*|turfs?|canvass\w*|knock\w*)\b/i;

describe('the volunteer app on a delivery outing', () => {
  let fixture: ComponentFixture<CanvassPage>;
  let store: CanvassStore;

  async function settle(): Promise<void> {
    for (let i = 0; i < 5; i++) {
      fixture.detectChanges();
      await new Promise((resolve) => setTimeout(resolve));
    }
    fixture.detectChanges();
  }

  async function open(travel: 'walk' | 'drive'): Promise<void> {
    const choices = {
      may_roam: false,
      mine: [],
      available: [],
      boundary_label: 'Ward',
      boundary_label_plural: 'Wards',
    };
    vi.stubGlobal('fetch', (url: string) => {
      const body = url.includes('/access')
        ? { state: 'ready' }
        : url.includes('my-turfs')
          ? choices
          : { ...PAYLOAD, travel };
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
    });
    TestBed.configureTestingModule({ imports: [CanvassPage], providers: [provideRouter([])] });
    TestBed.inject(CompanionSessionService).saveSession('session-one', '2099-01-01T00:00:00Z');
    fixture = TestBed.createComponent(CanvassPage);
    fixture.componentRef.setInput('token', 'link-one');
    store = fixture.debugElement.injector.get(CanvassStore);
    await settle();
  }

  /** Everything the volunteer reads or hears. */
  function words(): string {
    const page: HTMLElement = fixture.nativeElement;
    const names = [...page.querySelectorAll('[aria-label]')].map((element) => element.getAttribute('aria-label'));
    return [page.textContent, ...names].join(' | ').replace(/\s+/g, ' ');
  }

  beforeEach(() => localStorage.clear());
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it.each(['walk', 'drive'] as const)('uses no canvassing words on any page (%s)', async (travel) => {
    await open(travel);
    for (const view of VIEWS) {
      store.view.set(view);
      await settle();
      expect(words(), view.kind).not.toMatch(CANVASSING_WORDS);
    }
  });

  it('starts with "Start delivering"', async () => {
    await open('walk');
    expect(words()).toContain('Signed in as Jordan Rivera');
    expect(words()).toContain('Start delivering');
  });

  it('shows on the map what happened to each delivery', async () => {
    await open('walk');
    store.view.set({ kind: 'map' });
    store.mapMode.set('results');
    await settle();
    for (const label of ['To deliver', 'Delivered', 'Couldn’t deliver']) expect(words()).toContain(label);
    expect(words()).not.toContain('Supporter');
  });
});
