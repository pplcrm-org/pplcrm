import type { Kysely, Transaction } from 'kysely';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { logger } from '../../../logger';

/**
 * How many syncs may try to save one message before it is given up on. Syncs run every 10 minutes,
 * so a message gets well over an hour. A try costs one provider request, a skipped message is
 * missing for good, hence the generous number.
 */
export const MAX_SAVE_TRIES = 10;

/**
 * Where the lists live inside the stored position JSON (`delta_link`), beside the folder names.
 * A folder's list and its position must be written as one value: two runs of the same mailbox can
 * overlap, and whichever saves last must leave a position and a list that describe the same moment.
 */
const RETRY_KEY = '_retry';

/** Message id → how many syncs have already failed to save it. */
type TriesById = Record<string, number>;

export interface SyncState<TPosition> {
  positions: Record<string, TPosition>;
  retries: Record<string, TriesById>;
}

/** The provider turned the request away for reasons that have nothing to do with the message. */
export class ProviderRefusedError extends Error {
  public override readonly name = 'ProviderRefusedError';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Read the stored position JSON. Nothing stored, unreadable text, or the `_needs_full_sync` marker
 * (set on reconnect and by "Re-sync recent mail") all give an empty state, which makes every folder
 * start again from the initial window.
 */
export function parseSyncState<TPosition>(
  stored: string | null,
  isPosition: (value: unknown) => value is TPosition,
): SyncState<TPosition> {
  const state: SyncState<TPosition> = { positions: {}, retries: {} };
  if (!stored) return state;

  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    return state;
  }
  if (!isRecord(parsed) || parsed['_needs_full_sync']) return state;

  for (const [folder, value] of Object.entries(parsed)) {
    if (folder !== RETRY_KEY && isPosition(value)) state.positions[folder] = value;
  }

  const lists = parsed[RETRY_KEY];
  if (isRecord(lists)) {
    for (const [folder, list] of Object.entries(lists)) {
      if (!isRecord(list)) continue;
      const tries: TriesById = {};
      for (const [id, count] of Object.entries(list)) {
        if (typeof count === 'number') tries[id] = count;
      }
      state.retries[folder] = tries;
    }
  }
  return state;
}

export function serializeSyncState<TPosition>(state: SyncState<TPosition>): string {
  const lists = Object.entries(state.retries).filter(([, tries]) => Object.keys(tries).length > 0);
  return JSON.stringify({
    ...state.positions,
    ...(lists.length > 0 ? { [RETRY_KEY]: Object.fromEntries(lists) } : {}),
  });
}

/**
 * The messages of one folder that could not be saved yet, for the length of one sync run.
 *
 * The folder's position moves on even when a message fails, so newer mail is never held up and the
 * range is not fetched again. The failed message is remembered here by id and fetched by id on
 * later runs, until it is saved, has left the folder, or has used MAX_SAVE_TRIES.
 */
export class FolderRetryList {
  private readonly before: ReadonlyMap<string, number>;
  private readonly pending: Map<string, number>;
  private readonly handled = new Set<string>();

  constructor(stored: TriesById | undefined) {
    this.before = new Map(Object.entries(stored ?? {}));
    this.pending = new Map(this.before);
  }

  /** Ids carried over from earlier runs that this run has not dealt with yet. */
  public untriedIds(): string[] {
    return [...this.before.keys()].filter((id) => !this.handled.has(id));
  }

  /** Saved, or no longer in the folder: nothing left to do for it. */
  public resolve(id: string): void {
    this.handled.add(id);
    this.pending.delete(id);
  }

  /** Keep for a later run without using up a try. */
  public postpone(ids: readonly string[]): void {
    for (const id of ids) {
      if (!this.pending.has(id)) this.pending.set(id, 0);
    }
  }

  /**
   * Count a failed save. Counted from the number the run started with, so a message that is listed
   * twice in one run (a Graph walk that restarts) uses one try, not two.
   */
  public recordFailure(id: string): { tries: number; skipped: boolean } {
    const tries = (this.before.get(id) ?? 0) + 1;
    const skipped = tries >= MAX_SAVE_TRIES;
    this.handled.add(id);
    if (skipped) this.pending.delete(id);
    else this.pending.set(id, tries);
    return { tries, skipped };
  }

  public toJSON(): TriesById {
    return Object.fromEntries(this.pending);
  }
}

/**
 * What may be logged about a failed save. The error's own message and properties are left out: a
 * Postgres error can carry the whole rejected row, which holds addresses and message text.
 */
function describeError(err: unknown): Record<string, unknown> {
  if (!(err instanceof Error)) return { errorName: typeof err };
  const code: unknown = 'code' in err ? err.code : undefined;
  const frames = (err.stack ?? '').split('\n').filter((line) => /^\s+at .+:\d+:\d+\)?$/.test(line));
  return { errorName: err.name, errorCode: code, errorAt: frames.map((line) => line.trim()) };
}

/** Count a failed save against the message's cap and log it, loudly when it is given up on. */
export function recordFailedSave(
  list: FolderRetryList,
  messageId: string,
  err: unknown,
  context: { provider: 'google' | 'ms'; tenantId: string; campaignId: string; folder: string },
): void {
  const { tries, skipped } = list.recordFailure(messageId);
  const details = { ...context, messageId, tries, maxTries: MAX_SAVE_TRIES, ...describeError(err) };
  if (skipped) {
    logger.error(details, 'Mailbox sync gave up on a message: it could not be saved and is skipped from now on');
  } else {
    logger.warn(details, 'Mailbox sync could not save a message; a later sync will try it again');
  }
}

/** The connection row one sync run belongs to, as it was when the run started. */
interface MailboxRowSnapshot {
  id: string;
  account: string | null;
  deltaLink: string | null;
}

async function readMailboxRow(
  db: Kysely<Models>,
  provider: 'google' | 'ms',
  tenantId: string,
  campaignId: string,
): Promise<MailboxRowSnapshot | undefined> {
  const row =
    provider === 'google'
      ? await db
          .selectFrom('google_oauth_tokens')
          .select(['id', 'google_email as account', 'delta_link'])
          .where('tenant_id', '=', tenantId)
          .where('campaign_id', '=', campaignId)
          .executeTakeFirst()
      : await db
          .selectFrom('ms_oauth_tokens')
          .select(['id', 'ms_email as account', 'delta_link'])
          .where('tenant_id', '=', tenantId)
          .where('campaign_id', '=', campaignId)
          .executeTakeFirst();
  return row ? { id: String(row.id), account: row.account, deltaLink: row.delta_link } : undefined;
}

/**
 * One sync run's claim on a mailbox connection, and the only way the run writes its progress.
 *
 * A run takes minutes, and while it runs the connection row can change under it:
 *
 * - "Re-sync recent mail" or a reconnect stores the needs-full-sync marker. A run that then wrote
 *   its own in-memory position back over it made the re-sync silently do nothing.
 * - A reconnect with a DIFFERENT account keeps the same row (it is upserted per campaign) but holds
 *   another mailbox. A run that carried on would file the old account's mail, and write its
 *   positions, into the new account's connection.
 * - A disconnect deletes the row (and may have removed the synced mail), and the run must not keep
 *   ingesting into a campaign that no longer has a mailbox.
 * - A second run of the same mailbox (the cron, "Sync now" and the connect callback each queue one)
 *   overlaps this one.
 *
 * So the run records the row id, the account address and the stored position it started from.
 * Every write is conditional on all three being unchanged — the position being the one this run
 * itself last wrote — and the run checks the same before each folder and page. A new email is stored
 * only while the connection is held (see {@link holdConnection}). When anything
 * differs the run stops without an error and without writing: whoever changed the row (a reset, a
 * reconnect, another run that saved first) owns it now, and the next scheduled run starts from what
 * they stored. That is also how two overlapping runs are kept from overwriting each other: the
 * first to checkpoint wins and the other stops at its next check.
 *
 * One case cannot be told apart: a reset or a same-account reconnect that lands before the run's
 * FIRST checkpoint of a run that itself started from the marker. The stored value is the marker
 * either way, and the run is already doing what the reset asked for — a sync from the 48-hour
 * window — so carrying on is correct.
 */
export class MailboxSyncRun {
  private constructor(
    private readonly db: Kysely<Models>,
    private readonly provider: 'google' | 'ms',
    private readonly tenantId: string,
    private readonly campaignId: string,
    private readonly row: MailboxRowSnapshot,
    private expectedDeltaLink: string | null,
  ) {}

  /** Null when the mailbox is not connected (any more). */
  public static async start(
    db: Kysely<Models>,
    provider: 'google' | 'ms',
    tenantId: string,
    campaignId: string,
  ): Promise<MailboxSyncRun | null> {
    const row = await readMailboxRow(db, provider, tenantId, campaignId);
    return row ? new MailboxSyncRun(db, provider, tenantId, campaignId, row, row.deltaLink) : null;
  }

  /** The stored position JSON the run started from. */
  public get storedState(): string | null {
    return this.row.deltaLink;
  }

  /** Whether the connection is still the one this run started on, with no newer position stored. */
  public async isCurrent(): Promise<boolean> {
    const now = await readMailboxRow(this.db, this.provider, this.tenantId, this.campaignId);
    const current =
      !!now && now.id === this.row.id && now.account === this.row.account && now.deltaLink === this.expectedDeltaLink;
    if (!current) {
      logger.info(
        { provider: this.provider, tenantId: this.tenantId, campaignId: this.campaignId, disconnected: !now },
        'Mailbox sync stopped: the connection was reset, reconnected, removed or saved by another run',
      );
    }
    return current;
  }

  /**
   * Whether the connection this run started on still exists, and keep it from being removed until the
   * transaction `trx` ends. Used where a message is stored: {@link isCurrent} is asked only now and
   * then, and a disconnect between two of those checks must neither leave behind an email that it
   * should have removed nor be followed by new ones. The lock allows other updates of the row.
   */
  public async holdConnection(trx: Transaction<Models>): Promise<boolean> {
    const held =
      this.provider === 'google'
        ? await trx
            .selectFrom('google_oauth_tokens')
            .select('id')
            .where('tenant_id', '=', this.tenantId)
            .where('campaign_id', '=', this.campaignId)
            .where('id', '=', this.row.id)
            .where('google_email', 'is not distinct from', this.row.account)
            .forKeyShare()
            .executeTakeFirst()
        : await trx
            .selectFrom('ms_oauth_tokens')
            .select('id')
            .where('tenant_id', '=', this.tenantId)
            .where('campaign_id', '=', this.campaignId)
            .where('id', '=', this.row.id)
            .where('ms_email', 'is not distinct from', this.row.account)
            .forKeyShare()
            .executeTakeFirst();
    return !!held;
  }

  /**
   * Store the run's progress, only if the connection is still the one the run started on. Also
   * stamps `synced_at` and clears the last error, as a saved folder proves the connection works.
   * Returns false, writing nothing, when the row changed; the caller must then stop.
   */
  public async checkpoint(deltaLink: string): Promise<boolean> {
    const now = new Date();
    const set = {
      delta_link: deltaLink,
      synced_at: now,
      last_sync_error: null,
      last_sync_error_at: null,
      updated_at: now,
    };
    const saved =
      this.provider === 'google'
        ? await this.db
            .updateTable('google_oauth_tokens')
            .set(set)
            .where('tenant_id', '=', this.tenantId)
            .where('campaign_id', '=', this.campaignId)
            .where('id', '=', this.row.id)
            .where('google_email', 'is not distinct from', this.row.account)
            .where('delta_link', 'is not distinct from', this.expectedDeltaLink)
            .returning('id')
            .executeTakeFirst()
        : await this.db
            .updateTable('ms_oauth_tokens')
            .set(set)
            .where('tenant_id', '=', this.tenantId)
            .where('campaign_id', '=', this.campaignId)
            .where('id', '=', this.row.id)
            .where('ms_email', 'is not distinct from', this.row.account)
            .where('delta_link', 'is not distinct from', this.expectedDeltaLink)
            .returning('id')
            .executeTakeFirst();
    if (!saved) {
      logger.info(
        { provider: this.provider, tenantId: this.tenantId, campaignId: this.campaignId },
        'Mailbox sync stopped before saving: the connection changed during the run',
      );
      return false;
    }
    this.expectedDeltaLink = deltaLink;
    return true;
  }
}
