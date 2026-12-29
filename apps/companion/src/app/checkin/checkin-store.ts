import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';

import {
  CHECKIN_OPS_MAX_PER_BATCH,
  type CheckinGuest,
  type CheckinOpAck,
  type CheckinOpType,
  type CheckinPayload,
  type CheckinResultsResponse,
  type CheckinWalkInType,
} from '@common/companion';

import { CompanionSessionService } from '../gate/companion-api';
import { NoConnectionError, RESULTS_TIMEOUT_MS, type Reply, request, retryDelayMs } from '../offline/request';
import { type GuestRow, alreadyText, applyQueue, guestName } from './checkin-derive';
import {
  type HeldCheckin,
  type QueuedCheckin,
  TEMP_GUEST_PREFIX,
  deleteCopy,
  isTempGuestId,
  purgeCopy,
  readCopy,
  readHeld,
  readQueue,
  writeCopy,
  writeHeld,
  writeQueue,
} from './checkin-storage';

const HTTP_BAD_REQUEST = 400;
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_GONE = 410;
const HTTP_PAYLOAD_TOO_LARGE = 413;
const HTTP_UNPROCESSABLE = 422;

/** Two volunteers may work one door, so an open list is read again this often. */
export const LIST_REFRESH_MS = 30_000;

const LINK_GONE_REASON = 'This check-in link no longer works, so this was not saved.';
const UNREADABLE_REASON = 'pplCRM could not read this change, so it was not saved.';
const REFUSED_REASON = 'pplCRM did not save this change.';

/**
 * Whether this phone may use the link.
 * - `ended`: the server no longer accepts the device session.
 * - `gone`: the link was turned off, its event was deleted, or it ended after the event.
 */
export type CheckinAccess = 'ok' | 'ended' | 'gone';

/** What loading the guest list led to. */
export type CheckinLoad = 'open' | 'ended' | 'gone' | 'unreachable';

/** Something the volunteer should be told once, as a message on the screen. */
export interface CheckinNotice {
  text: string;
  tone: 'info' | 'warning';
}

/** What an undo did. `busy` = the change is being sent right now; try again in a moment. */
export type UndoOutcome = 'done' | 'busy' | 'not_saved';

function newOpId(): string {
  return `checkin-${crypto.randomUUID()}`;
}

function isResults(body: unknown): body is CheckinResultsResponse {
  return body != null && typeof body === 'object' && Array.isArray((body as { acks?: unknown }).acks);
}

/** Statuses that are about the body sent, which will not change by sending it again. */
const BODY_REFUSED: ReadonlySet<number> = new Set([HTTP_BAD_REQUEST, HTTP_PAYLOAD_TOO_LARGE, HTTP_UNPROCESSABLE]);

/**
 * Event check-in on the phone: holds one event's guest list, records each tap on the device the
 * moment it is made, and sends the recorded changes whenever there is a connection.
 *
 * A change leaves the phone only when the server has answered for it by id. Each change carries an
 * id made on the phone, and the server applies an id once, so sending the same change again after a
 * lost answer never checks a guest in twice and never adds a second walk-in.
 */
@Injectable()
export class CheckinStore {
  private readonly companionSession = inject(CompanionSessionService);

  private readonly code = signal<string | null>(null);
  private readonly queue = signal<QueuedCheckin[]>(readQueue());
  private readonly inFlight = signal<ReadonlySet<string>>(new Set());

  /** The guest list as last loaded. Null until the first load, and after the link has ended. */
  public readonly payload = signal<CheckinPayload | null>(null);
  /** Changes the server refused, with its reason. */
  public readonly held = signal<HeldCheckin[]>(readHeld());
  public readonly access = signal<CheckinAccess>('ok');
  /** False after a request got no answer, until one does. */
  public readonly online = signal(true);
  public readonly sending = signal(false);
  /** When the guest list on the screen was last read from the server. */
  public readonly loadedAt = signal<Date | null>(null);
  public readonly notices = signal<CheckinNotice[]>([]);

  /** Changes on this phone the server has not confirmed. */
  public readonly waiting = computed(() => this.queue().length);

  /** The guest list with this phone's unsent changes applied. */
  public readonly rows = computed<GuestRow[]>(() => {
    const payload = this.payload();
    const code = this.code();
    return payload && code ? applyQueue(payload, this.queue(), code) : [];
  });

  /** Ids of changes a request was started for since this page opened. See `QueuedCheckin.sent`. */
  private readonly sentOnce = new Set<string>();
  /** Counts the changes the server has answered for. */
  private settled = 0;
  private failures = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private refreshTimer: ReturnType<typeof setInterval> | null = null;

  constructor() {
    const onOnline = (): void => {
      void this.sync();
      void this.load();
    };
    window.addEventListener('online', onOnline);
    inject(DestroyRef).onDestroy(() => {
      window.removeEventListener('online', onOnline);
      this.stopTimers();
    });
    // A guest list never outlives its link or its session because nobody reopened that link.
    purgeCopy(this.companionSession.sessionToken());
  }

  /** Whether this phone holds the guest list of `code`, so the page can open with no connection. */
  public canOpenOffline(code: string): boolean {
    return readCopy(code, this.companionSession.sessionToken()) != null;
  }

  /** Called once the volunteer gate has let this device through for `code`. */
  public begin(code: string): void {
    this.code.set(code);
    this.access.set('ok');
    const copy = readCopy(code, this.companionSession.sessionToken());
    this.payload.set(copy?.payload ?? null);
    this.loadedAt.set(copy ? new Date(copy.saved_at) : null);
  }

  /** Reads the guest list from the server and keeps a copy for when there is no connection. */
  public async load(): Promise<CheckinLoad> {
    const code = this.code();
    if (!code) return 'gone';
    if (this.dropListIfEnded()) return 'gone';
    const settledBefore = this.settled;
    const reply = await this.send(`/api/checkin/${encodeURIComponent(code)}`);
    if (!reply) return 'unreachable';
    // The server answered for changes while this list was on its way, so the list may be older than
    // what the phone now knows. Read it again.
    if (reply.ok && settledBefore !== this.settled) return this.load();
    if (reply.status === HTTP_UNAUTHORIZED || reply.status === HTTP_FORBIDDEN) {
      this.endAccess('ended');
      return 'ended';
    }
    if (reply.status === HTTP_NOT_FOUND || reply.status === HTTP_GONE) {
      this.endAccess('gone');
      return 'gone';
    }
    if (!reply.ok) return 'unreachable';
    const payload = reply.body as CheckinPayload;
    const now = new Date();
    this.access.set('ok');
    this.payload.set(payload);
    this.loadedAt.set(now);
    const session = this.companionSession.sessionToken();
    if (session) writeCopy({ code, session, saved_at: now.toISOString(), payload });
    return 'open';
  }

  /** Starts the regular reads of an open list, and sends what is waiting. */
  public watch(): void {
    if (this.refreshTimer) return;
    this.refreshTimer = setInterval(() => {
      if (this.access() !== 'ok') return;
      void this.load();
      void this.sync();
    }, LIST_REFRESH_MS);
    void this.sync();
  }

  /**
   * Marks a guest as arrived. False when the browser would not store the change: it is then
   * nowhere, and the page must say so while the guest is still at the door.
   */
  public checkIn(registrationId: string, overCapacity = false): boolean {
    const row = this.rows().find((guest) => guest.registration_id === registrationId);
    if (!row || isTempGuestId(registrationId)) return false;
    return this.enqueue({
      label: guestName(row),
      op: {
        op_id: newOpId(),
        type: 'check_in',
        recorded_at: new Date().toISOString(),
        payload: { registration_id: registrationId, ...(overCapacity ? { over_capacity: true } : {}) },
      },
    });
  }

  /**
   * Takes back a check-in this volunteer made. A check-in or walk-in that has not left the phone is
   * withdrawn, so the server never hears of it; one the server has is undone there.
   *
   * A change that was sent and got no answer may be on the server, so it is not withdrawn. Its
   * check-in stays in the queue with an undo behind it, and the server applies both in that order: an
   * undo for a guest who is not checked in changes nothing there. A walk-in in that state has no id on
   * the server yet, so the answer is `busy` until it has one.
   */
  public undo(registrationId: string): UndoOutcome {
    const code = this.code();
    const flying = this.inFlight();
    const stored = readQueue();
    const last = [...stored]
      .reverse()
      .find(
        (entry) => entry.code === code && this.guestIdOf(entry) === registrationId && entry.op.type !== 'undo_check_in',
      );
    if (last && !flying.has(last.op.op_id) && !this.maybeOnServer(last)) {
      const next = stored.filter((entry) => entry.op.op_id !== last.op.op_id);
      if (!writeQueue(next)) return 'not_saved';
      this.queue.set(next);
      return 'done';
    }
    // A walk-in that is being sent, or was sent without an answer, has no id on the server yet, so
    // there is nothing to undo there.
    if (isTempGuestId(registrationId)) return 'busy';
    const row = this.rows().find((guest) => guest.registration_id === registrationId);
    if (!row) return 'not_saved';
    const queued = this.enqueue({
      label: guestName(row),
      op: {
        op_id: newOpId(),
        type: 'undo_check_in',
        recorded_at: new Date().toISOString(),
        payload: { registration_id: registrationId },
      },
    });
    return queued ? 'done' : 'not_saved';
  }

  /** Adds a guest who is not on the list, as arrived. Returns the row's id on this phone, or null. */
  public addWalkIn(input: CheckinWalkInType): string | null {
    const tempId = `${TEMP_GUEST_PREFIX}${crypto.randomUUID()}`;
    const queued = this.enqueue({
      label: guestName({ first_name: input.first_name, last_name: input.last_name ?? '' }),
      temp_id: tempId,
      op: { op_id: newOpId(), type: 'walk_in', recorded_at: new Date().toISOString(), payload: input },
    });
    return queued ? tempId : null;
  }

  /** Sends what is waiting, oldest first, one batch after the other. Safe to call at any time. */
  public async sync(): Promise<void> {
    if (this.sending()) return;
    this.sending.set(true);
    this.clearRetry();
    let answered = false;
    try {
      for (;;) {
        const batch = this.nextBatch();
        if (!batch) break;
        this.markSent(batch);
        this.inFlight.set(new Set(batch.map((entry) => entry.op.op_id)));
        const outcome = await this.sendBatch(batch);
        this.inFlight.set(new Set());
        if (outcome !== 'stop') answered = true;
        if (outcome !== 'next') break;
      }
    } finally {
      this.inFlight.set(new Set());
      this.sending.set(false);
    }
    // The answers changed what this phone knows; the list on the server has the rest.
    if (answered && this.access() === 'ok') void this.load();
  }

  /**
   * Offers a refused change to the server again. `overCapacity` is the volunteer's answer to "Check
   * in anyway?" for a guest who has no place.
   */
  public retryHeld(opId: string, overCapacity = false): void {
    const held = readHeld();
    const item = held.find((entry) => entry.entry.op.op_id === opId);
    if (!item) return;
    const op = item.entry.op;
    // A new id: the server refused the old one, and may remember that it did.
    const again: CheckinOpType =
      op.type === 'check_in' && overCapacity
        ? { ...op, op_id: newOpId(), payload: { ...op.payload, over_capacity: true } }
        : { ...op, op_id: newOpId() };
    const session = this.companionSession.sessionToken() ?? item.entry.session;
    // The new id has never been sent, whatever happened to the old one.
    const queue = [...readQueue(), { ...item.entry, op: again, session, sent: false }];
    if (!writeQueue(queue)) return;
    this.queue.set(queue);
    this.saveHeld(held.filter((entry) => entry !== item));
    void this.sync();
  }

  /** Removes a refused change from this phone for good. */
  public discardHeld(opId: string): void {
    this.saveHeld(readHeld().filter((entry) => entry.entry.op.op_id !== opId));
  }

  public clearNotices(): void {
    this.notices.set([]);
  }

  /** Leaves check-in on this phone: the guest list goes; changes still waiting stay. */
  public leave(): void {
    this.stopTimers();
    deleteCopy();
    this.payload.set(null);
  }

  /** Whether a request that carried this change was started, so the server may hold it. */
  private maybeOnServer(entry: QueuedCheckin): boolean {
    return entry.sent === true || this.sentOnce.has(entry.op.op_id);
  }

  /**
   * Records, before a batch goes out, that its changes may reach the server. Stored with the queue so
   * a reload keeps it. Skipped when the browser says the phone is offline: that request cannot leave.
   */
  private markSent(batch: readonly QueuedCheckin[]): void {
    if (navigator.onLine === false) return;
    const ids = new Set(batch.filter((entry) => !this.maybeOnServer(entry)).map((entry) => entry.op.op_id));
    if (ids.size === 0) return;
    // Kept here too: the write below can be refused by a full storage.
    for (const id of ids) this.sentOnce.add(id);
    const next = readQueue().map((entry) => (ids.has(entry.op.op_id) ? { ...entry, sent: true } : entry));
    writeQueue(next);
    this.queue.set(next);
  }

  private guestIdOf(entry: QueuedCheckin): string | null {
    return entry.op.type === 'walk_in' ? (entry.temp_id ?? null) : entry.op.payload.registration_id;
  }

  private enqueue(change: { op: CheckinOpType; label: string; temp_id?: string }): boolean {
    const code = this.code();
    if (!code) return false;
    const entry: QueuedCheckin = { ...change, code, session: this.companionSession.sessionToken() ?? '' };
    // Read again from storage: another tab on this phone may have written since this one loaded.
    const next = [...readQueue(), entry];
    if (!writeQueue(next)) return false;
    this.queue.set(next);
    void this.sync();
    return true;
  }

  /** The oldest changes that can be sent together: one link, one device session. */
  private nextBatch(): QueuedCheckin[] | null {
    const queue = this.queue();
    const first = queue[0];
    if (!first) return null;
    return queue
      .filter((entry) => entry.code === first.code && entry.session === first.session)
      .slice(0, CHECKIN_OPS_MAX_PER_BATCH);
  }

  /** Sends one batch. `next` = send the following one at once; `wait` = answered, stop; `stop` = no answer. */
  private async sendBatch(batch: QueuedCheckin[]): Promise<'next' | 'wait' | 'stop'> {
    const first = batch[0];
    if (!first) return 'stop';
    const ids = new Set(batch.map((entry) => entry.op.op_id));
    const reply = await this.send(`/api/checkin/${encodeURIComponent(first.code)}/results`, {
      json: { ops: batch.map((entry) => entry.op) },
      session: first.session,
    });
    if (!reply) return this.tryLater();
    if (reply.status === HTTP_UNAUTHORIZED || reply.status === HTTP_FORBIDDEN) return this.sessionRefused(first);
    if (reply.status === HTTP_NOT_FOUND || reply.status === HTTP_GONE) {
      this.hold(ids, () => ({ reason: LINK_GONE_REASON }));
      if (first.code === this.code()) this.endAccess('gone');
      return 'next';
    }
    if (BODY_REFUSED.has(reply.status)) {
      this.hold(ids, () => ({ reason: UNREADABLE_REASON }));
      return 'next';
    }
    if (!reply.ok || !isResults(reply.body)) return this.tryLater();

    this.failures = 0;
    const acks = new Map(reply.body.acks.map((ack) => [ack.op_id, ack]));
    this.applyAcks(batch, acks);
    // A change the server did not answer for stays, and is sent again after a pause.
    return batch.every((entry) => acks.has(entry.op.op_id)) ? 'next' : this.tryLater();
  }

  /**
   * The server no longer accepts the session a batch was recorded under. If the volunteer has signed
   * in again on this phone since, the changes go under that session; otherwise they wait here until
   * somebody does.
   */
  private sessionRefused(first: QueuedCheckin): 'next' | 'wait' {
    const current = this.companionSession.sessionToken();
    if (current && current !== first.session) {
      const next = readQueue().map((entry) =>
        entry.session === first.session ? { ...entry, session: current } : entry,
      );
      writeQueue(next);
      this.queue.set(next);
      return 'next';
    }
    this.endAccess('ended');
    return 'wait';
  }

  private applyAcks(batch: readonly QueuedCheckin[], acks: ReadonlyMap<string, CheckinOpAck>): void {
    const refused = new Map<string, HeldCheckin>();
    const notices: CheckinNotice[] = [];
    let guests = this.payload()?.guests ?? null;
    const me = this.payload()?.volunteer_name ?? null;

    for (const entry of batch) {
      const ack = acks.get(entry.op.op_id);
      if (!ack) continue;
      if (ack.status === 'rejected') {
        refused.set(entry.op.op_id, {
          entry,
          reason: ack.error ?? REFUSED_REASON,
          ...(ack.refusal ? { refusal: ack.refusal } : {}),
        });
        continue;
      }
      if (ack.already) notices.push({ text: alreadyText(entry.label, ack.already), tone: 'info' });
      if (ack.warning) notices.push({ text: `${entry.label}: ${ack.warning}`, tone: 'warning' });
      if (guests && entry.code === this.code()) guests = settleGuest(guests, entry, ack, me);
    }

    this.settled += acks.size;
    const settled = new Set([...acks.keys()]);
    const queue = readQueue().filter((entry) => !settled.has(entry.op.op_id));
    // If the write fails the changes stay stored and are sent again; the server answers `duplicate`.
    writeQueue(queue);
    this.queue.set(queue);
    if (refused.size > 0) this.saveHeld([...readHeld(), ...refused.values()]);
    const payload = this.payload();
    if (payload && guests && guests !== payload.guests) this.payload.set({ ...payload, guests });
    if (notices.length > 0) this.notices.update((list) => [...list, ...notices]);
  }

  /** Moves changes from the queue to the refused list. They stay on the phone. */
  private hold(opIds: ReadonlySet<string>, why: (entry: QueuedCheckin) => Omit<HeldCheckin, 'entry'>): void {
    const stored = readQueue();
    const moved = stored.filter((entry) => opIds.has(entry.op.op_id));
    const next = stored.filter((entry) => !opIds.has(entry.op.op_id));
    writeQueue(next);
    this.queue.set(next);
    this.saveHeld([...readHeld(), ...moved.map((entry) => ({ entry, ...why(entry) }))]);
  }

  private saveHeld(held: HeldCheckin[]): void {
    writeHeld(held);
    this.held.set(held);
  }

  /** The server said no to this phone or this link: the guest list must not stay on it. */
  private endAccess(access: Exclude<CheckinAccess, 'ok'>): void {
    this.access.set(access);
    deleteCopy();
    this.payload.set(null);
  }

  /** True, and the list dropped, when the link has ended by this phone's clock. */
  private dropListIfEnded(): boolean {
    const payload = this.payload();
    if (!payload || new Date(payload.ends_at) > new Date()) return false;
    this.endAccess('gone');
    return true;
  }

  private tryLater(): 'stop' {
    this.failures += 1;
    this.clearRetry();
    this.retryTimer = setTimeout(() => void this.sync(), retryDelayMs(this.failures));
    return 'stop';
  }

  /** One request. Null when no answer arrived; records whether there is a connection. */
  private async send(url: string, options: { json?: unknown; session?: string } = {}): Promise<Reply | null> {
    const session = options.session || this.companionSession.sessionToken();
    const headers: Record<string, string> = session ? { 'X-Companion-Session': session } : {};
    try {
      const reply = await request(
        url,
        options.json === undefined
          ? { headers }
          : {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', ...headers },
              body: JSON.stringify(options.json),
            },
        RESULTS_TIMEOUT_MS,
      );
      this.online.set(true);
      return reply;
    } catch (err: unknown) {
      if (!(err instanceof NoConnectionError)) throw err;
      this.online.set(false);
      return null;
    }
  }

  private clearRetry(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  private stopTimers(): void {
    this.clearRetry();
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    this.refreshTimer = null;
  }
}

/** The guest list after the server has answered for one change. */
function settleGuest(
  guests: CheckinGuest[],
  entry: QueuedCheckin,
  ack: CheckinOpAck,
  me: string | null,
): CheckinGuest[] {
  const op = entry.op;
  if (op.type === 'walk_in') {
    const id = ack.registration_id;
    // Without the server's id the row cannot be kept; the next read of the list brings it.
    if (!id || guests.some((guest) => guest.registration_id === id)) return guests;
    return [
      ...guests,
      {
        registration_id: id,
        first_name: op.payload.first_name,
        last_name: op.payload.last_name ?? '',
        ticket_type_id: op.payload.ticket_type_id ?? null,
        status: 'attended',
        checked_in_at: op.recorded_at ?? null,
        checked_in_by: me,
        by_you: true,
      },
    ];
  }
  const id = op.payload.registration_id;
  return guests.map((guest): CheckinGuest => {
    if (guest.registration_id !== id) return guest;
    if (op.type === 'undo_check_in') {
      // A warning means somebody else's check-in stands, so the guest is still marked as arrived.
      if (ack.warning) return guest;
      return { ...guest, status: 'registered', checked_in_at: null, checked_in_by: null, by_you: false };
    }
    if (ack.already) {
      return {
        ...guest,
        status: 'attended',
        checked_in_at: ack.already.at,
        checked_in_by: ack.already.by,
        by_you: ack.already.by != null && ack.already.by === me && guest.by_you,
      };
    }
    return {
      ...guest,
      status: 'attended',
      checked_in_at: op.recorded_at ?? null,
      checked_in_by: me,
      by_you: true,
    };
  });
}
