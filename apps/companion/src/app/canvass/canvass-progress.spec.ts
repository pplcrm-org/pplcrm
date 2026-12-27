import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CompanionHousehold, CompanionTurfPayload } from '@common/companion';

import { CanvassProgress } from './canvass-progress';
import { CanvassStore } from './canvass-store';

function door(id: number, over: Partial<CompanionHousehold> = {}): CompanionHousehold {
  return {
    id: String(id),
    walk_order: id,
    address: `${id} Alder St`,
    street: 'Alder St',
    street_num: String(id),
    apt: null,
    lat: null,
    lng: null,
    dnc: false,
    yard_sign: null,
    door_outcome: null,
    hh_survey: null,
    last_knock: null,
    people: [],
    ...over,
  };
}

describe('CanvassProgress', () => {
  let store: CanvassStore;
  let turf: CompanionTurfPayload;
  let fixture: ComponentFixture<CanvassProgress>;

  const host = (): HTMLElement => fixture.nativeElement;
  const playing = (): boolean => host().classList.contains('playing');

  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal('fetch', (_url: string, init?: RequestInit) => {
      let body: unknown = { ok: true };
      if (init?.method !== 'POST') body = turf;
      else if (typeof init.body === 'string' && init.body.includes('"ops"')) {
        const { ops } = JSON.parse(init.body) as { ops: { op_id: string }[] };
        body = { acks: ops.map((op) => ({ op_id: op.op_id, status: 'applied' })) };
      }
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
    });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.unstubAllGlobals();
  });

  function setDoors(households: CompanionHousehold[]): void {
    turf = {
      campaign_name: 'Vote Rivera',
      turf_id: '4',
      turf_name: 'Turf 4',
      canvasser_name: 'Jordan Rivera',
      script: '',
      issues: [],
      expires_at: null,
      mode: 'canvass',
      travel: 'walk',
      households,
      segment_claims: [],
    };
  }

  function open(): void {
    fixture = TestBed.createComponent(CanvassProgress);
    for (const [name, value] of Object.entries({ line: 'Doors', label: 'Progress', value: 1, max: 2 }))
      fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
  }

  async function show(households: CompanionHousehold[]): Promise<void> {
    TestBed.configureTestingModule({ imports: [CanvassProgress], providers: [CanvassStore] });
    store = TestBed.inject(CanvassStore);
    setDoors(households);
    await store.load('tok');
    open();
  }

  it('says nothing about finishing while a door is left', async () => {
    await show([door(1), door(2)]);
    store.doorOutcome('1', 'no_answer');
    fixture.detectChanges();
    expect(host().textContent).not.toContain('finished');
    expect(playing()).toBe(false);
  });

  it('celebrates the last door and thanks the volunteer by name', async () => {
    await show([door(1, { door_outcome: 'no_answer' }), door(2)]);
    store.doorOutcome('2', 'no_answer');
    fixture.detectChanges();
    expect(host().textContent).toContain('Turf finished');
    expect(host().textContent).toContain('Thank you, Jordan. You did 1 door.');
    expect(playing()).toBe(true);
  });

  it('celebrates when the list opens after the last door was recorded on another screen', async () => {
    await show([door(1)]);
    fixture.destroy();
    store.doorOutcome('1', 'no_answer');
    open();
    fixture.detectChanges();
    expect(playing()).toBe(true);
  });

  it('still celebrates when more is recorded at the last door before the list opens', async () => {
    await show([door(1)]);
    fixture.destroy();
    store.doorOutcome('1', 'no_answer');
    store.addPerson('1', 'Sam Example');
    open();
    fixture.detectChanges();
    expect(playing()).toBe(true);
  });

  it('keeps the thank-you but does not celebrate again when the list opens again', async () => {
    await show([door(1)]);
    store.doorOutcome('1', 'no_answer');
    fixture.detectChanges();
    fixture.destroy();
    open();
    fixture.detectChanges();
    expect(host().textContent).toContain('Thank you, Jordan');
    expect(playing()).toBe(false);
  });

  it('takes it back after an undo, and does not celebrate the same turf twice', async () => {
    await show([door(1)]);
    store.doorOutcome('1', 'no_answer');
    fixture.detectChanges();
    store.undo();
    fixture.detectChanges();
    expect(host().textContent).not.toContain('finished');
    expect(playing()).toBe(false);

    store.doorOutcome('1', 'no_answer');
    fixture.detectChanges();
    expect(host().textContent).toContain('Turf finished');
    expect(playing()).toBe(false);
  });

  it('does not celebrate or thank for a turf that somebody else finished', async () => {
    await show([door(1)]);
    setDoors([door(1, { door_outcome: 'no_answer' })]);
    await store.refresh(true);
    fixture.detectChanges();
    expect(host().textContent).toContain('Turf finished');
    expect(host().textContent).not.toContain('Thank you');
    expect(playing()).toBe(false);
  });
});
