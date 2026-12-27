import { vi } from 'vitest';

import type { CheckinGuest, CheckinOpAck, CheckinOpType, CheckinPayload, CheckinRefusal } from '@common/companion';

/** Test double for the server side of event check-in. Used by the check-in specs only. */

export const CHECKIN_CODE = 'GALA2026';
export const CHECKIN_SESSION = 'device-session-one';
export const EVENT_END = '2026-06-06T22:00:00.000Z';
/** Twelve hours after the event ends. */
export const LINK_END = '2026-06-07T10:00:00.000Z';

export function guest(id: string, first: string, last: string, over: Partial<CheckinGuest> = {}): CheckinGuest {
  return {
    registration_id: id,
    first_name: first,
    last_name: last,
    ticket_type_id: null,
    status: 'registered',
    checked_in_at: null,
    checked_in_by: null,
    by_you: false,
    ...over,
  };
}

function json(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) } as unknown as Response;
}

/**
 * Applies each change id once, like the real ledger, and can be made to fail in the ways a venue
 * meets: no connection, an answer that is lost on the way back, a refusal.
 */
export class CheckinServer {
  /** Every results request as it arrived. */
  public readonly posts: { code: string; session: string | null; ops: CheckinOpType[] }[] = [];
  /** How often the guest list was read. */
  public reads = 0;
  public guests: CheckinGuest[] = [
    guest('1', 'Maria', 'Lopez'),
    guest('2', 'Sam', 'Okafor'),
    guest('3', 'Zoë', 'Adams'),
  ];
  public capacity: number | null = null;
  /** 'down' = no connection, 'lose-answer' = applies but the answer never arrives, a number = that status. */
  public state: 'up' | 'down' | 'lose-answer' | number = 'up';
  /** Guests the server refuses to check in unless the change says `over_capacity`. */
  public readonly refuse = new Map<string, { error: string; refusal?: CheckinRefusal }>();
  /** The answer given for each change id, kept so that the same id gets the same answer. */
  private readonly answers = new Map<string, Omit<CheckinOpAck, 'op_id' | 'status'>>();
  /** Device sessions the server no longer accepts. */
  public readonly deadSessions = new Set<string>();
  private walkIns = 0;

  public readonly fetch = vi.fn((url: string, init?: RequestInit): Promise<Response> => {
    if (!String(url).startsWith('/api/')) {
      return Promise.resolve({ ok: true, text: () => Promise.resolve('<svg></svg>') } as unknown as Response);
    }
    if (this.state === 'down') return Promise.reject(new TypeError('no connection'));
    if (typeof this.state === 'number') return Promise.resolve(json({ error: 'No.' }, this.state));
    const session = (init?.headers as Record<string, string> | undefined)?.['X-Companion-Session'];
    if (session != null && this.deadSessions.has(session)) return Promise.resolve(json({ error: 'No.' }, 401));
    if (init?.method === 'POST') return this.receive(String(url), init);
    this.reads += 1;
    return Promise.resolve(json(this.payload()));
  });

  public payload(): CheckinPayload {
    return {
      event: {
        id: '70',
        name: 'Spring gala',
        start_time: '2026-06-06T18:00:00.000Z',
        end_time: EVENT_END,
        location: 'Riverton Hall',
        capacity: this.capacity,
      },
      ticket_types: [],
      guests: this.guests.map((entry) => ({ ...entry })),
      volunteer_id: '5',
      volunteer_name: 'Dana Reyes',
      ends_at: LINK_END,
    };
  }

  /** Another volunteer at the same door checks a guest in. */
  public checkInElsewhere(id: string, by: string, at: string): void {
    this.guests = this.guests.map((entry) =>
      entry.registration_id === id ? { ...entry, status: 'attended', checked_in_at: at, checked_in_by: by } : entry,
    );
  }

  public guestById(id: string): CheckinGuest | undefined {
    return this.guests.find((entry) => entry.registration_id === id);
  }

  private receive(url: string, init: RequestInit): Promise<Response> {
    const body = JSON.parse(String(init.body)) as { ops: CheckinOpType[] };
    const headers = init.headers as Record<string, string>;
    this.posts.push({ code: url.split('/')[3] ?? '', session: headers['X-Companion-Session'] ?? null, ops: body.ops });
    const acks = body.ops.map((op) => this.apply(op));
    if (this.state === 'lose-answer') return Promise.reject(new TypeError('connection lost'));
    return Promise.resolve(json({ acks }));
  }

  private apply(op: CheckinOpType): CheckinOpAck {
    const before = this.answers.get(op.op_id);
    if (before) return { op_id: op.op_id, status: 'duplicate', ...before };
    if (op.type === 'walk_in') {
      this.walkIns += 1;
      const id = String(900 + this.walkIns);
      this.guests.push(
        guest(id, op.payload.first_name, op.payload.last_name ?? '', {
          status: 'attended',
          checked_in_at: op.recorded_at ?? null,
          checked_in_by: 'Dana Reyes',
          by_you: true,
        }),
      );
      return this.remember(op.op_id, { registration_id: id });
    }
    const id = op.payload.registration_id;
    const found = this.guestById(id);
    if (!found) return { op_id: op.op_id, status: 'rejected', error: 'This guest is not on the list of this event.' };
    if (op.type === 'undo_check_in') {
      this.guests = this.guests.map((entry) =>
        entry.registration_id === id ? guest(id, entry.first_name, entry.last_name) : entry,
      );
      return this.remember(op.op_id, { registration_id: id });
    }
    const refusal = this.refuse.get(id);
    if (refusal && op.payload.over_capacity !== true) return { op_id: op.op_id, status: 'rejected', ...refusal };
    if (found.status === 'attended') {
      return this.remember(op.op_id, {
        registration_id: id,
        already: { at: found.checked_in_at ?? '', by: found.checked_in_by },
      });
    }
    this.guests = this.guests.map((entry) =>
      entry.registration_id === id
        ? {
            ...entry,
            status: 'attended',
            checked_in_at: op.recorded_at ?? null,
            checked_in_by: 'Dana Reyes',
            by_you: true,
          }
        : entry,
    );
    return this.remember(op.op_id, { registration_id: id });
  }

  private remember(opId: string, answer: Omit<CheckinOpAck, 'op_id' | 'status'>): CheckinOpAck {
    this.answers.set(opId, answer);
    return { op_id: opId, status: 'applied', ...answer };
  }
}
