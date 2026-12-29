import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';

import {
  STALL_ENTRIES_MAX_PER_BATCH,
  type StallAck,
  type StallConfig,
  type StallUploadResult,
  type StallUploadType,
} from '@common/companion';

import { CompanionSessionService } from '../gate/companion-api';
import { NoConnectionError, RESULTS_TIMEOUT_MS, type Reply, request, retryDelayMs } from '../offline/request';
import { type StallQueuedEntry, type StallState, readQueue, readState, writeQueue, writeState } from './stall-storage';

const HTTP_BAD_REQUEST = 400;
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_GONE = 410;
const HTTP_TOO_LARGE = 413;
/** Shown for an entry the server would not read at all (400 or 413 for that entry alone). */
const UNREADABLE_ENTRY_REASON = 'An answer in this entry is too long or cannot be read.';

/** How often an open sheet asks whether its link still takes entries, and for changes to the form. */
const CONFIG_REFRESH_MS = 2 * 60 * 1000;

/** Acks after which the server has the entry, so the tablet's copy can go. */
const SERVER_HAS_IT: ReadonlySet<StallAck['status']> = new Set<StallAck['status']>(['accepted', 'duplicate', 'review']);

/**
 * Whether this tablet may upload.
 * - `ended`: the server no longer accepts the device session (the volunteer's access ended, or the
 *   session ran out). Entries stay here.
 * - `gone`: the server does not know the link any more.
 */
export type StallAccess = 'ok' | 'ended' | 'gone';

/** What loading the form led to. */
export type StallLoad = 'open' | 'closed' | 'ended' | 'gone' | 'unreachable';

function newEntryId(): string {
  return `stall-${crypto.randomUUID()}`;
}

function isUploadResult(body: unknown): body is StallUploadResult {
  return body != null && typeof body === 'object' && Array.isArray((body as { acks?: unknown }).acks);
}

/**
 * Sign-up sheet mode on the tablet: holds the form, saves each entry on the device the moment a
 * person submits it, and uploads the saved entries whenever there is a connection.
 *
 * An entry leaves the device only when the server has answered for it by id. Until then nothing
 * removes it: not a reload, not a refused request, not the volunteer leaving sign-up mode. Nothing
 * here shows what an entry contains; the volunteer sees a count.
 */
@Injectable()
export class StallStore {
  private readonly companionSession = inject(CompanionSessionService);

  private readonly queue = signal<StallQueuedEntry[]>(readQueue());
  private readonly state = signal<StallState | null>(readState());

  /** Entries on this tablet the server has not confirmed. */
  public readonly waiting = computed(() => this.queue().length);
  /** Of those, entries the server said it will not take any more. */
  public readonly refused = computed(() => this.queue().filter((entry) => entry.refused).length);
  /** Each reason the server gave for refusing an entry, with how many entries it applies to. */
  public readonly refusedReasons = computed<{ reason: string; count: number }[]>(() => {
    const counts = new Map<string, number>();
    for (const entry of this.queue()) {
      if (!entry.refused || !entry.refused_reason) continue;
      counts.set(entry.refused_reason, (counts.get(entry.refused_reason) ?? 0) + 1);
    }
    return [...counts].map(([reason, count]) => ({ reason, count }));
  });
  public readonly config = computed<StallConfig | null>(() => this.state()?.config ?? null);
  public readonly code = computed<string | null>(() => this.state()?.code ?? null);
  public readonly hasPin = computed(() => this.state()?.pin != null);
  /** The link takes no new entries: staff turned it off, or its form is no longer published. */
  public readonly closed = signal(false);
  public readonly access = signal<StallAccess>('ok');
  /** False after a request got no answer, until one does. */
  public readonly online = signal(true);
  public readonly uploading = signal(false);

  private failures = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private refreshTimer: ReturnType<typeof setInterval> | null = null;

  constructor() {
    const onOnline = (): void => void this.sync();
    window.addEventListener('online', onOnline);
    inject(DestroyRef).onDestroy(() => {
      window.removeEventListener('online', onOnline);
      this.stopTimers();
    });
  }

  /** Whether this tablet was left showing the sheet of `code`, so it can open again with no connection. */
  public isRunning(code: string): boolean {
    const state = this.state();
    return state?.code === code && state.pin != null && state.config?.form != null;
  }

  /** Called once the volunteer gate has let this device through for `code`. */
  public begin(code: string): void {
    const state = this.state();
    if (state?.code !== code) this.saveState({ code, config: null, pin: null });
    this.access.set('ok');
    this.adoptSetAside(code);
  }

  /**
   * Entries the server stopped taking because the session that held them had ended are offered again
   * under the session that just passed the gate. This is how they leave the tablet after staff
   * approved the volunteer again, or after another approved volunteer signed in on it.
   */
  private adoptSetAside(code: string): void {
    const session = this.companionSession.sessionToken();
    const queue = readQueue();
    if (!session || !queue.some((entry) => entry.refused && entry.code === code)) return;
    const next = queue.map((entry) => {
      if (!entry.refused || entry.code !== code) return entry;
      const { refused: _refused, refused_reason: _reason, ...kept } = entry;
      return { ...kept, session };
    });
    if (writeQueue(next)) this.queue.set(next);
  }

  /** Loads the form of the link, and keeps it for when there is no connection. */
  public async loadConfig(): Promise<StallLoad> {
    const state = this.state();
    if (!state) return 'gone';
    const reply = await this.send(`/api/stall/${encodeURIComponent(state.code)}`);
    if (!reply) return 'unreachable';
    if (reply.status === HTTP_UNAUTHORIZED || reply.status === HTTP_FORBIDDEN) {
      this.access.set('ended');
      return 'ended';
    }
    if (reply.status === HTTP_NOT_FOUND || reply.status === HTTP_GONE) {
      this.access.set('gone');
      return 'gone';
    }
    if (!reply.ok) return 'unreachable';
    const config = reply.body as StallConfig;
    this.access.set('ok');
    this.closed.set(config.link === 'closed');
    // A closed link sends no form. The one already on the tablet stays, for the volunteer's screen.
    this.saveState({ ...state, config: config.form ? config : { ...config, form: state.config?.form ?? null } });
    return config.link === 'closed' ? 'closed' : 'open';
  }

  /** Starts the regular checks of an open sheet. */
  public watch(): void {
    if (this.refreshTimer) return;
    this.refreshTimer = setInterval(() => {
      void this.loadConfig();
      void this.sync();
    }, CONFIG_REFRESH_MS);
    void this.sync();
  }

  public setPin(pin: string): void {
    const state = this.state();
    if (state) this.saveState({ ...state, pin });
  }

  public pinMatches(pin: string): boolean {
    const stored = this.state()?.pin;
    return stored != null && stored === pin;
  }

  /** The volunteer forgot the PIN and proved who they are again; they choose a new one. */
  public clearPin(): void {
    const state = this.state();
    if (state) this.saveState({ ...state, pin: null });
  }

  /**
   * Saves one person's entry on the tablet. False when the browser would not store it: the entry is
   * then nowhere, and the page must say so while the person is still there.
   */
  public add(answers: Record<string, string>): boolean {
    const state = this.state();
    const session = this.companionSession.sessionToken();
    if (!state || this.closed()) return false;
    const entry: StallQueuedEntry = {
      op_id: newEntryId(),
      submitted_at: new Date().toISOString(),
      answers,
      code: state.code,
      session: session ?? '',
    };
    // Read again from storage: another tab of this tablet may have written since this one loaded.
    const next = [...readQueue(), entry];
    if (!writeQueue(next)) return false;
    this.queue.set(next);
    void this.sync();
    return true;
  }

  /** Uploads what is waiting, oldest first, one batch after the other. Safe to call at any time. */
  public async sync(): Promise<void> {
    if (this.uploading()) return;
    this.uploading.set(true);
    this.clearRetry();
    try {
      for (;;) {
        const batch = this.nextBatch();
        if (!batch) break;
        const carryOn = await this.uploadBatch(batch);
        if (!carryOn) break;
      }
    } finally {
      this.uploading.set(false);
    }
  }

  /** Offers the entries that were set aside to the server again, for after staff restored the link or the access. */
  public async retryRefused(): Promise<void> {
    const next = readQueue().map(({ refused: _refused, refused_reason: _reason, ...entry }) => entry);
    writeQueue(next);
    this.queue.set(next);
    await this.sync();
  }

  /**
   * Leaves sign-up mode on this tablet. The PIN and the form go; entries still waiting stay, and
   * upload when the link is opened again.
   */
  public leave(): void {
    this.stopTimers();
    this.saveState(null);
  }

  /** The oldest entries that can be sent together: one link, one device session. */
  private nextBatch(): StallQueuedEntry[] | null {
    const sendable = this.queue().filter((entry) => !entry.refused);
    const first = sendable[0];
    if (!first) return null;
    return sendable
      .filter((entry) => entry.code === first.code && entry.session === first.session)
      .slice(0, STALL_ENTRIES_MAX_PER_BATCH);
  }

  /** Sends one batch. Returns whether the next one should follow at once. */
  private async uploadBatch(batch: StallQueuedEntry[]): Promise<boolean> {
    const first = batch[0];
    if (!first) return false;
    const sent = new Set(batch.map((entry) => entry.op_id));
    const body: StallUploadType = {
      waiting: this.queue().filter((entry) => !sent.has(entry.op_id)).length,
      entries: batch.map(({ op_id, submitted_at, answers }) => ({ op_id, submitted_at, answers })),
    };
    const reply = await this.send(`/api/stall/${encodeURIComponent(first.code)}/entries`, {
      json: body,
      session: first.session,
    });
    if (!reply) return this.tryLater();
    if (reply.status === HTTP_UNAUTHORIZED || reply.status === HTTP_FORBIDDEN) {
      // The server no longer knows this device session. Its entries stay on the tablet, set aside so
      // that entries taken under another session are not kept waiting behind them.
      this.setAside((entry) => entry.session === first.session);
      if (!first.session || first.session === this.companionSession.sessionToken()) this.access.set('ended');
      return true;
    }
    if (reply.status === HTTP_NOT_FOUND || reply.status === HTTP_GONE) {
      this.setAside((entry) => entry.code === first.code);
      if (first.code === this.state()?.code) this.access.set('gone');
      return true;
    }
    if (reply.status === HTTP_BAD_REQUEST || reply.status === HTTP_TOO_LARGE) {
      // The server will not read this request, and would answer the same every time it is sent
      // again. Sent one by one, the entries show which of them it will not read. That one is set
      // aside, where the volunteer sees it counted, and the others go on.
      if (batch.length > 1) return this.uploadOneByOne(batch);
      this.setAside((entry) => entry.op_id === first.op_id, UNREADABLE_ENTRY_REASON);
      return true;
    }
    if (!reply.ok || !isUploadResult(reply.body)) return this.tryLater();

    this.failures = 0;
    this.access.set('ok');
    if (first.code === this.state()?.code) this.closed.set(reply.body.link === 'closed');
    const acks = new Map(reply.body.acks.map((ack) => [ack.op_id, ack.status]));
    this.applyAcks(acks, new Map(reply.body.acks.map((ack) => [ack.op_id, ack.reason])));
    // An entry answered `retry`, or not answered at all, would be sent again at once without a pause.
    const allSettled = batch.every((entry) => {
      const status = acks.get(entry.op_id);
      return status != null && status !== 'retry';
    });
    return allSettled ? true : this.tryLater();
  }

  /** Sends each entry of a batch the server would not read in a request of its own. */
  private async uploadOneByOne(batch: StallQueuedEntry[]): Promise<boolean> {
    for (const entry of batch) {
      if (!(await this.uploadBatch([entry]))) return false;
    }
    return true;
  }

  private applyAcks(
    acks: ReadonlyMap<string, StallAck['status']>,
    reasons: ReadonlyMap<string, string | undefined> = new Map(),
  ): void {
    const next = readQueue().flatMap((entry): StallQueuedEntry[] => {
      const status = acks.get(entry.op_id);
      if (status != null && SERVER_HAS_IT.has(status)) return [];
      if (status === 'refused') {
        const reason = reasons.get(entry.op_id);
        return [reason ? { ...entry, refused: true, refused_reason: reason } : { ...entry, refused: true }];
      }
      return [entry];
    });
    // If the write fails the entries stay stored and are sent again; the server answers `duplicate`.
    writeQueue(next);
    this.queue.set(next);
  }

  /** Marks entries the server will not take now. They stay stored and counted. */
  private setAside(matches: (entry: StallQueuedEntry) => boolean, reason?: string): void {
    const next = readQueue().map((entry): StallQueuedEntry => {
      if (!matches(entry)) return entry;
      return reason ? { ...entry, refused: true, refused_reason: reason } : { ...entry, refused: true };
    });
    writeQueue(next);
    this.queue.set(next);
  }

  private tryLater(): boolean {
    this.failures += 1;
    this.clearRetry();
    this.retryTimer = setTimeout(() => void this.sync(), retryDelayMs(this.failures));
    return false;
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

  private saveState(state: StallState | null): void {
    writeState(state);
    this.state.set(state);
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
