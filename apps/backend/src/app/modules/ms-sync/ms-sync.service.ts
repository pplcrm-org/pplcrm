import { Client } from '@microsoft/microsoft-graph-client';
import type { Kysely } from 'kysely';
import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import type { MsOAuthService } from './ms-oauth.service';
import { ALL_FOLDERS, allowsInlineImages } from '../../../../../../libs/common/src/lib/emails';
import type { IngestableEmail } from '../emails/services/email-ingester.service';
import { EmailIngesterService } from '../emails/services/email-ingester.service';
import {
  FolderRetryList,
  MailboxSyncRun,
  MessageStarts,
  parseSyncState,
  recordFailedSave,
  serializeSyncState,
} from '../emails/services/sync-retry-list';
import { plainTextToHtml } from '../emails/services/email-body-text';
import { logger } from '../../logger';
import type { GraphAttachment, GraphMessage, GraphPage } from './graph-payload';

const MAX_MESSAGES_PER_SYNC = 50;

/**
 * Backstop on one folder's page walk (× $top above = messages per folder per run). Pages are
 * ingested as they arrive, so this bounds time and Graph quota rather than memory. When the cap
 * is hit the walk stops without the reconciliation sweep (it needs the complete listing), and the
 * page it would have read next is stored as the folder's position, so the next scheduled sync
 * continues from there. It used to keep the old position, so a folder with more changes than the
 * cap re-read the same pages on every run and never caught up.
 */
const MAX_PAGES_PER_FOLDER_SYNC = 200;

/**
 * How far back a first sync reaches. See the matching constant in the Gmail adapter — connecting a
 * mailbox used to enumerate and ingest its entire history, which no real account survives inside a
 * job timeout. Everything after the initial window arrives incrementally via the delta link.
 */
const INITIAL_SYNC_WINDOW_HOURS = 48;

/**
 * Ask Graph for HTML bodies. Without it Graph returns a text-only message as `contentType: 'text'`,
 * and plain text handed on as HTML loses anything in angle brackets and its line breaks.
 */
const PREFER_HTML_BODY = 'outlook.body-content-type="html"';

/** Metadata only, so the listing does not carry every payload inline. */
const ATTACHMENT_SELECT = 'id,name,contentType,size,isInline';
/**
 * `contentId` is declared on fileAttachment, not on the base attachment type the listing returns,
 * so Graph may refuse to $select it there (400). The listing then falls back to ATTACHMENT_SELECT
 * and reads each inline attachment on its own to learn its content id.
 */
const ATTACHMENT_SELECT_WITH_CID = `${ATTACHMENT_SELECT},contentId`;

/** The Outlook folders that are synced, and the pplCRM folder each one fills. */
const SYNC_FOLDERS = [
  { wellKnownName: 'inbox', pplcrmId: ALL_FOLDERS.INBOX },
  { wellKnownName: 'sentitems', pplcrmId: ALL_FOLDERS.SENT },
  { wellKnownName: 'deleteditems', pplcrmId: ALL_FOLDERS.TRASH },
  { wellKnownName: 'junkemail', pplcrmId: ALL_FOLDERS.SPAM },
] as const;

/**
 * How Graph answers a request for a message that is not in the folder: 404, or 400 or 403 for an id
 * that belongs to another mailbox (the one that was connected before).
 */
const NO_SUCH_MESSAGE_STATUSES: ReadonlySet<number> = new Set([400, 403, 404]);

/**
 * A stored position that continues an initial (windowed) walk cut off by the page cap:
 * `resume-initial:<window start, epoch ms>:<next page URL>`. The window start travels with it so
 * the continued walk keeps the per-message window check — a plain next-page URL would read as an
 * incremental delta and drop it.
 */
const RESUME_INITIAL_PREFIX = 'resume-initial:';

function encodeResumeInitial(windowStart: Date, nextPageUrl: string): string {
  return `${RESUME_INITIAL_PREFIX}${windowStart.getTime()}:${nextPageUrl}`;
}

function decodeResumeInitial(position: string): { windowStart: Date; pageUrl: string } | null {
  if (!position.startsWith(RESUME_INITIAL_PREFIX)) return null;
  const rest = position.slice(RESUME_INITIAL_PREFIX.length);
  const sep = rest.indexOf(':');
  const ms = Number(rest.slice(0, sep));
  if (sep < 0 || !Number.isFinite(ms)) return null;
  return { windowStart: new Date(ms), pageUrl: rest.slice(sep + 1) };
}

/** An attachment as the listing describes it, plus a payload read while learning its content id. */
interface GraphAttachmentMeta {
  id: string;
  name: string;
  contentType: string;
  size: number;
  isInline: boolean;
  contentId: string | null;
  odataType: string | null;
  prefetched: Buffer | null;
}

function toAttachmentMeta(att: GraphAttachment): GraphAttachmentMeta {
  return {
    id: String(att.id ?? ''),
    name: att.name ?? '',
    contentType: att.contentType ?? 'application/octet-stream',
    size: typeof att.size === 'number' ? att.size : 0,
    isInline: att.isInline === true,
    contentId: typeof att.contentId === 'string' ? att.contentId : null,
    odataType: typeof att['@odata.type'] === 'string' ? att['@odata.type'] : null,
    prefetched: null,
  };
}

/** The access token a run's Graph client sends; replaced in place when Graph refuses it. */
interface GraphAuth {
  token: string;
}

/** PidTagInReplyToId, the MAPI property holding a reply's In-Reply-To Message-ID. */
const IN_REPLY_TO_PROPERTY_ID = 'String 0x1042';
const IN_REPLY_TO_EXPAND = `singleValueExtendedProperties($filter=id eq '${IN_REPLY_TO_PROPERTY_ID}')`;

/** The In-Reply-To value of a Graph message read with IN_REPLY_TO_EXPAND; null when absent. */
export function inReplyToOfGraphMessage(res: unknown): string | null {
  if (typeof res !== 'object' || res === null || !('singleValueExtendedProperties' in res)) return null;
  const props: unknown = res.singleValueExtendedProperties;
  if (!Array.isArray(props)) return null;
  const list: unknown[] = props;
  for (const p of list) {
    if (typeof p !== 'object' || p === null || !('id' in p) || !('value' in p)) continue;
    if (String(p.id).toLowerCase() === IN_REPLY_TO_PROPERTY_ID.toLowerCase() && typeof p.value === 'string') {
      return p.value;
    }
  }
  return null;
}

const MESSAGE_SELECT =
  '$select=id,subject,from,toRecipients,ccRecipients,bccRecipients,body,receivedDateTime,hasAttachments,parentFolderId,internetMessageId,replyTo';

/** The Reply-To addresses of a Graph message as one header-like string; null when it has none. */
function replyToOfGraphMessage(msg: GraphMessage): string | null {
  const list = Array.isArray(msg?.replyTo) ? msg.replyTo : [];
  return (
    list
      .map((r) => r?.emailAddress?.address)
      .filter((address) => typeof address === 'string' && address !== '')
      .join(', ') || null
  );
}

/**
 * Build the starting delta URL for a folder, bounded to the initial window.
 *
 * `$filter` support on the message delta endpoint is limited to `receivedDateTime` comparisons, so
 * this is the one filter available. The page loop also re-checks `receivedDateTime` per message,
 * which keeps the bound correct even if Graph declines to apply the filter — enumeration may still
 * be full in that case, but the expensive part (per-message ingest, body storage, attachment
 * fetches) is skipped, and that is where the cost actually lives.
 */
function initialDeltaUrl(wellKnownName: string, windowStart: Date): string {
  const filter = `&$filter=receivedDateTime ge ${windowStart.toISOString()}`;
  return `/me/mailFolders/${wellKnownName}/messages/delta?$top=${MAX_MESSAGES_PER_SYNC}&${MESSAGE_SELECT}${filter}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function getStatusCode(err: unknown): number | undefined {
  return isRecord(err) && typeof err['statusCode'] === 'number' ? err['statusCode'] : undefined;
}

function getRetryAfterHeader(err: unknown): string | undefined {
  if (!isRecord(err)) return undefined;
  const headers = err['headers'];
  if (!isRecord(headers)) return undefined;
  const getFn = headers['get'];
  if (typeof getFn === 'function') {
    const value: unknown = (getFn as (name: string) => unknown).call(headers, 'Retry-After');
    if (typeof value === 'string') return value;
  }
  const raw = headers['retry-after'];
  return typeof raw === 'string' ? raw : undefined;
}

// Total-request deadline per Graph call, passed as a per-request fetch option — a signal in
// Client.init's fetchOptions would be shared across every request and abort them all once it
// fires. Fresh signal per attempt because callers re-invoke the thunk on retry.
const GRAPH_REQUEST_TIMEOUT_MS = 30_000;

/** Per-request fetch options giving one Graph call a total deadline. */
function graphTimeout() {
  return { signal: AbortSignal.timeout(GRAPH_REQUEST_TIMEOUT_MS) };
}

async function graphCallWithRetry<T>(callFn: () => Promise<T>, maxRetries = 3): Promise<T> {
  let attempt = 0;
  while (true) {
    attempt++;
    try {
      return await callFn();
    } catch (err) {
      if (getStatusCode(err) === 429 && attempt <= maxRetries) {
        let delayMs = 5000;
        const retryAfter = getRetryAfterHeader(err);
        if (retryAfter) {
          const parsed = parseInt(retryAfter, 10);
          if (!isNaN(parsed)) {
            delayMs = parsed * 1000;
          }
        } else {
          delayMs = Math.pow(2, attempt) * 2000; // 4s, 8s, 16s...
        }
        logger.warn(`MS Graph API rate limited (429). Retrying in ${delayMs}ms (attempt ${attempt}/${maxRetries})...`);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      throw err;
    }
  }
}

/**
 * Fetch one attachment's payload from Graph.
 *
 * Reading a single attachment by id returns it with `contentBytes` populated, which is why the
 * listing call deliberately omits that field — the bytes come from here, only for attachments
 * somebody actually wants. Exported so the on-demand download route stores payloads exactly the
 * way the sync path does.
 */
export async function fetchGraphAttachmentContent(client: Client, messageId: string, attachmentId: string) {
  const att: GraphAttachment | undefined = await graphCallWithRetry(() =>
    client.api(`/me/messages/${messageId}/attachments/${attachmentId}`).options(graphTimeout()).get(),
  );
  if (!att?.contentBytes) {
    throw new Error(`MS Graph attachment ${attachmentId} returned no content`);
  }
  return Buffer.from(att.contentBytes, 'base64');
}

const isDeltaLink = (value: unknown): value is string => typeof value === 'string';

export class MsSyncService {
  private readonly ingester: EmailIngesterService;

  constructor(
    private readonly db: Kysely<Models>,
    private readonly oauthSvc: MsOAuthService,
  ) {
    this.ingester = new EmailIngesterService(db, 'ms');
  }

  public async syncTenant(tenantId: string, campaignId: string, requestedBy: string): Promise<{ inserted: number }> {
    // Taken BEFORE the access token, so a reconnect between the two cannot pair the new account's
    // token with the old account's row: the first check below would see the change and stop.
    const run = await MailboxSyncRun.start(this.db, 'ms', tenantId, campaignId);
    if (!run) return { inserted: 0 }; // disconnected since the job was queued
    const auth: GraphAuth = { token: await this.oauthSvc.getValidToken(tenantId, campaignId) };
    const client = this.buildGraphClient(auth);
    // Every Graph call of the run goes through this: a token that expires or is refused mid-run is
    // renewed once and the call repeated (renewing throws when the mailbox must be reconnected).
    const call = <T>(fn: () => Promise<T>): Promise<T> => this.withTokenRenewal(auth, tenantId, campaignId, fn);
    const actorId = await this.ingester.resolveActorId(tenantId, campaignId, requestedBy);

    // Read stored delta map.
    // A sentinel value { _needs_full_sync: true } signals that all folders must be fully resynced
    // (set on reconnect or after removeAllLocalEmails). The run overwrites it with real
    // positions at the first folder checkpoint (MailboxSyncRun.checkpoint), so no explicit clear is needed.
    // The same value also holds, per folder, the messages that could not be saved yet — see
    // FolderRetryList. (A legacy plain URL string is not valid JSON and reads as empty.)
    const state = parseSyncState(run.storedState, isDeltaLink);

    let inserted = 0;
    /** Every message Graph listed in this run, whatever folder it is in. */
    const listedIds = new Set<string>();
    const windowStart = new Date(Date.now() - INITIAL_SYNC_WINDOW_HOURS * 60 * 60 * 1000);

    for (const folder of SYNC_FOLDERS) {
      if (!(await run.isCurrent())) return { inserted };
      const folderDeltaLink = state.positions[folder.wellKnownName] || null;
      const retryList = new FolderRetryList(state.retries[folder.wellKnownName]);
      const starts = new MessageStarts(run, state, {
        provider: 'ms',
        tenantId,
        campaignId,
        folder: folder.wellKnownName,
      });

      // An initial walk the page cap cut off last time carries on where it stopped, with its own
      // window. Its listing is incomplete by definition, so it never runs the sweep.
      const resumed = folderDeltaLink ? decodeResumeInitial(folderDeltaLink) : null;
      let folderWindowStart = resumed?.windowStart ?? windowStart;
      let continuesCutOffWalk = resumed !== null;

      let pageUrl: string | null = resumed
        ? resumed.pageUrl
        : (folderDeltaLink ?? initialDeltaUrl(folder.wellKnownName, folderWindowStart));

      let isInitialSync = folderDeltaLink === null || resumed !== null;
      let hasMore = true;

      // Each page is ingested as it arrives — the $select includes full HTML bodies, so
      // accumulating pages first (as this used to) held an unbounded array of complete messages
      // whenever Graph declined the window $filter or a delta covered a long gap. Only the ids
      // are kept across pages, for the reconciliation sweep below.
      const serverMsIds = new Set<string>();
      let pagesFetched = 0;
      let truncated = false;

      while (pageUrl && hasMore) {
        if (pagesFetched >= MAX_PAGES_PER_FOLDER_SYNC) {
          truncated = true;
          // Store the page we would read next, so the next run continues instead of repeating.
          state.positions[folder.wellKnownName] = isInitialSync
            ? encodeResumeInitial(folderWindowStart, pageUrl)
            : pageUrl;
          logger.warn(
            { folder: folder.wellKnownName, pages: pagesFetched },
            'MS Graph sync stopped at the per-folder page cap; the next run will continue',
          );
          break;
        }

        const url = pageUrl;
        let messages: GraphMessage[];
        try {
          const response: GraphPage<GraphMessage> = await call(() =>
            graphCallWithRetry(() => client.api(url).header('Prefer', PREFER_HTML_BODY).options(graphTimeout()).get()),
          );
          messages = response.value ?? [];

          const nextLink = response['@odata.nextLink'] ?? null;
          const deltaLink = response['@odata.deltaLink'] ?? null;

          if (deltaLink) {
            state.positions[folder.wellKnownName] = deltaLink;
            hasMore = false;
          } else if (nextLink) {
            pageUrl = nextLink;
          } else {
            hasMore = false;
          }
        } catch (err) {
          if (getStatusCode(err) === 410) {
            // Delta link expired for this folder, clear it
            delete state.positions[folder.wellKnownName];
            isInitialSync = true;
            // Ids from the expired walk no longer describe the listing we are about to fetch.
            // (Messages already ingested from those pages are fine — ingestion dedupes on the
            // `ms:` key and re-attaches a detached row.)
            serverMsIds.clear();
            // Restart bounded, exactly like a first sync — an expired delta link must not become a
            // back door to re-enumerating the whole mailbox.
            folderWindowStart = windowStart;
            continuesCutOffWalk = false;
            pageUrl = initialDeltaUrl(folder.wellKnownName, folderWindowStart);
            continue;
          }
          // A 401 has already been through one token renewal (see withTokenRenewal).
          throw err;
        }
        pagesFetched++;
        // Checked after the request rather than before it, so a reset, reconnect or disconnect that
        // landed while the page was in flight still stops the run before anything is filed.
        if (!(await run.isCurrent())) return { inserted };

        // Process this page's messages before fetching the next one
        for (const msg of messages) {
          if (msg['@removed']) {
            // `@removed` on a FOLDER-scoped delta means "no longer in this folder", not "deleted".
            // Archiving a message in Outlook, dragging it elsewhere, or an inbox rule filing it all
            // produce this on the very next incremental sync. So this detaches the CRM's copy — hides
            // it from the folder listing, keeps the row and every comment, assignment and status on
            // it. It used to hard-delete all of that.
            const msId = msg.id;
            if (msId) {
              await this.ingester.detachMessage(tenantId, campaignId, msId);
              retryList.resolve(String(msId));
            }
            continue;
          }

          serverMsIds.add(String(msg.id));

          // Belt-and-braces on the initial window: if Graph ignored the $filter, skip anything older
          // rather than ingesting it. Cheap here, and it keeps the bound honest either way.
          if (isInitialSync && msg.receivedDateTime) {
            const received = new Date(msg.receivedDateTime);
            if (!isNaN(received.getTime()) && received < folderWindowStart) continue;
          }

          const start = await starts.begin(String(msg.id));
          if (start === 'stop') return { inserted };
          if (start === 'skip') {
            retryList.resolve(String(msg.id));
            continue;
          }
          try {
            const wasSaved = await this.saveMessage(client, call, msg, tenantId, campaignId, actorId, folder, run);
            if (wasSaved) inserted++;
            starts.end(String(msg.id));
            retryList.resolve(String(msg.id));
          } catch (err) {
            starts.end(String(msg.id));
            const status = getStatusCode(err);
            if (status === 401 || status === 429) {
              // Refused because of the account, not the message: keep it for the next run without
              // using up one of its tries.
              retryList.postpone([String(msg.id)]);
              continue;
            }
            await this.countFailedSave(retryList, String(msg.id), err, tenantId, campaignId, folder.wellKnownName);
          }
        }
      }

      for (const id of serverMsIds) listedIds.add(id);

      // Reconcile disappearances on an initial/restarted sync: anything local with an `ms:` key that
      // is in none of the synced folders has been deleted, archived or moved away. We cannot tell
      // which, so it is detached (hidden from the folder, row and CRM data kept), never destroyed.
      //
      // Missing from THIS folder is not enough. Staff file mail in pplCRM only ("Not spam", "Mark as
      // spam", Restore), so a row filed here can still be in another Outlook folder. Detaching it
      // hid it, and the listing of its real folder then moved it back there. Whatever this run has
      // not listed yet is therefore looked up in the other folders.
      //
      // The candidate set MUST be scoped to the window we fetched. `serverMsIds` only covers mail
      // since `windowStart`, so comparing against every local row would read the whole older archive
      // as deleted — and since an expired delta link forces this path, that would silently wipe a
      // long-established mailbox. A truncated walk skips the sweep for the same reason: an
      // incomplete listing would read everything after the cap as deleted.
      if (isInitialSync && !truncated && !continuesCutOffWalk) {
        if (!(await run.isCurrent())) return { inserted };
        const localEmails = await this.db
          .selectFrom('emails')
          .innerJoin('email_headers', 'email_headers.email_id', 'emails.id')
          .select(['emails.id as id', 'emails.provider_message_id as provider_message_id'])
          .where('emails.tenant_id', '=', tenantId)
          .where('emails.campaign_id', '=', campaignId)
          .where('emails.folder_id', '=', folder.pplcrmId)
          .where('emails.provider_message_id', 'like', 'ms:%')
          .where('emails.detached_at', 'is', null)
          // A row in the CRM's own Trash was put there by a user, not by the mailbox, so the
          // mailbox's listing has no say over it.
          .where('emails.deleted_at', 'is', null)
          .where('email_headers.tenant_id', '=', tenantId)
          .where('email_headers.date_sent', '>=', folderWindowStart)
          .execute();

        for (const localEmail of localEmails) {
          const providerKey = localEmail.provider_message_id ?? '';
          const msId = providerKey.replace(/^ms:/, '');
          if (listedIds.has(msId)) continue;
          if (await this.isInAnotherFolder(client, call, folder.wellKnownName, msId)) continue;
          await this.ingester.detachMessage(tenantId, campaignId, msId);
        }
      }

      // Messages earlier syncs could not save. The delta link is already past them, so they are
      // fetched by id. The request goes through the folder, so a message that was moved or deleted
      // since is a 404. The initial window does not apply: these were accepted when first listed.
      for (const msgId of retryList.untriedIds()) {
        const start = await starts.begin(msgId);
        if (start === 'stop') return { inserted };
        if (start === 'skip') {
          retryList.resolve(msgId);
          continue;
        }
        try {
          const msg = await this.fetchFromFolder(client, call, folder.wellKnownName, msgId);
          if (msg && (await this.saveMessage(client, call, msg, tenantId, campaignId, actorId, folder, run)))
            inserted++;
          starts.end(msgId);
          retryList.resolve(msgId);
        } catch (err) {
          starts.end(msgId);
          const status = getStatusCode(err);
          if (status === 401 || status === 429) {
            // Refused because of the account, not the message: the rest stay listed, no try used.
            logger.warn(
              { tenantId, campaignId, folder: folder.wellKnownName, status },
              'MS Graph refused further requests; the remaining retries are left for the next sync',
            );
            break;
          }
          await this.countFailedSave(retryList, msgId, err, tenantId, campaignId, folder.wellKnownName);
        }
      }
      state.retries[folder.wellKnownName] = retryList.toJSON();
      delete state.started?.[folder.wellKnownName];

      // Checkpoint per folder, so a later folder failing does not discard earlier progress. Written
      // only if the connection is still the one this run started on (see MailboxSyncRun);
      // otherwise the run stops here.
      if (!(await run.checkpoint(serializeSyncState(state)))) return { inserted };
    }

    return { inserted };
  }

  public async removeAllLocalEmails(tenantId: string, campaignId: string): Promise<void> {
    await this.ingester.removeAllLocalEmails(tenantId, campaignId);
  }

  /**
   * Whether the message is in a synced folder other than `wellKnownName`. Asked with a request per
   * folder, only for a stored message that a complete listing of `wellKnownName` did not contain. Any
   * failure but Graph saying that it has no such message there is thrown: the folder's position is then
   * not saved, and the next run lists the folder and asks again.
   */
  private async isInAnotherFolder(
    client: Client,
    call: <T>(fn: () => Promise<T>) => Promise<T>,
    wellKnownName: string,
    msgId: string,
  ): Promise<boolean> {
    for (const other of SYNC_FOLDERS) {
      if (other.wellKnownName === wellKnownName) continue;
      const path = `/me/mailFolders/${other.wellKnownName}/messages/${encodeURIComponent(msgId)}?$select=id`;
      try {
        const found: unknown = await call(() =>
          graphCallWithRetry(() => client.api(path).options(graphTimeout()).get()),
        );
        if (isRecord(found) && typeof found['id'] === 'string') return true;
      } catch (err) {
        if (!NO_SUCH_MESSAGE_STATUSES.has(getStatusCode(err) ?? 0)) throw err;
      }
    }
    return false;
  }

  /** One message by id, or null when it is no longer in this folder. */
  private async fetchFromFolder(
    client: Client,
    call: <T>(fn: () => Promise<T>) => Promise<T>,
    wellKnownName: string,
    msgId: string,
  ): Promise<GraphMessage | null> {
    try {
      return await call(() =>
        graphCallWithRetry(() =>
          client
            .api(`/me/mailFolders/${wellKnownName}/messages/${encodeURIComponent(msgId)}?${MESSAGE_SELECT}`)
            .header('Prefer', PREFER_HTML_BODY)
            .options(graphTimeout())
            .get(),
        ),
      );
    } catch (err) {
      if (getStatusCode(err) === 404) return null;
      throw err;
    }
  }

  /**
   * The message's In-Reply-To Message-ID. Graph has no property for it, and a Sent Items copy
   * usually carries no `internetMessageHeaders` (it never passed through transport), so it is read
   * from the MAPI property Outlook sets on a reply, PidTagInReplyToId (`String 0x1042`). One extra
   * request, made only for a message just stored in Sent. Any failure answers null: the original
   * is then simply not marked.
   */
  private async fetchInReplyTo(
    client: Client,
    call: <T>(fn: () => Promise<T>) => Promise<T>,
    msgId: string,
  ): Promise<string | null> {
    try {
      const res: unknown = await call(() =>
        client
          .api(`/me/messages/${encodeURIComponent(msgId)}?$select=id&$expand=${IN_REPLY_TO_EXPAND}`)
          .options(graphTimeout())
          .get(),
      );
      return inReplyToOfGraphMessage(res);
    } catch {
      return null;
    }
  }

  /**
   * The Reply-To of a message Graph listed without that property. A delta link keeps the $select it
   * was created with, so a mailbox connected before `replyTo` was added to it never returns it, and
   * a new message needs this one extra request. Throws when the request fails: the caller must then
   * not save the message, because a reply to it would go to the wrong address.
   */
  private async fetchReplyTo(
    client: Client,
    call: <T>(fn: () => Promise<T>) => Promise<T>,
    msgId: string,
  ): Promise<string | null> {
    try {
      const res: GraphMessage = await call(() =>
        graphCallWithRetry(() =>
          client
            .api(`/me/messages/${encodeURIComponent(msgId)}?$select=id,replyTo`)
            .options(graphTimeout())
            .get(),
        ),
      );
      return replyToOfGraphMessage(res);
    } catch (err) {
      if (getStatusCode(err) === 404) return null; // moved or deleted since it was listed
      throw err;
    }
  }

  private async countFailedSave(
    retryList: FolderRetryList,
    msgId: string,
    err: unknown,
    tenantId: string,
    campaignId: string,
    folder: string,
  ): Promise<void> {
    // If the database is what failed, this read fails too and ends the run. Nothing is recorded
    // then, so no message loses a try and the same range is read again.
    await this.oauthSvc.getDeltaLink(tenantId, campaignId);
    recordFailedSave(retryList, msgId, err, { provider: 'ms', tenantId, campaignId, folder });
  }

  /**
   * Run one Graph call; when Graph refuses the access token, renew it once and repeat the call.
   *
   * Access that was removed is refused before the token expires, and a long run outlives a token's
   * hour. Renewing tells the two apart: it throws when the mailbox must be reconnected (which ends
   * the run), and otherwise the rest of the run uses the new token. A second refusal is thrown.
   */
  private async withTokenRenewal<T>(
    auth: GraphAuth,
    tenantId: string,
    campaignId: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (getStatusCode(err) !== 401) throw err;
      auth.token = await this.oauthSvc.getValidToken(tenantId, campaignId, { forceRefresh: true });
      return await fn();
    }
  }

  /**
   * List a message's attachments as METADATA ONLY.
   *
   * `/attachments` without a $select returns `contentBytes` for every attachment, i.e. it downloads
   * the entire payload set just to find out what is there. Selecting the metadata fields keeps the
   * listing cheap; the ingester then decides which payloads are worth fetching.
   *
   * Throws when the listing fails. The caller must then NOT save the message: saved without its
   * attachments, it would be deduped on every later sync and the attachments never listed.
   */
  private async listAttachments(
    client: Client,
    call: <T>(fn: () => Promise<T>) => Promise<T>,
    msId: string,
    folderId: string,
  ): Promise<GraphAttachmentMeta[]> {
    const list = async (select: string): Promise<GraphAttachmentMeta[]> => {
      const res: GraphPage<GraphAttachment> | undefined = await call(() =>
        graphCallWithRetry(() =>
          client.api(`/me/messages/${msId}/attachments?$select=${select}`).options(graphTimeout()).get(),
        ),
      );
      return (Array.isArray(res?.value) ? res.value : []).map(toAttachmentMeta);
    };

    try {
      return await list(ATTACHMENT_SELECT_WITH_CID);
    } catch (err) {
      if (getStatusCode(err) !== 400) throw err;
    }

    const attachments = await list(ATTACHMENT_SELECT);
    // Content ids only matter for rewriting inline images, which Spam never does.
    if (!allowsInlineImages(folderId)) return attachments;
    for (const att of attachments) {
      if (!att.isInline || !att.id) continue;
      // Read alone, an attachment comes back as its full type with `contentId` — and with its
      // payload, which is kept so the ingester does not download it a second time.
      const full: GraphAttachment | undefined = await call(() =>
        graphCallWithRetry(() =>
          client.api(`/me/messages/${msId}/attachments/${att.id}`).options(graphTimeout()).get(),
        ),
      );
      att.contentId = typeof full?.contentId === 'string' ? full.contentId : null;
      if (typeof full?.['@odata.type'] === 'string') att.odataType = full['@odata.type'];
      if (typeof full?.contentBytes === 'string') att.prefetched = Buffer.from(full.contentBytes, 'base64');
    }
    return attachments;
  }

  private async saveMessage(
    client: Client,
    call: <T>(fn: () => Promise<T>) => Promise<T>,
    msg: GraphMessage,
    tenantId: string,
    campaignId: string,
    requestedBy: string,
    folder: { wellKnownName: string; pplcrmId: string },
    run: MailboxSyncRun,
  ): Promise<boolean> {
    const msId: string = msg.id ?? '';
    if (!msId) return false;
    const folderId = folder.pplcrmId;

    const fromEmail = msg.from?.emailAddress?.address ?? null;
    const toEmail = msg.toRecipients?.[0]?.emailAddress?.address ?? null;
    const subject = msg.subject ?? null;
    let dateSent = msg.receivedDateTime ? new Date(msg.receivedDateTime) : new Date();
    if (isNaN(dateSent.getTime())) {
      dateSent = new Date();
    }
    const content: string = msg.body?.content ?? '';
    // Graph still answers `text` when it cannot convert; escape it rather than pass it off as HTML.
    const bodyHtml = String(msg.body?.contentType ?? '').toLowerCase() === 'text' ? plainTextToHtml(content) : content;

    // A message already stored needs nothing listed: ingestion only re-attaches or re-files it.
    // Delta reports every change (a message read in Outlook, a flag set), so listing here cost one
    // Graph call per changed message per run for nothing.
    const alreadyStored = await this.ingester.hasMessage(tenantId, campaignId, msId);

    const replyTo =
      alreadyStored || msg.replyTo !== undefined
        ? replyToOfGraphMessage(msg)
        : await this.fetchReplyTo(client, call, msId);

    // Always listed for a new message: Graph's `hasAttachments` is false when every file is marked
    // inline, and some programs mark an ordinary file inline.
    const graphAttachments = alreadyStored ? [] : await this.listAttachments(client, call, msId, folderId);

    // A $select response may omit `@odata.type`, so only exclude an attachment when we positively
    // know it is not a file (an item or reference attachment has no payload to store).
    const fileAttachments = graphAttachments.filter(
      (att) => !att.odataType || att.odataType === '#microsoft.graph.fileAttachment',
    );

    // Map MS Graph attachments to IngestableEmail attachments
    const attachments = fileAttachments.map((att) => ({
      name: att.name,
      contentType: att.contentType,
      size: att.size,
      contentId: att.contentId,
      isInline: att.isInline,
      remoteRef: att.id || null,
      fetchContent: async () => att.prefetched ?? (await call(() => fetchGraphAttachmentContent(client, msId, att.id))),
    }));

    // Map recipients
    const recipients: Array<{ kind: 'to' | 'cc' | 'bcc'; name: string | null; email: string }> = [];
    const toList = msg.toRecipients ?? [];
    const ccList = msg.ccRecipients ?? [];
    const bccList = msg.bccRecipients ?? [];

    toList.forEach((r) => {
      recipients.push({ kind: 'to', name: r.emailAddress?.name ?? null, email: r.emailAddress?.address ?? '' });
    });
    ccList.forEach((r) => {
      recipients.push({ kind: 'cc', name: r.emailAddress?.name ?? null, email: r.emailAddress?.address ?? '' });
    });
    bccList.forEach((r) => {
      recipients.push({ kind: 'bcc', name: r.emailAddress?.name ?? null, email: r.emailAddress?.address ?? '' });
    });

    const ingestable: IngestableEmail = {
      id: msId,
      internetMessageId: msg.internetMessageId ?? null,
      replyTo,
      fromEmail,
      fromName: msg.from?.emailAddress?.name ?? null,
      toEmail,
      subject,
      dateSent,
      bodyHtml,
      recipients,
      attachments,
      // Asked only on a Message-ID collision in this folder (see `ingestEmail`): a 404 from the
      // folder means the stored id is gone from it — a sent draft's id, or a message moved out and
      // back in. Any other failure counts as still there, so nothing is re-pointed on a guess.
      isStillInFolder: async (otherId: string) => {
        try {
          return (await this.fetchFromFolder(client, call, folder.wellKnownName, otherId)) !== null;
        } catch {
          return true;
        }
      },
      // Asked only for a message newly stored in Sent (a reply written in Outlook marks its original).
      inReplyTo: () => this.fetchInReplyTo(client, call, msId),
    };

    return this.ingester.ingestEmail(ingestable, tenantId, campaignId, requestedBy, folderId, run);
  }

  /** The client reads the token on every request, so a renewal mid-run takes effect at once. */
  private buildGraphClient(auth: GraphAuth): Client {
    return Client.init({
      authProvider: (done) => done(null, auth.token),
    });
  }
}
