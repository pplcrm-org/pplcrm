import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { TurfMode } from '@common/companion';

import { CanvassMe } from './canvass-me';
import { CanvassStore } from './canvass-store';
import { outingWords, type OutingWords } from './outing-words';

const NOW = new Date('2026-06-01T12:00:00Z');
const MINUTE = 60_000;

/** What the Me tab shows for each state of the store. */
describe('CanvassMe view', () => {
  const state = {
    blocked: signal<{ entry: { label: string; op: { op_id: string } }; reason: string; retryable: boolean }[]>([]),
    households: signal<{ delivery_status: string }[]>([]),
    lastSyncedAt: signal<Date | null>(null),
    locationSharing: signal(false),
    mode: signal<TurfMode>('canvass'),
    words: (): OutingWords => outingWords(state.mode(), 'walk'),
    myDoorCount: signal(0),
    othersWaiting: signal(0),
    payload: signal({ campaign_name: 'Vote Rivera', canvasser_name: 'Jordan Rivera', turf_name: 'Turf 4' }),
    queue: signal<unknown[]>([]),
    resultsNotSaved: signal(false),
    syncStatus: signal('idle'),
    unsyncedCount: signal(0),
    workOffline: signal(false),
    stats: signal({
      already_voted: 3,
      contact_rate: 50,
      conversations: 4,
      doors_attempted: 8,
      doors_total: 20,
      supporters: 2,
      top_issues: [],
    }),
    discardBlocked: vi.fn(),
    flush: vi.fn(() => Promise.resolve()),
    retryBlocked: vi.fn(() => Promise.resolve()),
    setWorkOffline: vi.fn(),
  };
  let fixture: ComponentFixture<CanvassMe>;

  const text = (): string => String(fixture.nativeElement.textContent).replace(/\s+/g, ' ');

  function button(label: string): HTMLButtonElement {
    const host: HTMLElement = fixture.nativeElement;
    const found = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(label));
    if (!found) throw new Error(`no button "${label}"`);
    return found;
  }

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    state.lastSyncedAt.set(null);
    state.mode.set('canvass');
    state.blocked.set([]);
    state.queue.set([]);
    state.syncStatus.set('idle');
    state.unsyncedCount.set(0);
    state.othersWaiting.set(0);
    TestBed.configureTestingModule({ providers: [{ provide: CanvassStore, useValue: state }] });
    fixture = TestBed.createComponent(CanvassMe);
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture.destroy();
    vi.useRealTimers();
  });

  it('says what stays on the phone and for how long', () => {
    expect(text()).toContain('It keeps a copy of the names and addresses on your list');
    expect(text()).toContain('Ending your shift signs this phone out and deletes that copy.');
    expect(text()).not.toContain('No voter data stays');
  });

  it('names the sync state, and never says up to date while something is unsent', () => {
    expect(text()).toContain('Up to date');
    expect(text()).toContain('Nothing is waiting to be sent');
    for (const [status, label] of [
      ['offline', 'No signal'],
      ['syncing', 'Syncing…'],
      ['error', 'Couldn’t sync'],
    ] as const) {
      state.syncStatus.set(status);
      fixture.detectChanges();
      expect(text()).toContain(label);
    }
    state.syncStatus.set('idle');
    state.queue.set([{ label: '10 Alder St', op: { op_id: 'a' } }]);
    fixture.detectChanges();
    expect(text()).toContain('Waiting to sync');
    button('Sync now').click();
    expect(state.flush).toHaveBeenCalledWith(true);
  });

  it('says how long ago the phone last synced', () => {
    for (const [minutes, label] of [
      [0, 'Last synced just now'],
      [5, 'Last synced 5 min ago'],
      [60, 'Last synced 1 hour ago'],
      [180, 'Last synced 3 hours ago'],
    ] as const) {
      state.lastSyncedAt.set(new Date(NOW.getTime() - minutes * MINUTE));
      fixture.detectChanges();
      expect(text()).toContain(label);
    }
  });

  it('lists results that were refused, to discard or try again', () => {
    state.blocked.set([{ entry: { label: '10 Alder St', op: { op_id: 'a' } }, reason: 'Not saved.', retryable: true }]);
    state.unsyncedCount.set(1);
    fixture.detectChanges();
    expect(text()).toContain('1 result is still on this phone.');
    expect(text()).toContain('Nothing waiting to sync');
    button('Discard this one').click();
    expect(state.discardBlocked).toHaveBeenCalledWith('a');
    button('Try it again (1)').click();
    expect(state.retryBlocked).toHaveBeenCalled();
  });

  it('counts another volunteer’s unsent results separately', () => {
    state.othersWaiting.set(2);
    fixture.detectChanges();
    expect(text()).toContain(
      'Another volunteer left 2 unsent results on this phone. To send them, that volunteer must sign in here.',
    );
  });

  it('counts a delivery outing by its deliveries, and a voting shift by its reminders', () => {
    state.mode.set('delivery');
    state.households.set(['delivered', 'undeliverable', 'pending'].map((delivery_status) => ({ delivery_status })));
    fixture.detectChanges();
    expect(text()).toContain('Couldn’t deliver');
    expect(text()).toContain('Still waiting');
    state.mode.set('gotv');
    fixture.detectChanges();
    expect(text()).toContain('Reminded to vote');
  });

  it('holds results when the volunteer chooses to work offline', () => {
    const toggle: HTMLInputElement = fixture.nativeElement.querySelector('input[type="checkbox"]');
    toggle.checked = true;
    toggle.dispatchEvent(new Event('change'));
    expect(state.setWorkOffline).toHaveBeenCalledWith(true);
  });
});
