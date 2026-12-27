import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthService } from '../../../auth/auth-service';
import { CanvassingService } from '../../canvassing/services/canvassing-service';
import { PersonCanvassLiveCard } from './person-canvass-live';

const shift = (doors: number, open = true) => ({
  open: open
    ? {
        turf_id: '7',
        turf_name: 'North side',
        started_at: '2026-05-01T14:00:00Z',
        last_ping_at: null,
        precision: 'area',
        position: null,
        path: null,
      }
    : null,
  today: { doors, conversations: 2, support_ids: 1, distance_m: 900 },
});

describe('PersonCanvassLiveCard', () => {
  let fixture: ComponentFixture<PersonCanvassLiveCard>;
  const getPersonLive = vi.fn();
  const text = (): string => ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ').trim();

  const settle = async (ms = 0): Promise<void> => {
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(ms);
    fixture.detectChanges();
  };
  const open = async (role: string): Promise<void> => {
    TestBed.configureTestingModule({
      imports: [PersonCanvassLiveCard],
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: { getUserSignal: () => signal({ role }) } },
        { provide: CanvassingService, useValue: { getPersonLive } },
      ],
    });
    fixture = TestBed.createComponent(PersonCanvassLiveCard);
    fixture.componentRef.setInput('personId', 'p1');
    await settle();
  };

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-05-01T15:00:00Z') });
    getPersonLive.mockReset().mockResolvedValue(shift(12));
  });
  afterEach(() => vi.useRealTimers());

  it.each([
    ['owner', 1],
    ['admin', 1],
    ['user', 0],
    ['viewer', 0],
  ])('for a %s asks %i times where the person is', async (role, requests) => {
    await open(role);
    expect(getPersonLive).toHaveBeenCalledTimes(requests);
    expect(text().includes('OUT NOW')).toBe(requests === 1);
  });

  it('keeps asking while the shift is open, keeps its figures when one answer fails, and stops after it', async () => {
    await open('admin');
    getPersonLive.mockRejectedValueOnce(new Error('offline'));
    await settle(30_000);
    expect(text()).toContain('12Doors today');

    getPersonLive.mockResolvedValue(shift(15, false));
    await settle(30_000);
    expect(text()).toContain('15Doors today');
    expect(text()).not.toContain('OUT NOW');
    await settle(90_000);
    expect(getPersonLive).toHaveBeenCalledTimes(3);
  });

  it('does not show a late answer about the previous person', async () => {
    let answer: (value: unknown) => void = () => undefined;
    getPersonLive.mockReturnValueOnce(new Promise((resolve) => (answer = resolve))).mockResolvedValue(shift(3));
    await open('admin');
    fixture.componentRef.setInput('personId', 'p2');
    await settle();
    answer(shift(99));
    await settle();
    expect(getPersonLive.mock.calls).toEqual([['p1'], ['p2']]);
    expect(text()).toContain('3Doors today');
    expect(text()).not.toContain('99');
  });
});
