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

  const text = (el: HTMLElement): string => (el.textContent ?? '').replace(/\s+/g, ' ');
  const turf = (name: string, status: string) => ({
    id: name,
    name,
    centroid_lat: null,
    centroid_lng: null,
    door_count: 10,
    attempted: 0,
    status,
    nearest_crew: null,
  });

  it('counts only turfs with nobody assigned as waiting, and names the others "not started today"', async () => {
    getLive.mockResolvedValue({
      ...board(),
      turfs: [turf('Elm', 'waiting'), turf('Oak', 'not_started'), turf('Fir', 'not_started')],
    });
    const fixture = TestBed.createComponent(CanvassLiveTab);
    await fixture.whenStable();
    fixture.detectChanges();
    const shown = text(fixture.nativeElement);
    expect(shown).toContain('1 turf waiting for a canvasser');
    expect(shown).toContain('Not started today');
    expect(shown).toContain('Oak, Fir');
  });

  it('says the board could not be loaded, and loads it on Try again', async () => {
    getLive.mockRejectedValueOnce(new Error('offline'));
    const fixture = TestBed.createComponent(CanvassLiveTab);
    const el = fixture.nativeElement as HTMLElement;
    await fixture.whenStable();
    fixture.detectChanges();
    expect(text(el)).toContain('We couldn’t load the live board.');

    getLive.mockResolvedValue(board(canvasser('Ana', AS_OF)));
    Array.from(el.querySelectorAll('button'))
      .find((b) => b.textContent?.trim() === 'Try again')
      ?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(text(el)).toContain('Ana');
    expect(text(el)).not.toContain('We couldn’t load the live board.');
  });

  it('keeps the board and says it is not up to date when a refresh fails', async () => {
    getLive.mockResolvedValueOnce(board(canvasser('Ana', AS_OF)));
    const fixture = TestBed.createComponent(CanvassLiveTab);
    await fixture.whenStable();
    getLive.mockRejectedValueOnce(new Error('offline'));
    await fixture.componentInstance['load']();
    fixture.detectChanges();
    const shown = text(fixture.nativeElement);
    expect(shown).toContain('Ana');
    expect(shown).toContain('We couldn’t refresh');
  });
});
