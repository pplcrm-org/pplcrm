import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CompanionHousehold, CompanionPerson, CompanionTurfPayload, TurfMode } from '@common/companion';

import { performQuickAction, showQuickActionsFor } from './canvass-quick-actions';
import { CanvassStore } from './canvass-store';

/** Whom a one-tap answer on a list row is recorded for, and which doors offer one at all. */

function person(id: string, over: Partial<CompanionPerson> = {}): CompanionPerson {
  return {
    id,
    name: `Resident ${id}`,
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

function door(people: CompanionPerson[], over: Partial<CompanionHousehold> = {}): CompanionHousehold {
  return {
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
    people,
    ...over,
  };
}

function turf(household: CompanionHousehold): CompanionTurfPayload {
  return {
    campaign_name: 'Vote Rivera',
    turf_id: '4',
    turf_name: 'Turf 4',
    canvasser_name: 'Jordan Rivera',
    script: '',
    issues: [],
    expires_at: null,
    households: [household],
    segment_claims: [],
  };
}

describe('one-tap answers on a list row', () => {
  let store: CanvassStore;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({ providers: [CanvassStore] });
    store = TestBed.inject(CanvassStore);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  /** The answer stays on the phone, because the signal is gone once the turf is open. */
  async function tap(h: CompanionHousehold, action: 'supporter' | 'already_voted'): Promise<void> {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(JSON.stringify(turf(h))))),
    );
    await store.load('link');
    store.online.set(false);
    performQuickAction(store, h, action);
  }

  const recordedFor = (): unknown[] => store.queue().map(({ op }) => 'person_id' in op.payload && op.payload.person_id);

  it('are recorded for the only resident who can be spoken to', async () => {
    await tap(door([person('1'), person('2', { dnc: true }), person('3', { deceased: true })]), 'supporter');
    expect(recordedFor()).toEqual(['1']);
  });

  it('are recorded for the household, not for a resident who asked not to be contacted', async () => {
    await tap(door([person('2', { dnc: true })]), 'supporter');
    expect(recordedFor()).toEqual([null]);
  });

  it('are recorded for the household when several residents can be spoken to', async () => {
    await tap(door([person('1'), person('4')]), 'supporter');
    expect(recordedFor()).toEqual([null]);
  });

  describe('"Already voted"', () => {
    it('is recorded for the one resident', async () => {
      await tap(door([person('1')]), 'already_voted');
      expect(recordedFor()).toEqual(['1']);
    });

    it('opens the door instead when it does not say whose ballot it was', async () => {
      await tap(door([person('1'), person('4')]), 'already_voted');
      expect(store.queue()).toEqual([]);
      expect(store.view()).toEqual({ kind: 'household', household_id: '10' });
    });
  });

  it.each<[TurfMode, Partial<CompanionHousehold>]>([
    ['canvass', {}],
    ['gotv', {}],
    ['delivery', { delivery_status: 'pending' }],
  ])('are offered on a %s turf, but not at a do-not-contact door', (mode, over) => {
    expect(showQuickActionsFor(mode, door([], over))).toBe(true);
    expect(showQuickActionsFor(mode, door([], { ...over, dnc: true }))).toBe(false);
  });
});
