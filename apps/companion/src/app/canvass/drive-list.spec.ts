import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CompanionHousehold } from '@common/companion';

import { CanvassStore } from './canvass-store';
import { DriveList } from './drive-list';

/** The stops of a delivery outing: the driving order that the office stored, and the leg sent to the map. */

function stop(id: number, walk_order: number, over: Partial<CompanionHousehold> = {}): CompanionHousehold {
  return {
    id: String(id),
    walk_order,
    address: `${id} Alder St`,
    street: 'Alder St',
    street_num: String(id),
    apt: null,
    lat: walk_order,
    lng: -75,
    dnc: false,
    yard_sign: null,
    door_outcome: null,
    hh_survey: null,
    last_knock: null,
    people: [],
    delivery_status: 'pending',
    ...over,
  };
}

describe('DriveList', () => {
  let fixture: ComponentFixture<DriveList>;
  const openWindow = vi.fn();

  beforeEach(() => {
    localStorage.clear();
    openWindow.mockClear();
    vi.stubGlobal('open', openWindow);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.unstubAllGlobals();
  });

  function show(households: CompanionHousehold[]): void {
    TestBed.configureTestingModule({ imports: [DriveList], providers: [CanvassStore] });
    TestBed.inject(CanvassStore).payload.set({
      campaign_name: 'Vote Rivera',
      turf_id: '4',
      turf_name: 'Outing 4',
      canvasser_name: 'Jordan Rivera',
      script: '',
      issues: [],
      expires_at: null,
      mode: 'delivery',
      travel: 'drive',
      households,
      segment_claims: [],
    });
    fixture = TestBed.createComponent(DriveList);
    fixture.detectChanges();
  }

  function press(text: string): void {
    const all = [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')];
    const button = all.find((b) => b.textContent?.includes(text));
    if (!button) throw new Error(`No button "${text}"`);
    button.click();
  }

  it('lists every stop in the stored driving order', () => {
    show([stop(12, 3), stop(10, 1), stop(11, 2)]);
    const shown = [...String(fixture.nativeElement.textContent).matchAll(/(\d+) Alder St/g)].map((m) => m[1]);
    expect(shown).toEqual(['10', '11', '12']);
  });

  it('sends the next ten open stops to the map, in that order and without the delivered ones', () => {
    const later = Array.from({ length: 11 }, (_, i) => stop(100 + i, 3 + i));
    show([...later.reverse(), stop(11, 2, { lat: null }), stop(10, 1, { delivery_status: 'delivered' })]);
    press('Open the next 10 stops in Google Maps');

    expect(openWindow).toHaveBeenCalledOnce();
    const params = new URL(String(openWindow.mock.lastCall?.[0])).searchParams;
    expect(params.get('waypoints')?.split('|')).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11].map((lat) => `${lat},-75`));
    expect(params.get('destination')).toBe('12,-75');
  });
});
