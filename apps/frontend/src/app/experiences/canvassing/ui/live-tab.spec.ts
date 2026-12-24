import { Component, input } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PcMap } from '@uxcommon/components/map/map';

import { CanvassingService } from '../services/canvassing-service';
import { CanvassLiveTab } from './live-tab';

@Component({ selector: 'pc-map', template: '' })
class MapStub {
  public readonly fitKey = input<unknown>();
  public readonly markers = input<unknown>();
  public readonly polylines = input<unknown>();
}

const AS_OF = '2026-12-22T18:00:00.000Z';
const minutesBefore = (minutes: number): string => new Date(Date.parse(AS_OF) - minutes * 60_000).toISOString();

function canvasser(name: string, last_ping_at: string | null) {
  return {
    shift_id: `shift-${name}`,
    person_id: `person-${name}`,
    name,
    turf_id: '1',
    turf_name: 'Turf 1',
    started_at: minutesBefore(60),
    last_ping_at,
    location_state: 'sharing',
    precision: 'street',
    position: null,
    path: null,
    doors: 0,
    conversations: 0,
    distance_m: 0,
    tape: [],
  };
}

function board(...canvassers: ReturnType<typeof canvasser>[]) {
  return {
    as_of: AS_OF,
    tape_start: minutesBefore(60),
    out_now: canvassers.length,
    last_shift_ended_at: null,
    canvassers,
    wrapped: [],
    turfs: [],
  };
}

// field2-10
describe('CanvassLiveTab: the "last ping" time in the header', () => {
  let getLive: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    getLive = vi.fn();
    TestBed.configureTestingModule({
      imports: [CanvassLiveTab],
      providers: [
        provideRouter([]),
        {
          provide: CanvassingService,
          useValue: { getLive, getTurfDetail: vi.fn().mockResolvedValue({ doors: [] }) },
        },
      ],
    }).overrideComponent(CanvassLiveTab, { remove: { imports: [PcMap] }, add: { imports: [MapStub] } });
  });

  afterEach(() => TestBed.resetTestingModule());

  it('is the newest ping, not the one of the canvasser listed first', async () => {
    getLive.mockResolvedValueOnce(board(canvasser('Ana', minutesBefore(1)), canvasser('Ben', minutesBefore(5))));
    getLive.mockResolvedValueOnce(board(canvasser('Ben', AS_OF), canvasser('Ana', minutesBefore(18))));
    const fixture = TestBed.createComponent(CanvassLiveTab);
    const tab = fixture.componentInstance;
    await fixture.whenStable();
    expect(tab['newestPing']()).toBe(minutesBefore(1));

    await tab['load']();
    expect(tab['canvassers']().map((c) => c.name)).toEqual(['Ana', 'Ben']);
    expect(tab['newestPing']()).toBe(AS_OF);
  });

  it('is empty when nobody has sent a location', async () => {
    getLive.mockResolvedValue(board(canvasser('Ana', null), canvasser('Ben', null)));
    const fixture = TestBed.createComponent(CanvassLiveTab);
    await fixture.whenStable();
    expect(fixture.componentInstance['canvassers']()).toHaveLength(2);
    expect(fixture.componentInstance['newestPing']()).toBeNull();
  });
});
