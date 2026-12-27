import { describe, expect, it } from 'vitest';

import type { CheckinPayload } from '@common/companion';

import {
  type GuestRow,
  alreadyText,
  applyQueue,
  capacityText,
  capacityWarnings,
  countGuests,
  eventIsFull,
  openTicketTypes,
  searchGuests,
} from './checkin-derive';
import { CheckinServer, guest } from './checkin-test-server';

const CODE = 'GALA2026';

function payload(over: Partial<CheckinPayload> = {}): CheckinPayload {
  return { ...new CheckinServer().payload(), ...over };
}

const rowsOf = (list: CheckinPayload): GuestRow[] => applyQueue(list, [], CODE);
const names = (rows: readonly GuestRow[]): string[] => rows.map((row) => `${row.first_name} ${row.last_name}`);

describe('searching the guest list', () => {
  const rows = rowsOf(payload());

  it('lists everyone by last name when nothing is typed', () => {
    expect(names(searchGuests(rows, ''))).toEqual(['Zoë Adams', 'Maria Lopez', 'Sam Okafor']);
  });

  it('finds a guest by part of either name, in any order and any case', () => {
    expect(names(searchGuests(rows, 'lop'))).toEqual(['Maria Lopez']);
    expect(names(searchGuests(rows, 'OKAFOR sam'))).toEqual(['Sam Okafor']);
  });

  it('finds a name with an accent when it is typed without one', () => {
    expect(names(searchGuests(rows, 'zoe'))).toEqual(['Zoë Adams']);
  });

  it('finds nobody when one of the words typed matches no part of the name', () => {
    expect(searchGuests(rows, 'maria okafor')).toEqual([]);
  });
});

describe('arrived and expected', () => {
  it('counts a cancelled guest in neither number', () => {
    const list = payload({
      guests: [
        guest('1', 'A', 'A', { status: 'attended' }),
        guest('2', 'B', 'B'),
        guest('3', 'C', 'C', { status: 'no_show' }),
        guest('4', 'D', 'D', { status: 'cancelled' }),
      ],
    });
    expect(countGuests(rowsOf(list))).toEqual({ arrived: 1, expected: 3 });
  });

  it('counts a check-in and a walk-in that are still on the phone', () => {
    const list = payload();
    const rows = applyQueue(
      list,
      [
        {
          code: CODE,
          session: 's',
          label: 'Maria Lopez',
          op: { op_id: 'checkin-0001', type: 'check_in', recorded_at: null, payload: { registration_id: '1' } },
        },
        {
          code: CODE,
          session: 's',
          label: 'Noor Haddad',
          temp_id: 'tmp-1',
          op: { op_id: 'checkin-0002', type: 'walk_in', recorded_at: null, payload: { first_name: 'Noor' } },
        },
        {
          code: 'OTHERCODE',
          session: 's',
          label: 'Sam Okafor',
          op: { op_id: 'checkin-0003', type: 'check_in', recorded_at: null, payload: { registration_id: '2' } },
        },
      ],
      CODE,
    );
    expect(countGuests(rows)).toEqual({ arrived: 2, expected: 4 });
  });
});

describe('capacity', () => {
  it('warns when every place of the event is taken, counting guests who have not cancelled', () => {
    const list = payload({
      guests: [
        guest('1', 'A', 'A'),
        guest('2', 'B', 'B', { status: 'attended' }),
        guest('3', 'C', 'C', { status: 'cancelled' }),
      ],
    });
    list.event.capacity = 2;
    const rows = rowsOf(list);

    expect(eventIsFull(list, rows)).toBe(true);
    expect(capacityWarnings(list, rows).map(capacityText)).toEqual(['The event is full: 2 of 2 places are taken.']);
  });

  it('does not warn while a place is free, or when the event has no limit', () => {
    const limited = payload();
    limited.event.capacity = 4;
    expect(capacityWarnings(limited, rowsOf(limited))).toEqual([]);
    expect(capacityWarnings(payload(), rowsOf(payload()))).toEqual([]);
  });

  it('warns for a ticket type that is full and leaves it out of the walk-in choices', () => {
    const list = payload({
      ticket_types: [
        { id: '10', name: 'VIP', capacity: 1 },
        { id: '11', name: 'General', capacity: null },
      ],
      guests: [guest('1', 'A', 'A', { ticket_type_id: '10' }), guest('2', 'B', 'B', { ticket_type_id: '11' })],
    });
    const rows = rowsOf(list);

    expect(capacityWarnings(list, rows).map(capacityText)).toEqual(['VIP is full: 1 of 1 places are taken.']);
    expect(openTicketTypes(list, rows).map((ticket) => ticket.name)).toEqual(['General']);
  });
});

describe('a guest somebody else checked in first', () => {
  it('names the other volunteer, and says staff when staff did it', () => {
    expect(alreadyText('Maria Lopez', { at: 'not a time', by: 'Priya Nair' })).toBe(
      'Maria Lopez was already checked in by Priya Nair.',
    );
    expect(alreadyText('Maria Lopez', { at: 'not a time', by: null })).toBe(
      'Maria Lopez was already checked in by staff.',
    );
  });
});
