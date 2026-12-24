import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CanvassHousehold } from './canvass-household';
import { CanvassStore } from './canvass-store';
import { DeliveryHousehold } from './delivery-household';
import { GotvHousehold } from './gotv-household';

/** S6:FIELD-6. Owner decision, 2026-12-23: a volunteer can undo only a delivery they made themselves. */
describe.each([
  { name: 'delivery outing', screen: DeliveryHousehold, tap: 'deliverDoor' as const },
  { name: 'canvassing turf', screen: CanvassHousehold, tap: 'yardSign' as const },
  { name: 'GOTV turf', screen: GotvHousehold, tap: 'yardSign' as const },
])('Undo on the door screen of a $name', ({ screen, tap }) => {
  const NOTE = 'Somebody else recorded this delivery';
  const store = { deliverDoor: vi.fn(() => true), yardSign: vi.fn(() => true) };

  beforeEach(() => vi.clearAllMocks());

  function open(delivered_by_you: boolean | undefined): { text: string; undo: HTMLButtonElement | undefined } {
    const household = {
      id: '10',
      address: '10 Alder St',
      dnc: false,
      delivery_status: 'delivered',
      delivered_by_you,
      yard_sign: { status: 'delivered', requested_at: null, delivered_by_you },
      door_outcome: null,
      hh_survey: null,
      last_knock: null,
      people: [],
    };
    TestBed.configureTestingModule({
      imports: [screen],
      providers: [
        { provide: AlertService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
        {
          provide: CanvassStore,
          useValue: {
            ...store,
            view: signal({ kind: 'household', household_id: '10' }),
            payload: signal({ script: '', issues: [], canvasser_name: 'Sam' }),
            householdById: () => household,
          },
        },
      ],
    });
    const fixture = TestBed.createComponent<unknown>(screen);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    return {
      text: root.textContent ?? '',
      undo: [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Undo'),
    };
  }

  it('is not offered for a delivery that somebody else recorded, and the screen says why', () => {
    const { text, undo } = open(false);
    expect(undo).toBeUndefined();
    expect(text).toContain(NOTE);
  });

  // Unknown: a turf that the phone stored before the server sent who made the delivery.
  it.each([true, undefined])('is offered when delivered_by_you is %s', (mine) => {
    const { text, undo } = open(mine);
    expect(text).not.toContain(NOTE);
    undo?.click();
    expect(store[tap]).toHaveBeenCalledWith('10', false);
  });
});
