import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CompanionSegmentClaim, LatLng } from '@common/companion';

import type { CanvassSegment } from './canvass-derive';
import { CanvassSegmentPicker } from './canvass-segment-picker';
import { CanvassStore } from './canvass-store';
import { GeoPosition } from './geo-position';
import { outingWords } from './outing-words';

function street(key: string, centroid: LatLng | null, attempted = 0): CanvassSegment {
  return { key, street: key, doors: 2, attempted, minWalkOrder: 1, centroid };
}

function claim(canvasser_name: string): CompanionSegmentClaim {
  return { street_key: 'Near', street: 'Near', canvasser_name, claimed_at: '', mine: false };
}

describe('CanvassSegmentPicker', () => {
  const coords = signal<LatLng | null>(null);
  const claims = signal(new Map<string, CompanionSegmentClaim[]>());
  const chooseSegment = vi.fn();
  const request = vi.fn();
  let fixture: ComponentFixture<CanvassSegmentPicker>;
  let closed: number;

  const text = (): string => String(fixture.nativeElement.textContent).replace(/\s+/g, ' ');

  beforeEach(async () => {
    vi.resetAllMocks();
    coords.set(null);
    claims.set(new Map());
    closed = 0;
    const segments = signal([
      street('No place', null, 2),
      street('Far', { lat: 45.6, lng: -73.6 }),
      street('Near', { lat: 45.501, lng: -73.6 }),
    ]);
    const store = {
      segments,
      claimsByStreet: claims,
      segmentKey: signal(null),
      segment: signal(null),
      words: () => outingWords('canvass', 'walk'),
      stats: signal({ doors_attempted: 2, doors_total: 6 }),
      chooseSegment,
    };
    TestBed.configureTestingModule({
      providers: [
        { provide: CanvassStore, useValue: store },
        { provide: GeoPosition, useValue: { coords, state: signal('prompt'), request } },
      ],
    });
    fixture = TestBed.createComponent(CanvassSegmentPicker);
    fixture.componentInstance.closed.subscribe(() => closed++);
    await fixture.whenStable();
  });

  it('lists streets in walk order with the total for the whole turf', () => {
    expect(text()).toContain('Streets in the suggested order');
    expect(text()).toContain('0 of 2 doors attempted');
    expect(text()).toContain('2 of 6 attempted across the whole turf.');
    expect(text().indexOf('No place')).toBeLessThan(text().indexOf('Far'));
  });

  it('puts the nearest street first once the phone has a position, without choosing it', async () => {
    coords.set({ lat: 45.5, lng: -73.6 });
    await fixture.whenStable();
    expect(text()).toContain('Streets nearest you');
    expect(text().indexOf('Near ')).toBeLessThan(text().indexOf('Far'));
    expect(text()).toContain('111 m');
    expect(text()).toContain('11.1 km');
    expect(chooseSegment).not.toHaveBeenCalled();
  });

  it('chooses the nearest street only after being asked to find it', async () => {
    fixture.componentInstance['findMe']();
    expect(request).toHaveBeenCalled();
    coords.set({ lat: 45.5, lng: -73.6 });
    await fixture.whenStable();
    expect(chooseSegment).toHaveBeenCalledExactlyOnceWith('Near');
    expect(closed).toBe(1);
  });

  it('chooses the street that was tapped', () => {
    const row = [...fixture.nativeElement.querySelectorAll('button')].find((b) => b.textContent?.includes('Far'));
    row?.click();
    expect(chooseSegment).toHaveBeenCalledWith('Far');
    expect(closed).toBe(1);
  });

  it('names the others on a street', async () => {
    const people = ['Sam Osei', 'Dana Lee', 'Ana Ruiz'].map(claim);
    for (const [n, line] of [
      [1, 'Sam is here'],
      [2, 'Sam and Dana are here'],
      [3, 'Sam, Dana and 1 more are here'],
    ] as const) {
      claims.set(new Map([['Near', people.slice(0, n)]]));
      await fixture.whenStable();
      expect(text()).toContain(line);
    }
  });
});
