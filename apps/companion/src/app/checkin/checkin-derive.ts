import type { CheckinGuest, CheckinPayload, CheckinTicketType } from '@common/companion';

import type { QueuedCheckin } from './checkin-storage';

/** One row of the guest list as the phone shows it: the server's guest plus what waits on this phone. */
export interface GuestRow extends CheckinGuest {
  /** A change to this guest is on this phone and has not been confirmed by the server. */
  waiting: boolean;
}

export interface CheckinCounts {
  /** Guests who have arrived. */
  arrived: number;
  /** Guests who hold a place: everyone who has not cancelled. */
  expected: number;
}

/** A limit that has been reached, for the warning at the top of the list. */
export interface CapacityWarning {
  /** Null = the event as a whole; else the ticket type's name. */
  ticket: string | null;
  taken: number;
  capacity: number;
}

/**
 * The guest list with this phone's unsent changes applied on top, in the order they were made.
 * Applying a change the server already has changes nothing, so a list that was loaded after a
 * request whose answer was lost still reads right.
 */
export function applyQueue(payload: CheckinPayload, queue: readonly QueuedCheckin[], code: string): GuestRow[] {
  const rows = new Map<string, GuestRow>(
    payload.guests.map((guest) => [guest.registration_id, { ...guest, waiting: false }]),
  );
  for (const entry of queue) {
    if (entry.code !== code) continue;
    const op = entry.op;
    const at = op.recorded_at ?? null;
    if (op.type === 'walk_in') {
      const id = entry.temp_id ?? op.op_id;
      rows.set(id, {
        registration_id: id,
        first_name: op.payload.first_name,
        last_name: op.payload.last_name ?? '',
        ticket_type_id: op.payload.ticket_type_id ?? null,
        status: 'attended',
        checked_in_at: at,
        checked_in_by: payload.volunteer_name,
        by_you: true,
        waiting: true,
      });
      continue;
    }
    const row = rows.get(op.payload.registration_id);
    if (!row) continue;
    if (op.type === 'check_in') {
      // Someone else was first: their name and time stay, and the server will say so.
      if (row.status === 'attended') rows.set(row.registration_id, { ...row, waiting: true });
      else {
        rows.set(row.registration_id, {
          ...row,
          status: 'attended',
          checked_in_at: at,
          checked_in_by: payload.volunteer_name,
          by_you: true,
          waiting: true,
        });
      }
      continue;
    }
    rows.set(row.registration_id, {
      ...row,
      status: 'registered',
      checked_in_at: null,
      checked_in_by: null,
      by_you: false,
      waiting: true,
    });
  }
  return [...rows.values()];
}

export function countGuests(rows: readonly GuestRow[]): CheckinCounts {
  let arrived = 0;
  let expected = 0;
  for (const row of rows) {
    if (row.status === 'cancelled') continue;
    expected += 1;
    if (row.status === 'attended') arrived += 1;
  }
  return { arrived, expected };
}

/** Places taken, by the server's own rule: every guest who has not cancelled holds one. */
function placesTaken(rows: readonly GuestRow[], ticketTypeId: string | null): number {
  return rows.filter(
    (row) => row.status !== 'cancelled' && (ticketTypeId == null || row.ticket_type_id === ticketTypeId),
  ).length;
}

/** The limits that have been reached: the event first, then each ticket type. */
export function capacityWarnings(payload: CheckinPayload, rows: readonly GuestRow[]): CapacityWarning[] {
  const warnings: CapacityWarning[] = [];
  const eventCapacity = payload.event.capacity;
  if (eventCapacity != null) {
    const taken = placesTaken(rows, null);
    if (taken >= eventCapacity) warnings.push({ ticket: null, taken, capacity: eventCapacity });
  }
  for (const ticket of payload.ticket_types) {
    if (ticket.capacity == null) continue;
    const taken = placesTaken(rows, ticket.id);
    if (taken >= ticket.capacity) warnings.push({ ticket: ticket.name, taken, capacity: ticket.capacity });
  }
  return warnings;
}

export function capacityText(warning: CapacityWarning): string {
  const places = `${warning.taken} of ${warning.capacity} places are taken`;
  return warning.ticket == null ? `The event is full: ${places}.` : `${warning.ticket} is full: ${places}.`;
}

/** Whether the event has no place left, so a walk-in cannot be added. */
export function eventIsFull(payload: CheckinPayload, rows: readonly GuestRow[]): boolean {
  const capacity = payload.event.capacity;
  return capacity != null && placesTaken(rows, null) >= capacity;
}

/** The ticket types a walk-in can still be given. */
export function openTicketTypes(payload: CheckinPayload, rows: readonly GuestRow[]): CheckinTicketType[] {
  return payload.ticket_types.filter(
    (ticket) => ticket.capacity == null || placesTaken(rows, ticket.id) < ticket.capacity,
  );
}

/** Lower case, accents removed, so "Zoe" finds "Zoë". */
function plain(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function guestName(row: Pick<CheckinGuest, 'first_name' | 'last_name'>): string {
  return `${row.first_name} ${row.last_name}`.trim();
}

/**
 * Guests whose name contains every word typed, in any order, sorted by last name then first name.
 * An empty search gives everyone.
 */
export function searchGuests(rows: readonly GuestRow[], term: string): GuestRow[] {
  const words = plain(term).split(/\s+/).filter(Boolean);
  const matches = rows.filter((row) => {
    const name = plain(guestName(row));
    return words.every((word) => name.includes(word));
  });
  return matches.sort(
    (a, b) =>
      plain(a.last_name).localeCompare(plain(b.last_name)) || plain(a.first_name).localeCompare(plain(b.first_name)),
  );
}

/** "6:42 pm" in the phone's own time zone. Empty for a time that cannot be read. */
export function timeLabel(iso: string | null): string {
  if (!iso) return '';
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  return at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/** What the row says about a guest who has arrived: when, and who checked them in. */
export function arrivedText(row: GuestRow): string {
  const time = timeLabel(row.checked_in_at);
  const when = time ? `Arrived ${time}` : 'Arrived';
  if (row.by_you) return `${when}, checked in by you`;
  return row.checked_in_by ? `${when}, checked in by ${row.checked_in_by}` : when;
}

/** The message for a guest somebody else had already checked in when this phone's check-in arrived. */
export function alreadyText(name: string, already: { at: string; by: string | null }): string {
  const time = timeLabel(already.at);
  const who = already.by ?? 'staff';
  return time ? `${name} was already checked in by ${who} at ${time}.` : `${name} was already checked in by ${who}.`;
}
