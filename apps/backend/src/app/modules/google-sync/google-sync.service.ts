import type { Kysely } from 'kysely';
import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import type { GoogleOAuthService } from './google-oauth.service';
import type { IngestableEmail } from '../emails/services/email-ingester.service';
import { EmailIngesterService } from '../emails/services/email-ingester.service';
import {
  FolderRetryList,
  MailboxSyncRun,
  MessageStarts,
  ProviderRefusedError,
  parseSyncState,
  recordFailedSave,
  serializeSyncState,
} from '../emails/services/sync-retry-list';
import { MailboxReconnectRequiredError } from '../emails/services/mailbox-reconnect';
import { bracketedAddress, nameBeforeAddress, splitAddressList } from '../../lib/mail/address-list';
import { plainTextToHtml } from '../emails/services/email-body-text';
import { ALL_FOLDERS } from '../../../../../../libs/common/src/lib/emails';
import { logger } from '../../logger';
import type { GmailAttachmentBody, GmailMessage, GmailMessageList, GmailPart } from './gmail-payload';
import { gmailHeader } from './gmail-payload';

const MAX_MESSAGES_PER_SYNC = 50;

/** A message part that is stored as a file. */
interface GmailAttachment {
  filename: string;
  mimeType: string;
  attachmentId: string;
  size: number;
  cid: string | null;
  isInline: boolean;
}

/**
 * How far back a first sync reaches.
 *
 * Connecting a mailbox used to pull its entire history — every message, body and attachment, for
 * every folder — which for a real account meant a job that could not finish inside its timeout and
 * restarted from zero on each retry, and a triage queue full of mail the user dealt with months
 * ago. Two days is enough that the inbox has substance immediately, and short enough that connecting
 * completes in seconds. Everything after that arrives incrementally.
 */
const INITIAL_SYNC_WINDOW_HOURS = 48;
const SECONDS_PER_HOUR = 3600;

/** Overlap buffer on incremental syncs, so a message landing mid-run is not missed. */
const INCREMENTAL_OVERLAP_SECONDS = 60;

// Total-request deadline per attempt (same AbortSignal.timeout idiom as the other providers).
// Without it a black-holed Gmail call holds a worker slot for undici's ~300s defaults.
const GMAIL_REQUEST_TIMEOUT_MS = 30_000;

async function fetchWithRetry(url: string, init?: RequestInit, maxRetries = 3): Promise<Response> {
  let attempt = 0;
  while (true) {
    attempt++;
    // A fresh timeout signal per attempt — a single AbortSignal.timeout starts ticking at
    // creation and would already be aborted by the time a rate-limited retry runs. A caller's
    // own signal is COMBINED with (never substituted for) the deadline: substituting let a
    // future caller-supplied signal silently span all retries (REVIEW7 B8).
    const timeout = AbortSignal.timeout(GMAIL_REQUEST_TIMEOUT_MS);
    const res = await fetch(url, {
      ...init,
      signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
    });
    if (res.status === 429 && attempt <= maxRetries) {
      const retryAfterHeader = res.headers.get('Retry-After');
      let delayMs = 5000;
      if (retryAfterHeader) {
        const parsed = parseInt(retryAfterHeader, 10);
        if (!isNaN(parsed)) {
          delayMs = parsed * 1000;
        } else {
          const parsedDate = Date.parse(retryAfterHeader);
          if (!isNaN(parsedDate)) {
            delayMs = Math.max(0, parsedDate - Date.now());
          }
        }
      } else {
        delayMs = Math.pow(2, attempt) * 2000; // 4s, 8s, 16s...
      }
      logger.warn(
        `Google API rate limited (429) on ${url}. Retrying in ${delayMs}ms (attempt ${attempt}/${maxRetries})...`,
      );
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      continue;
    }
    return res;
  }
}

/**
 * Whether Gmail refused a request because of the account (expired token, used-up quota) rather than
 * the message asked for. Gmail reports some quota refusals as 403 with a `...LimitExceeded` reason.
 */
function isAccountRefusal(status: number, body: string): boolean {
  return status === 401 || status === 429 || (status === 403 && body.includes('LimitExceeded'));
}

/**
 * Whether Gmail refused because the user did not grant the mail permission (Google lets them untick
 * it while connecting). Only connecting again can add it.
 */
function isMissingPermission(status: number, body: string): boolean {
  return (
    status === 403 && (body.includes('ACCESS_TOKEN_SCOPE_INSUFFICIENT') || body.includes('insufficientPermissions'))
  );
}

const isEpochSeconds = (value: unknown): value is number => typeof value === 'number';

/** How many messages a run saves between checks that the connection is still the one it started on. */
const MESSAGES_BETWEEN_RUN_CHECKS = 25;

/**
 * Gmail list queries leave out Spam and Trash unless asked, so `label:TRASH` and `label:SPAM` on
 * their own return nothing and those folders never synced.
 */
const LABELS_NEEDING_SPAM_TRASH = new Set(['TRASH', 'SPAM']);

/**
 * The one CRM folder a Gmail message belongs in, from its labels.
 *
 * Gmail labels are not folders: one message (one id) can carry INBOX and SENT at once (mail sent to
 * yourself), and is listed under each. The CRM files it once, so each listing must agree on where.
 * Trash and Spam win because Gmail removes INBOX on the way in and restores it on the way out;
 * INBOX wins over SENT so a message to yourself is filed where replies are worked.
 */
function folderForGmailLabels(labelIds: readonly string[]): string | null {
  if (labelIds.includes('TRASH')) return ALL_FOLDERS.TRASH;
  if (labelIds.includes('SPAM')) return ALL_FOLDERS.SPAM;
  if (labelIds.includes('INBOX')) return ALL_FOLDERS.INBOX;
  if (labelIds.includes('SENT')) return ALL_FOLDERS.SENT;
  return null;
}

/** The `charset=` of a MIME part's Content-Type header, if it names one. */
function charsetOf(contentType: string): string | null {
  const match = /charset\s*=\s*"?([^";\s]+)"?/i.exec(contentType);
  return match ? (match[1] ?? null) : null;
}

/**
 * Decode a text part's bytes in the charset the part declares. Gmail hands over the raw bytes, so
 * reading everything as UTF-8 turned every Latin-1 or Windows-1252 accent into a replacement
 * character. An unknown or missing label falls back to UTF-8.
 */
function decodeText(bytes: Buffer, charset: string | null): string {
  if (charset) {
    try {
      return new TextDecoder(charset.toLowerCase()).decode(bytes);
    } catch {
      // RangeError: a label TextDecoder does not know. Fall through to UTF-8.
    }
  }
  return bytes.toString('utf8');
}

/** The usual ending where the second half of the MIME type is not one. */
const ENDINGS: Partial<Record<string, string>> = {
  'image/jpeg': 'jpg',
  'image/svg+xml': 'svg',
  'text/plain': 'txt',
  'text/calendar': 'ics',
  'message/rfc822': 'eml',
};

/** A file name for a part that has none: `image.png`, `attachment.ics`, or `attachment`. */
function nameFromType(mimeType: string | undefined): string {
  const [kind = '', format = ''] = (mimeType ?? '').split('/');
  const ending = ENDINGS[mimeType ?? ''] ?? (/^[a-z0-9]{2,5}$/.test(format) ? format : '');
  return `${kind === 'image' ? 'image' : 'attachment'}${ending ? `.${ending}` : ''}`;
}

export class GoogleSyncService {
  private readonly ingester: EmailIngesterService;

  constructor(
    private readonly db: Kysely<Models>,
    private readonly oauthSvc: GoogleOAuthService,
  ) {
    this.ingester = new EmailIngesterService(db, 'google');
  }

  public async syncTenant(tenantId: string, campaignId: string, requestedBy: string): Promise<{ inserted: number }> {
    // Taken BEFORE the access token, so a reconnect between the two cannot pair the new account's
    // token with the old account's row: the first check below would see the change and stop.
    const run = await MailboxSyncRun.start(this.db, 'google', tenantId, campaignId);
    if (!run) return { inserted: 0 }; // disconnected since the job was queued
    const accessToken = await this.oauthSvc.getValidToken(tenantId, campaignId);
    const actorId = await this.ingester.resolveActorId(tenantId, campaignId, requestedBy);

    // Map Gmail label names to pplcrm folder IDs
    const syncFolders = [
      { label: 'INBOX', pplcrmId: ALL_FOLDERS.INBOX },
      { label: 'SENT', pplcrmId: ALL_FOLDERS.SENT },
      { label: 'TRASH', pplcrmId: ALL_FOLDERS.TRASH },
      { label: 'SPAM', pplcrmId: ALL_FOLDERS.SPAM },
    ];

    // Stored delta_link is a JSON-encoded map of label -> last_sync_time (epoch seconds).
    // A sentinel value { _needs_full_sync: true } signals that all folders must be fully resynced
    // (set on reconnect or after removeAllLocalEmails). The run overwrites it with real
    // positions at the first folder checkpoint (MailboxSyncRun.checkpoint), so no explicit clear is needed.
    // The same value also holds, per folder, the messages that could not be saved yet — see
    // FolderRetryList.
    const state = parseSyncState(run.storedState, isEpochSeconds);

    let inserted = 0;
    const currentSyncTime = Math.floor(Date.now() / 1000);

    for (const folder of syncFolders) {
      if (!(await run.isCurrent())) return { inserted };
      const folderLastSync = state.positions[folder.label] || 0;

      let pageToken: string | null = null;
      let hasMore = true;
      const allMessageIds: string[] = [];

      // Query Gmail messages: `label:<LABEL>` bounded by `after:<epoch_seconds>`.
      //
      // Incremental runs resume from the stored watermark (minus an overlap buffer). A first sync —
      // or a forced re-sync, which clears the watermark — reaches back only INITIAL_SYNC_WINDOW_HOURS.
      // There is deliberately no unbounded branch: every query carries an `after:` clause.
      const windowStart =
        folderLastSync > 0
          ? folderLastSync - INCREMENTAL_OVERLAP_SECONDS
          : currentSyncTime - INITIAL_SYNC_WINDOW_HOURS * SECONDS_PER_HOUR;
      const q = `label:${folder.label} after:${windowStart}`;

      while (hasMore) {
        const urlParams = new URLSearchParams({
          maxResults: String(MAX_MESSAGES_PER_SYNC),
          q,
        });
        if (pageToken) urlParams.set('pageToken', pageToken);
        if (LABELS_NEEDING_SPAM_TRASH.has(folder.label)) urlParams.set('includeSpamTrash', 'true');
        if (pageToken && !(await run.isCurrent())) return { inserted };

        const res = await fetchWithRetry(
          `https://gmail.googleapis.com/gmail/v1/users/me/messages?${urlParams.toString()}`,
          {
            headers: { Authorization: `Bearer ${accessToken}` },
          },
        );

        if (!res.ok) {
          const errText = await res.text();
          if (isMissingPermission(res.status, errText)) {
            await this.oauthSvc.markNeedsReconnect(tenantId, campaignId, 'missing_mail_permission');
            throw new MailboxReconnectRequiredError('google');
          }
          if (res.status === 401) {
            // Access that was removed is refused here before the access token expires. Renewing it now
            // tells the two cases apart: it throws when the mailbox must be reconnected, and
            // otherwise the retry of this job uses the new token.
            await this.oauthSvc.getValidToken(tenantId, campaignId, { forceRefresh: true });
          }
          throw new Error(`Gmail API error: ${errText}`);
        }

        const data: GmailMessageList = await res.json();
        const messages = data.messages ?? [];
        allMessageIds.push(...messages.map((m) => m.id));

        if (data.nextPageToken) {
          pageToken = data.nextPageToken;
        } else {
          hasMore = false;
        }
      }

      // Process all messages fetched, then the ones earlier syncs could not save
      const listedIds = new Set(allMessageIds);
      const retryList = new FolderRetryList(state.retries[folder.label]);
      const starts = new MessageStarts(run, state, { provider: 'google', tenantId, campaignId, folder: folder.label });
      const idsToSave = [...new Set([...allMessageIds, ...retryList.untriedIds()])];
      for (const [index, msgId] of idsToSave.entries()) {
        // Also before the first one: the listing above took time, and a disconnect or a reconnect
        // with another account must not have this run file the old account's mail.
        if (index % MESSAGES_BETWEEN_RUN_CHECKS === 0 && !(await run.isCurrent())) return { inserted };
        const start = await starts.begin(msgId);
        if (start === 'stop') return { inserted };
        if (start === 'skip') {
          retryList.resolve(msgId);
          continue;
        }
        try {
          const wasSaved = await this.syncMessageDetails(
            accessToken,
            msgId,
            tenantId,
            campaignId,
            actorId,
            folder.pplcrmId,
            // A listed message is in the folder by definition; one fetched by id may have left it.
            listedIds.has(msgId) ? null : folder.label,
            run,
          );
          if (wasSaved) inserted++;
          starts.end(msgId);
          retryList.resolve(msgId);
        } catch (err) {
          starts.end(msgId);
          if (err instanceof ProviderRefusedError) {
            // Every further request would be refused as well. Keep this message and the ones not
            // reached yet for the next sync, without using up a try.
            const postponed = idsToSave.slice(index);
            retryList.postpone(postponed);
            logger.warn(
              { tenantId, campaignId, folder: folder.label, postponed: postponed.length },
              'Gmail refused further requests; the remaining messages are left for the next sync',
            );
            break;
          }
          // If the database is what failed, this read fails too and ends the run. Nothing is
          // recorded then, so no message loses a try and the same range is read again.
          await this.oauthSvc.getDeltaLink(tenantId, campaignId);
          recordFailedSave(retryList, msgId, err, { provider: 'google', tenantId, campaignId, folder: folder.label });
        }
      }

      state.positions[folder.label] = currentSyncTime;
      state.retries[folder.label] = retryList.toJSON();
      delete state.started?.[folder.label];

      // Reconcile disappearances. Gmail has no tombstones, so the only way to notice a message that
      // is no longer in this label is to compare against what the server just returned. "No longer
      // in this label" covers archiving and moving as well as deleting, and this comparison is
      // fallible besides (it trusts a sender-supplied `Date:` header against Gmail's own
      // received-time filter), so a message that fails it is DETACHED — hidden from the folder,
      // row and CRM comments/assignment/status kept — never destroyed.
      //
      // The candidate set MUST be scoped to the window we actually fetched. `allMessageIds` only
      // describes mail since `windowStart`, so comparing it against every local row would treat the
      // entire older archive as deleted — and because a forced re-sync clears the watermark, that
      // would wipe an established mailbox's history on the press of a button.
      if (folderLastSync === 0) {
        if (!(await run.isCurrent())) return { inserted };
        const localEmails = await this.db
          .selectFrom('emails')
          .innerJoin('email_headers', 'email_headers.email_id', 'emails.id')
          .select(['emails.id as id', 'emails.provider_message_id as provider_message_id'])
          .where('emails.tenant_id', '=', tenantId)
          .where('emails.campaign_id', '=', campaignId)
          .where('emails.folder_id', '=', folder.pplcrmId)
          .where('emails.provider_message_id', 'like', 'google:%')
          .where('emails.detached_at', 'is', null)
          // A row in the CRM's own Trash was put there by a user, not by the mailbox, so the
          // mailbox's listing has no say over it.
          .where('emails.deleted_at', 'is', null)
          .where('email_headers.tenant_id', '=', tenantId)
          .where('email_headers.date_sent', '>=', new Date(windowStart * 1000))
          .execute();

        for (const localEmail of localEmails) {
          const providerKey = localEmail.provider_message_id ?? '';
          const googleId = providerKey.replace(/^google:/, '');
          if (!listedIds.has(googleId)) {
            await this.ingester.detachMessage(tenantId, campaignId, googleId);
          }
        }
      }

      // Checkpoint per folder: a failure in Spam must not discard Inbox's progress, which would
      // otherwise send the next run back to a full re-fetch. Written only if the connection is
      // still the one this run started on (see MailboxSyncRun); otherwise the run stops here.
      if (!(await run.checkpoint(serializeSyncState(state)))) return { inserted };
    }

    return { inserted };
  }

  public async removeAllLocalEmails(tenantId: string, campaignId: string): Promise<void> {
    await this.ingester.removeAllLocalEmails(tenantId, campaignId);
  }

  private async syncMessageDetails(
    accessToken: string,
    msgId: string,
    tenantId: string,
    campaignId: string,
    requestedBy: string,
    folderId: string,
    requiredLabel: string | null,
    run: MailboxSyncRun,
  ): Promise<boolean> {
    const res = await fetchWithRetry(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${msgId}?format=full`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    if (!res.ok) {
      if (res.status === 404) {
        return false; // message deleted in the meantime
      }
      const errText = await res.text();
      const message = `Failed to fetch Gmail message ${msgId} details: ${errText}`;
      throw isAccountRefusal(res.status, errText) ? new ProviderRefusedError(message) : new Error(message);
    }

    const data: GmailMessage = await res.json();
    const labelIds: string[] = Array.isArray(data.labelIds) ? data.labelIds : [];
    if (requiredLabel && !labelIds.includes(requiredLabel)) return false;
    // File it by its labels, not by which listing it came from — see folderForGmailLabels.
    const targetFolderId = folderForGmailLabels(labelIds) ?? folderId;
    const payload = data.payload;
    if (!payload) return false;

    const getHeader = (name: string) => gmailHeader(payload.headers, name);

    const subject = getHeader('subject');
    const fromVal = getHeader('from');
    const toVal = getHeader('to');
    const dateVal = getHeader('date');
    const internetMessageId = getHeader('message-id');

    // Parse email addresses from "Name <email@domain.com>" format
    const extractEmail = (val: string | null): string | null => {
      if (!val) return null;
      return bracketedAddress(val) ?? val.trim();
    };

    const fromEmail = extractEmail(fromVal);
    const toEmail = extractEmail(toVal);
    let dateSent = dateVal ? new Date(dateVal) : new Date();
    if (isNaN(dateSent.getTime())) {
      dateSent = new Date();
    }

    // Parse body parts recursively
    const parts = payload.parts ? payload.parts : [payload];
    const { html, text, attachments } = this.parseGmailParts(parts);
    // A text-only message is escaped into HTML rather than passed off as HTML: the sanitizer would
    // strip anything in angle brackets (`<jane@example.org>`) and the line breaks would collapse.
    const bodyHtml = html || (text ? plainTextToHtml(text) : '');

    // Map attachments to the generic ingestable structure
    const mappedAttachments = attachments.map((att) => ({
      name: att.filename,
      contentType: att.mimeType,
      size: att.size,
      contentId: att.cid,
      isInline: att.isInline,
      // Kept so an attachment we choose not to download now can be fetched later. Gmail may
      // reissue an attachmentId, so the download path re-reads the message to get a fresh one
      // and treats this as a hint rather than a guarantee.
      remoteRef: att.attachmentId ?? null,
      fetchContent: async () => {
        const attRes = await fetchWithRetry(
          `https://gmail.googleapis.com/gmail/v1/users/me/messages/${msgId}/attachments/${att.attachmentId}`,
          { headers: { Authorization: `Bearer ${accessToken}` } },
        );
        if (!attRes.ok) {
          throw new Error(`Failed to fetch attachment ${att.filename} from Gmail`);
        }
        const attData: GmailAttachmentBody = await attRes.json();
        if (attData.data == null) throw new Error(`Gmail returned no content for attachment ${att.filename}`);
        return this.decodeBase64UrlToBuffer(attData.data);
      },
    }));

    // Parse recipients
    const recipients: Array<{ kind: 'to' | 'cc' | 'bcc'; name: string | null; email: string }> = [];

    const parseRecipientHeader = (val: string | null, kind: 'to' | 'cc' | 'bcc') => {
      if (!val) return;
      splitAddressList(val).forEach((trimmed) => {
        const email = bracketedAddress(trimmed) ?? trimmed;
        const nameMatch = trimmed.match(/^([^<]+)/);
        let name = nameMatch ? (nameMatch[1] as string).trim() : null;
        if (name) {
          name = name.replace(/^["']|["']$/g, ''); // strip quotes
        }
        recipients.push({ kind, name, email });
      });
    };

    parseRecipientHeader(getHeader('to'), 'to');
    parseRecipientHeader(getHeader('cc'), 'cc');
    parseRecipientHeader(getHeader('bcc'), 'bcc');

    const ingestable: IngestableEmail = {
      id: msgId,
      internetMessageId,
      replyTo: getHeader('reply-to'),
      fromEmail,
      fromName: fromVal ? nameBeforeAddress(fromVal) : null,
      toEmail,
      subject,
      dateSent,
      bodyHtml,
      recipients,
      attachments: mappedAttachments,
      isStillInFolder: async (otherId: string) => this.isStillLabelled(accessToken, otherId, targetFolderId),
      // Already in the full message's headers; read only for a message stored in Sent.
      inReplyTo: () => Promise.resolve(getHeader('in-reply-to')),
    };

    return this.ingester.ingestEmail(ingestable, tenantId, campaignId, requestedBy, targetFolderId, run);
  }

  /**
   * Whether Gmail still files the message with this id in the given CRM folder. Asked only when a
   * new message shares its Message-ID with a stored one (see `ingestEmail`); a lookup that fails for
   * any reason other than "not found" counts as still filed, so nothing is re-pointed on a guess.
   */
  private async isStillLabelled(accessToken: string, msgId: string, folderId: string): Promise<boolean> {
    const res = await fetchWithRetry(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(msgId)}?format=minimal`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    if (res.status === 404) return false;
    if (!res.ok) return true;
    const data: GmailMessage = await res.json();
    return folderForGmailLabels(Array.isArray(data.labelIds) ? data.labelIds : []) === folderId;
  }

  private parseGmailParts(parts: GmailPart[]): { html: string; text: string; attachments: GmailAttachment[] } {
    let html = '';
    let text = '';
    const attachments: GmailAttachment[] = [];

    const traverse = (part: GmailPart) => {
      const mimeType = part.mimeType?.toLowerCase();
      const filename = part.filename;
      const body = part.body;

      // Some programs leave the name of a picture inside the message out.
      if (body?.attachmentId) {
        const contentDisposition = gmailHeader(part.headers, 'content-disposition') ?? '';
        const contentIdHeader = gmailHeader(part.headers, 'content-id') ?? '';
        const cid = contentIdHeader ? contentIdHeader.replace(/[<>]/g, '') : null;
        // A part with a content id and no disposition is one that the body can show. Whether the body
        // does show it is decided when the message is stored.
        const isInline = contentDisposition ? contentDisposition.toLowerCase().includes('inline') : cid !== null;

        attachments.push({
          filename: filename || nameFromType(mimeType),
          mimeType: part.mimeType || 'application/octet-stream',
          attachmentId: body.attachmentId,
          size: body.size ?? 0,
          cid,
          isInline,
        });
      } else if ((mimeType === 'text/html' || mimeType === 'text/plain') && body?.data) {
        const contentType = gmailHeader(part.headers, 'content-type') ?? '';
        const decoded = decodeText(this.decodeBase64UrlToBuffer(body.data), charsetOf(contentType));
        if (mimeType === 'text/html') html += decoded;
        else text += decoded;
      }

      if (part.parts) {
        for (const p of part.parts) {
          traverse(p);
        }
      }
    };

    for (const part of parts) {
      traverse(part);
    }

    return { html, text, attachments };
  }

  private decodeBase64UrlToBuffer(str: string): Buffer {
    let base64 = str.replace(/-/g, '+').replace(/_/g, '/');
    while (base64.length % 4) {
      base64 += '=';
    }
    return Buffer.from(base64, 'base64');
  }
}
