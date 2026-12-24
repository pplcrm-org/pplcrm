import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';

import type { CompanionHousehold, TurfMode } from '@common/companion';

import { CanvassBuilding } from './canvass-building';
import { CanvassStore } from './canvass-store';

function unit(apt: string, overrides: Partial<CompanionHousehold>): CompanionHousehold {
  return {
    id: apt,
    walk_order: Number(apt),
    address: '218 Alder St',
    street: 'Alder St',
    street_num: '218',
    apt,
    lat: null,
    lng: null,
    dnc: false,
    yard_sign: null,
    door_outcome: null,
    hh_survey: null,
    last_knock: null,
    people: [],
    ...overrides,
  };
}

describe('CanvassBuilding', () => {
  /** The status chip on each unit row, in order. */
  async function chips(mode: TurfMode, units: CompanionHousehold[]): Promise<string[]> {
    const store = {
      mode: signal(mode),
      view: signal({ kind: 'building', building_key: 'b' }),
      unitsFor: () => units,
      walkEntries: signal([]),
      nextDoorId: signal(null),
    };
    TestBed.configureTestingModule({ providers: [{ provide: CanvassStore, useValue: store }] });
    const fixture = TestBed.createComponent(CanvassBuilding);
    await fixture.whenStable();
    const root: HTMLElement = fixture.nativeElement;
    return Array.from(root.querySelectorAll('.badge')).map((el) => (el.textContent ?? '').trim());
  }

  // field2-6: delivered units used to read "Not visited".
  it('shows the delivery state of each unit on a delivery outing', async () => {
    const units = [
      unit('101', { delivery_status: 'delivered' }),
      unit('102', { delivery_status: 'undeliverable' }),
      unit('103', { delivery_status: 'pending' }),
    ];
    expect(await chips('delivery', units)).toEqual(['Delivered', "Couldn't deliver", 'Waiting']);
  });

  // C1:FIELD-1: said after the request was made. What was delivered before it stays delivered.
  it('shows a unit still waiting for its delivery as do not contact when the household asked for that', async () => {
    const units = [
      unit('101', { delivery_status: 'delivered', dnc: true }),
      unit('102', { delivery_status: 'pending', dnc: true }),
    ];
    expect(await chips('delivery', units)).toEqual(['Delivered', 'Do not contact']);
  });

  it('shows the knock status of each unit when canvassing', async () => {
    const units = [unit('101', { door_outcome: 'no_answer' }), unit('102', {})];
    expect(await chips('canvass', units)).toEqual(['No answer', 'Not visited']);
  });
});
