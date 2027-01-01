import type { Kysely, Updateable } from 'kysely';
import { sql } from 'kysely';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { LONG_STATEMENT_TIMEOUT_MS, withStatementTimeout } from '../../../lib/statement-timeout';
import { StorageService } from '../../../lib/storage.service';
import { sanitizeFilename } from '../../../lib/storage-key';
import {
  ALL_FOLDERS,
  EAGER_ATTACHMENT_MAX_BYTES,
  allowsEagerAttachmentFetch,
  allowsInlineImages,
} from '../../../../../../../libs/common/src/lib/emails';
import { env } from '../../../../env';
import crypto from 'crypto';
import { sanitizeHtml } from '../../../lib/mail/sanitize-util';
import { extractBodyText, previewTextFrom, INLINE_BODY_MAX_BYTES } from '../../../lib/mail/email-body-text';
import { purgeUnreferencedFiles } from '../../../lib/file-references';
import { linkInlineImages, shownContentIds } from './inline-image-urls';
import { cleanMessageId } from '../routes/reply-threading';
import type { MailboxSyncRun } from './sync-retry-list';
import { logger } from '../../../logger';
import { storedSenderName } from '../../../lib/mail/address-list';
import { getFreshInboxPurgeStatus, inboxPurgeStillDue } from '../../billing/inbox-purge';

export interface IngestableEmail {
  id: string; // Remote provider's unique message ID
  internetMessageId?: string | null;
  /** The Reply-To header, one or more addresses in one string. A reply in the CRM goes there. */
  replyTo?: string | null;
  fromEmail: string | null;
  /** The sender's name from the From header. */
  fromName?: string | null;
  toEmail: string | null;
  subject: string | null;
  dateSent: Date;
  bodyHtml: string;
  recipients: Array<{
    kind: 'to' | 'cc' | 'bcc';
    name: string | null;
    email: string;
  }>;
  attachments: Array<{
    name: string;
    contentType: string;
    size: number;
    contentId: string | null;
    isInline: boolean;
    /** Provider identifier for this attachment, stored so the payload can be fetched on demand. */
    remoteRef: string | null;
    fetchContent: () => Promise<Buffer>;
  }>;
  /**
   * Whether the provider still lists the message with this (unprefixed) provider id in the folder
   * being synced. Asked only when a stored message of the same provider, in the same folder, has
   * this message's Message-ID under a different provider id — see the Message-ID branch of
   * `ingestEmail`. Left out, such a stored message counts as still listed, and nothing is re-pointed.
   */
  isStillInFolder?: (providerId: string) => Promise<boolean>;
  /**
   * The message's `In-Reply-To` Message-ID, or null when it has none. Asked only for a message
   * newly stored in Sent, to mark the email it answers as replied (a reply written in Gmail or
   * Outlook directly). A function so an adapter whose listing does not carry the header (Graph)
   * fetches it only for those messages.
   */
  inReplyTo?: () => Promise<string | null>;
}

const RECIPIENTS_PER_INSERT = 1_000;

/** An attachment whose payload we downloaded and stored during ingestion. */
interface MaterializedAttachment {
  filename: string;
  content_type: string;
  /** As the provider lists it. It may include the mail encoding, or be 0 when the provider gives none. */
  size_bytes: number;
  /** The number of bytes stored, which counts towards the workspace's storage. */
  stored_bytes: number;
  storage_key: string;
  sha256_hex: string;
  cid: string | null;
  is_inline: boolean;
  remote_ref: string | null;
  /** Set when an identical blob already existed, so we link instead of inserting a new file row. */
  existing_file_id: string | null;
}

/** An attachment we recorded but deliberately did not download. */
interface DeferredAttachment {
  filename: string;
  content_type: string;
  size_bytes: number;
  cid: string | null;
  is_inline: boolean;
  remote_ref: string | null;
}

/**
 * Whether an attachment is part of the body rather than a file of its own. The inbox leaves inline
 * attachments out of the attachment list, and some mail programs (Apple Mail) mark ordinary files
 * "inline", so the provider's flag alone would leave those files with no place where they are shown.
 */
function isShownInBody(
  att: { isInline: boolean; contentId: string | null },
  isShown: (cid: string) => boolean,
): boolean {
  return att.isInline && !!att.contentId && isShown(att.contentId);
}

export class EmailIngesterService {
  private readonly storageService = new StorageService();

  constructor(
    private readonly db: Kysely<Models>,
    private readonly prefix: string, // 'ms' or 'google'
  ) {}

  /**
   * The user id to record as the creator of synced rows. Scheduled syncs are requested by the
   * literal `system`, which the bigint `createdby_id` columns reject, so those rows are recorded
   * under the campaign's admin.
   */
  public async resolveActorId(tenantId: string, campaignId: string, requestedBy: string): Promise<string> {
    if (/^\d+$/.test(requestedBy)) return requestedBy;
    const campaign = await this.db
      .selectFrom('campaigns')
      .select('admin_id')
      .where('tenant_id', '=', tenantId)
      .where('id', '=', campaignId)
      .executeTakeFirstOrThrow();
    return String(campaign.admin_id);
  }

  public async removeAllLocalEmails(tenantId: string, campaignId: string): Promise<void> {
    // Chunked like purgeAllTenantEmails below: one id array of the whole mailbox both held every
    // id in memory at once and put them all into a single `in (...)` list, which Postgres rejects
    // past 65,535 bind parameters. Each chunk deletes what it selected, so loop until none remain.
    const CHUNK_SIZE = 2_000;

    for (;;) {
      const matchedEmails = await this.db
        .selectFrom('emails')
        .select('id')
        .where('tenant_id', '=', tenantId)
        .where('campaign_id', '=', campaignId)
        .where((eb) =>
          eb.or([
            eb('provider_message_id', 'like', `${this.prefix}:%`),
            // Saved by the previous release while this one rolled out (2026-12-19-c migration).
            eb('preview', 'like', `${this.prefix}:%`),
          ]),
        )
        .limit(CHUNK_SIZE)
        .execute();

      if (matchedEmails.length === 0) break;
      const emailIds = matchedEmails.map((e) => String(e.id));

      // Capture attachment file and body blob references before the rows are deleted.
      const fileIds = await this.getAttachmentFileIds(tenantId, emailIds);
      const bodyKeys = await this.getBodyStorageKeys(tenantId, emailIds);

      await withStatementTimeout(this.db, LONG_STATEMENT_TIMEOUT_MS, async (trx) => {
        // Delete from dependent tables sequentially to prevent foreign key constraint issues
        for (const table of [
          'email_comments',
          'email_bodies',
          'email_headers',
          'email_recipients',
          'email_attachments',
          'email_trash',
        ] as const) {
          await trx.deleteFrom(table).where('tenant_id', '=', tenantId).where('email_id', 'in', emailIds).execute();
        }

        // Delete from emails table
        await trx.deleteFrom('emails').where('tenant_id', '=', tenantId).where('id', 'in', emailIds).execute();
      });

      await this.purgeOrphanedFiles(tenantId, fileIds);
      await this.purgeBodyBlobs(bodyKeys);
    }

    // The mail of this mailbox is gone, so what staff had deleted from it no longer matters. Kept, it
    // would keep those messages out when the mailbox is connected again.
    await this.db
      .deleteFrom('deleted_provider_messages')
      .where('tenant_id', '=', tenantId)
      .where('campaign_id', '=', campaignId)
      .where('provider_message_id', 'like', `${this.prefix}:%`)
      .execute();
  }

  /**
   * Permanently delete the tenant's ENTIRE shared inbox — every campaign, every provider,
   * including locally saved outbound copies — plus drafts, read states, and the attachment files
   * and body blobs behind it all. This is the 30-day post-downgrade purge (the shared inbox is
   * Movement+; scheduling lives in modules/billing/inbox-purge.ts): access was already cut off
   * at downgrade time, and this destruction runs only once the grace window has passed.
   *
   * Deliberately NOT prefix-scoped like `removeAllLocalEmails` — the emails module is the inbox,
   * so a purged workspace keeps no partial mailbox. Files go through the same shared
   * reference check (`purgeUnreferencedFiles`), so bytes shared with avatars or newsletter images
   * survive. Chunked, with one transaction per chunk: a crash mid-purge resumes on the next cron
   * tick because the schedule column is only cleared after the whole purge succeeds.
   *
   * The only caller today is the `purge_downgraded_inboxes` cron
   * (jobs/handlers/inbox-purge.handlers.ts), which already re-checks the tenant's status
   * fresh before making this call. This method re-checks it again on every chunk: a single
   * tenant's purge can take minutes, and an upgrade landing in the middle of it must stop
   * further deletion, not just be caught by the check that ran before the call started.
   *
   * Returns `stoppedEarly: true` when a chunk's due-check found the tenant no longer eligible —
   * the caller must treat that the same as a skip (do not delete OAuth tokens, do not assume the
   * mailbox is now empty), not as a completed purge.
   */
  public async purgeAllTenantEmails(tenantId: string): Promise<{ deletedEmails: number; stoppedEarly: boolean }> {
    const CHUNK_SIZE = 2_000;
    let deletedEmails = 0;
    let stoppedEarly = false;

    // Loop until no rows remain rather than paginating: each chunk deletes what it selected.
    for (;;) {
      // Re-read fresh on every chunk, not just once before the loop starts: this purge can run
      // for minutes, and an upgrade that lands mid-purge must stop it, not merely have been
      // caught by the check the caller already made before this method was invoked. Treat a
      // missing tenant row the same as "no longer due" — there is nothing left to protect, but
      // also nothing safe left to assert about, so stop rather than keep deleting.
      const status = await getFreshInboxPurgeStatus(this.db, tenantId);
      if (!status || !inboxPurgeStillDue(status)) {
        logger.info(
          `[inbox-purge] stopped mid-purge for tenant ${tenantId}: no longer due (plan/schedule changed since the purge started)`,
        );
        stoppedEarly = true;
        break;
      }

      const rows = await this.db
        .selectFrom('emails')
        .select('id')
        .where('tenant_id', '=', tenantId)
        .limit(CHUNK_SIZE)
        .execute();
      if (rows.length === 0) break;
      const emailIds = rows.map((r) => String(r.id));

      const fileIds = await this.getAttachmentFileIds(tenantId, emailIds);
      const bodyKeys = await this.getBodyStorageKeys(tenantId, emailIds);

      await withStatementTimeout(this.db, LONG_STATEMENT_TIMEOUT_MS, async (trx) => {
        for (const table of [
          'email_comments',
          'email_bodies',
          'email_headers',
          'email_recipients',
          'email_attachments',
          'email_trash',
          'email_read_states',
        ] as const) {
          await trx.deleteFrom(table).where('tenant_id', '=', tenantId).where('email_id', 'in', emailIds).execute();
        }
        await trx.deleteFrom('emails').where('tenant_id', '=', tenantId).where('id', 'in', emailIds).execute();
      });

      await this.purgeOrphanedFiles(tenantId, fileIds);
      await this.purgeBodyBlobs(bodyKeys);
      deletedEmails += emailIds.length;
    }

    // Inbox drafts are campaign-scoped rather than email-scoped, so they are swept separately —
    // but only once the emails themselves finished purging. If the loop above stopped early
    // because the tenant is no longer due, leave the drafts alone too: a partial purge should
    // leave the rest of the mailbox intact, not finish off the one part that has no due-check.
    if (!stoppedEarly) {
      await withStatementTimeout(this.db, LONG_STATEMENT_TIMEOUT_MS, async (trx) => {
        await trx.deleteFrom('email_drafts').where('tenant_id', '=', tenantId).execute();
        // Sender addresses taken from the mail that was just purged.
        await trx.deleteFrom('email_image_senders').where('tenant_id', '=', tenantId).execute();
        // As in removeAllLocalEmails: a mailbox connected later starts without these exceptions.
        await trx.deleteFrom('deleted_provider_messages').where('tenant_id', '=', tenantId).execute();
      });
    }

    return { deletedEmails, stoppedEarly };
  }

  /**
   * Record that a message is no longer in the folder we sync from — WITHOUT destroying it.
   *
   * This used to hard-delete the `emails` row and every child table. That was wrong, because a
   * folder-scoped provider view reports a message as gone when it merely LEAVES the folder:
   * archived in Outlook, dragged to another folder, or filed by a rule. So ordinary mailbox
   * housekeeping destroyed the CRM's copy along with everything the team had added to it — the
   * internal comments, the staff member it was assigned to, the open/closed triage status and the
   * favourite flag — with no activity-log entry and no way to get any of it back.
   *
   * Detaching keeps all of that. `EmailRepo.buildFolderPredicate` hides detached rows from the
   * mailbox folder listings, so a message archived upstream stops sitting in the CRM inbox, while
   * a direct link (an assignment notification, a mention, an activity entry) still opens it, and
   * it stays on the "Assigned to me" and "Favourites" worklists if someone put it there.
   *
   * `deleted_at` is deliberately NOT reused: that column means "the user put this in the CRM's own
   * trash", so setting it here would file an archived message into the user's trash — a different
   * and wrong claim.
   *
   * Idempotent, and deliberately so: `where detached_at is null` means an already-detached row
   * keeps its original detach time, rather than having the retention sweep's age clock reset by
   * every subsequent sync.
   *
   * Genuine destruction still exists and is unchanged — see `removeAllLocalEmails` (mailbox
   * disconnect), the Trash hard-delete in `EmailsController.deleteMany`, and the tenant wipe in
   * `jobs/handlers/deletions.handlers.ts`.
   */
  public async detachMessage(tenantId: string, campaignId: string, remoteId: string): Promise<void> {
    const dedupeKey = `${this.prefix}:${remoteId}`;

    await this.db
      .updateTable('emails')
      .set({ detached_at: new Date() })
      .where('tenant_id', '=', tenantId)
      .where('campaign_id', '=', campaignId)
      .where('provider_message_id', '=', dedupeKey)
      .where('detached_at', 'is', null)
      .execute();
  }

  /**
   * Apply a reconciliation patch to one email row, or do nothing when the patch is empty.
   *
   * Used by the three "this message is the one we already have" branches, which each need a
   * different subset of columns (dedupe key, folder, detachment). An empty patch is a normal
   * outcome — an unchanged message re-synced — and must not issue a pointless UPDATE that bumps
   * `updated_at` via the row trigger.
   */
  private async applyEmailPatch(tenantId: string, emailId: string, patch: Updateable<Models['emails']>): Promise<void> {
    if (Object.keys(patch).length === 0) return;

    await this.db
      .updateTable('emails')
      .set({ ...patch, updated_at: new Date() })
      .where('tenant_id', '=', tenantId)
      .where('id', '=', emailId)
      .execute();
  }

  /** Blob keys for the given emails' bodies, for cleanup after the rows are deleted. */
  private async getBodyStorageKeys(tenantId: string, emailIds: string[]): Promise<string[]> {
    if (emailIds.length === 0) return [];
    const rows = await this.db
      .selectFrom('email_bodies')
      .select('storage_key')
      .where('tenant_id', '=', tenantId)
      .where('email_id', 'in', emailIds)
      .where('storage_key', 'is not', null)
      .execute();
    return rows.map((r) => String(r.storage_key)).filter((k) => k !== 'null');
  }

  /**
   * Delete body blobs. Unlike attachment files these are not deduped — one blob belongs to exactly
   * one email — so deletion is unconditional. Best-effort: a failure here must not fail the delete.
   */
  private async purgeBodyBlobs(storageKeys: string[]): Promise<void> {
    for (const key of storageKeys) {
      try {
        await this.storageService.delete(key);
      } catch (err) {
        logger.error({ err }, `Failed to delete email body blob ${key}`);
      }
    }
  }

  /** Best-effort delete of blobs uploaded for a message that was not inserted. */
  private discardBlobs(storageKeys: string[]): void {
    for (const key of storageKeys) {
      this.storageService.delete(key).catch(() => undefined);
    }
  }

  /** Distinct, non-null file_ids referenced by the given emails' attachments. */
  private async getAttachmentFileIds(tenantId: string, emailIds: string[]): Promise<string[]> {
    if (emailIds.length === 0) return [];
    const rows = await this.db
      .selectFrom('email_attachments')
      .select('file_id')
      .distinct()
      .where('tenant_id', '=', tenantId)
      .where('email_id', 'in', emailIds)
      .where('file_id', 'is not', null)
      .execute();
    return rows.map((r) => String(r.file_id)).filter((id) => id !== 'null');
  }

  /**
   * Delete file rows + storage blobs for files nothing points at any more.
   *
   * Same rule as EmailsController.purgeOrphanedFiles, and the same shared check: every column
   * in the schema that holds a files.id, plus the entity-ownership tag. Checking only
   * email_attachments here destroyed avatars and newsletter images that shared the row.
   */
  private async purgeOrphanedFiles(tenantId: string, fileIds: string[]): Promise<void> {
    await purgeUnreferencedFiles(this.db, this.storageService, tenantId, fileIds);
  }

  /**
   * Hash a payload, reuse an identical stored blob if one exists, otherwise upload it.
   *
   * The order matters. Uploading before checking for a duplicate strands the freshly-written blob:
   * the dedupe would link the pre-existing `files` row and the new `storage_key` would be recorded
   * nowhere, so nothing could ever find it to delete. Hash first, look up, upload only on a miss.
   *
   * The lookup only reuses a `files` row that is ITSELF an email attachment. It used to match any
   * row in the tenant with the same hash, which quietly gave an incoming attachment part-ownership
   * of somebody's avatar, a person photo or a newsletter image whenever the bytes happened to be
   * identical — and the email delete sweep then deleted it. Storing those bytes twice costs one
   * duplicate blob in a rare case; sharing them cost a permanently destroyed file.
   *
   * Shared with the on-demand materialization path, so both routes store attachments identically.
   */
  public async storeAttachmentPayload(
    tenantId: string,
    filename: string,
    contentType: string,
    buffer: Buffer,
  ): Promise<{
    filename: string;
    content_type: string;
    storage_key: string;
    sha256_hex: string;
    existing_file_id: string | null;
  }> {
    const sha256_hex = crypto.createHash('sha256').update(buffer).digest('hex');

    const existingFile = await this.db
      .selectFrom('files')
      .innerJoin('email_attachments', 'email_attachments.file_id', 'files.id')
      .select(['files.id as id', 'files.storage_key as storage_key'])
      .where('files.tenant_id', '=', tenantId)
      .where('email_attachments.tenant_id', '=', tenantId)
      .where('files.sha256_hex', '=', sha256_hex)
      .limit(1)
      .executeTakeFirst();

    if (existingFile) {
      return {
        filename,
        content_type: contentType,
        storage_key: String(existingFile.storage_key),
        sha256_hex,
        existing_file_id: String(existingFile.id),
      };
    }

    // The name is the sender's. Only its sanitized form goes into the key, so it cannot add path
    // segments (`../`) of its own; the name as received is kept as the display name.
    const storage_key = `emails/attachments/${crypto.randomUUID()}_${sanitizeFilename(filename)}`;
    await this.storageService.upload(storage_key, buffer, contentType);

    return { filename, content_type: contentType, storage_key, sha256_hex, existing_file_id: null };
  }

  /** Whether a message with this provider id is already stored for the campaign. */
  public async hasMessage(tenantId: string, campaignId: string, remoteId: string): Promise<boolean> {
    const row = await this.db
      .selectFrom('emails')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .where('campaign_id', '=', campaignId)
      .where('provider_message_id', '=', `${this.prefix}:${remoteId}`)
      .executeTakeFirst();
    return !!row;
  }

  /**
   * Gmail keeps one message id whichever label the message carries, so a stored row and the
   * provider listing can disagree about the folder while the id still matches. Graph issues a new
   * id when a message moves, so for it an id match in another folder means the CRM user moved the
   * row locally, which a sync must not undo.
   */
  private get providerIdSurvivesMoves(): boolean {
    return this.prefix === 'google';
  }

  /**
   * Whether staff deleted this message for good in pplCRM (`EmailRepo.rememberDeletedMessages`):
   *
   * - 'id': it is listed under the id it had then.
   * - 'moved': Graph gives a message a new id when it moves to another folder, so the Message-ID
   *   together with the time it was received finds it again. Never the Message-ID alone: the sender
   *   chooses it, and a second message that reuses it must still arrive. Not asked for Gmail, where the
   *   id stays the same and the time is the sender's too.
   */
  private async deletedForGood(
    email: IngestableEmail,
    tenantId: string,
    campaignId: string,
  ): Promise<'id' | 'moved' | null> {
    const dedupeKey = `${this.prefix}:${email.id}`;
    const internetMessageId = this.providerIdSurvivesMoves ? null : email.internetMessageId;
    const rows = await this.db
      .selectFrom('deleted_provider_messages')
      .select('provider_message_id')
      .where('tenant_id', '=', tenantId)
      .where('campaign_id', '=', campaignId)
      .where((eb) => {
        const sameId = eb('provider_message_id', '=', dedupeKey);
        if (!internetMessageId) return sameId;
        const sameMessage = eb.and([
          eb('internet_message_id', '=', internetMessageId),
          eb('date_sent', '=', email.dateSent),
          eb('provider_message_id', 'like', `${this.prefix}:%`),
        ]);
        return eb.or([sameId, sameMessage]);
      })
      .execute();
    if (rows.length === 0) return null;
    return rows.some((row) => row.provider_message_id === dedupeKey) ? 'id' : 'moved';
  }

  /**
   * A reply written in the mailbox itself (not through the CRM) has just been stored in Sent: mark
   * the email it answers — the stored message, in this tenant and campaign, whose Message-ID is the
   * reply's In-Reply-To — as replied at the reply's date, by nobody the CRM knows
   * (`replied_by_id` NULL; the inbox says "Replied from the mailbox").
   *
   * Only a newly stored Sent message gets here. The CRM's own sent copy is matched to its stored
   * row by provider id or Message-ID before this point and never inserted, so a CRM reply (already
   * marked with its sender by the send route) is not marked a second time. An existing marker is
   * replaced only by a LATER reply, so a re-sync of an older reply never rolls the marker back.
   * Best effort: a failure is logged and never fails the sync of the message.
   */
  private async markRepliedFromMailbox(
    email: IngestableEmail,
    tenantId: string,
    campaignId: string,
    newEmailId: string,
  ): Promise<void> {
    if (!email.inReplyTo) return;
    try {
      const inReplyTo = cleanMessageId(await email.inReplyTo());
      if (!inReplyTo) return;
      const repliedAt = email.dateSent;
      await this.db
        .updateTable('emails')
        .set({ replied_at: repliedAt, replied_by_id: null })
        .where('tenant_id', '=', tenantId)
        .where('campaign_id', '=', campaignId)
        .where('id', '!=', newEmailId)
        .where('id', 'in', (eb) =>
          eb
            .selectFrom('email_headers')
            .select('email_headers.email_id')
            .where('email_headers.tenant_id', '=', tenantId)
            .where('email_headers.internet_message_id', '=', inReplyTo),
        )
        .where((eb) => eb.or([eb('replied_at', 'is', null), eb('replied_at', '<', repliedAt)]))
        .execute();
    } catch (err) {
      logger.warn({ err, tenantId, campaignId }, 'Could not mark the email a mailbox reply answers');
    }
  }

  /**
   * Store one message of a mailbox, or bring the stored copy up to date. Returns whether a new email
   * was stored.
   *
   * `run` is the sync run the message comes from. With it, a new email is stored only while the
   * mailbox connection of that run still exists, which `MailboxSyncRun.holdConnection` checks inside
   * the transaction that stores the email.
   */
  public async ingestEmail(
    email: IngestableEmail,
    tenantId: string,
    campaignId: string,
    requestedBy: string,
    folderId: string,
    run?: Pick<MailboxSyncRun, 'holdConnection'>,
  ): Promise<boolean> {
    const dedupeKey = `${this.prefix}:${email.id}`;

    // Dedup: use remote message ID stored in provider_message_id (prefixed).
    // Scoped to the campaign so the same mailbox connected under two contexts
    // ingests into each context's Inbox independently (§15).
    const existing = await this.db
      .selectFrom('emails')
      .select(['id', 'detached_at', 'folder_id', 'deleted_at'])
      .where('tenant_id', '=', tenantId)
      .where('campaign_id', '=', campaignId)
      .where('provider_message_id', '=', dedupeKey)
      .executeTakeFirst();

    if (existing) {
      // The message is present upstream again. A user can move a message out of the inbox and
      // straight back in, so re-attach the existing row — with its comments, assignee, status and
      // favourite flag — instead of leaving a hidden row behind and inserting a second copy.
      const patch: Updateable<Models['emails']> = {};
      if (existing.detached_at != null) patch.detached_at = null;

      // Listed in another folder than the row is filed under: the message moved upstream (Gmail
      // keeps its id across labels — moved to Trash, or marked "not spam"). Follow it, or the row
      // stays filed where the message no longer is: a trashed message back in the Inbox after a
      // re-sync, a rescued one in Spam for good. The rule:
      //
      // - A row the user put in the CRM's own Trash (`deleted_at`) stays there. That is the user's
      //   decision inside the CRM and the mailbox does not overrule it; restoring it later uses its
      //   trash provenance as usual.
      // - Otherwise the row follows the mailbox when it was detached (the provider already told us
      //   it left its old folder) or when the provider keeps ids across folders (Gmail), so an id
      //   match in another folder can only mean the message moved.
      if (
        String(existing.folder_id) !== String(folderId) &&
        existing.deleted_at == null &&
        (existing.detached_at != null || this.providerIdSurvivesMoves)
      ) {
        patch.folder_id = folderId;
      }
      await this.applyEmailPatch(tenantId, String(existing.id), patch);
      return false;
    }

    const deletedBefore = await this.deletedForGood(email, tenantId, campaignId);
    if (deletedBefore === 'id') return false;

    // Try finding by internetMessageId in email_headers to match locally composed
    // & sent emails. The provider may reassign a message's ID when it moves
    // between folders (e.g. MS Graph changes the ID on Drafts -> Sent), so the
    // provider-id dedup above can miss the local copy. The Message-ID header is
    // stable across that move, so use it as a folder-aware fallback.
    if (email.internetMessageId) {
      const matches = await this.db
        .selectFrom('emails')
        .innerJoin('email_headers', 'email_headers.email_id', 'emails.id')
        .select([
          'emails.id as id',
          'emails.folder_id as folder_id',
          'emails.provider_message_id as provider_message_id',
          'emails.detached_at as detached_at',
        ])
        .where('emails.tenant_id', '=', tenantId)
        .where('emails.campaign_id', '=', campaignId)
        .where('email_headers.tenant_id', '=', tenantId)
        .where('email_headers.internet_message_id', '=', email.internetMessageId)
        .execute();

      // 1. A stored message of THIS provider in THIS folder carries the same Message-ID under
      //    another provider id. The Message-ID is chosen by the sender, so a match alone does not
      //    make it the same item: two messages may share one (a list delivering a copy twice, a
      //    sender reusing ids), and re-pointing the stored row would hide the newer one and make
      //    the row swap between the two ids on every later sync. It is the same item only when
      //    the stored id is no longer in this folder upstream:
      //
      //    - the row is detached: it left the folder, and Graph issues a NEW id when a message
      //      comes back (moved out and back in). Clearing `detached_at` here is what makes the
      //      round trip re-attach the original row — comments, assignee, status and all —
      //      instead of leaving a hidden row behind and inserting a duplicate beside it.
      //    - the provider no longer lists the stored id there (`isStillInFolder`): a local copy
      //      tagged with the draft's id, which Graph replaces with a new id once it is sent, or
      //      a move out and back that one delta reports in the opposite order.
      //
      //    Rows of the other provider are never re-pointed: with Gmail and Outlook both connected
      //    the row would flip between `google:` and `ms:` on every sync.
      const ownPrefix = `${this.prefix}:`;
      for (const m of matches) {
        const storedKey = m.provider_message_id;
        if (String(m.folder_id) !== String(folderId) || !storedKey?.startsWith(ownPrefix)) continue;
        const sameItem =
          m.detached_at != null ||
          (email.isStillInFolder !== undefined && !(await email.isStillInFolder(storedKey.slice(ownPrefix.length))));
        if (!sameItem) continue;
        await this.applyEmailPatch(tenantId, String(m.id), { provider_message_id: dedupeKey, detached_at: null });
        return false;
      }

      // 2. An untagged (locally composed, not yet provider-tagged) copy exists in
      //    another folder — claim it: tag with the provider ID and align its folder.
      const untagged = matches.find(
        (m) => !(m.provider_message_id?.startsWith('ms:') || m.provider_message_id?.startsWith('google:')),
      );
      if (untagged) {
        await this.applyEmailPatch(tenantId, String(untagged.id), {
          provider_message_id: dedupeKey,
          folder_id: folderId,
          detached_at: null,
        });

        return false; // prevent duplicate insertion
      }

      // 3. Otherwise every match is provider-tagged and still listed, or in another folder — a
      //    genuine separate copy (e.g. send-to-self in both Sent and Inbox, or a second message
      //    reusing the Message-ID). Fall through and insert fresh.
    }

    // Asked after the stored copies: one of those that returned to its folder was not deleted.
    if (deletedBefore === 'moved') return false;

    // Decide, per attachment, whether to pull the payload now or record it and wait.
    //
    // Only small attachments in folders people work out of are fetched during sync — enough that a
    // body renders complete on first open, without hoarding every deck and PDF that was ever mailed
    // to the account. Everything else is stored as metadata plus a provider reference, and
    // materialized the first time someone actually asks for it. Spam never materializes at all
    // (see allowsAttachmentDownload), so there is nothing to fetch eagerly there either.
    const eagerAllowed = allowsEagerAttachmentFetch(folderId);

    const materialized: MaterializedAttachment[] = [];
    const deferred: DeferredAttachment[] = [];

    // Sanitize up front: which attachments are inline depends on the body, and the email row
    // carries the display snippet, which must come from the same extract as
    // `email_bodies.body_text`. The cid rewrite below only edits `src` attributes,
    // and the extractor strips all tags — so extracting here and after the rewrite are
    // identical, and this avoids sanitizing twice.
    const sanitizedHtml = await sanitizeHtml(email.bodyHtml, { tenantId, from: 'job' });

    const isShown = shownContentIds(sanitizedHtml);
    for (const att of email.attachments) {
      const isInline = isShownInBody(att, isShown);
      const shouldFetchNow = eagerAllowed && att.size <= EAGER_ATTACHMENT_MAX_BYTES;

      if (!shouldFetchNow) {
        deferred.push({
          filename: att.name,
          content_type: att.contentType,
          size_bytes: att.size,
          cid: att.contentId,
          is_inline: isInline,
          remote_ref: att.remoteRef,
        });
        continue;
      }

      try {
        const content = await att.fetchContent();
        const stored = await this.storeAttachmentPayload(tenantId, att.name, att.contentType, content);
        materialized.push({
          ...stored,
          size_bytes: att.size,
          stored_bytes: content.length,
          cid: att.contentId,
          is_inline: isInline,
          remote_ref: att.remoteRef,
        });
      } catch (err) {
        // A failed eager fetch is not fatal: record it as deferred so the attachment is still
        // listed and can be materialized later on demand.
        logger.error({ err }, `Failed to store attachment ${att.name} for message ${email.id}; deferring`);
        deferred.push({
          filename: att.name,
          content_type: att.contentType,
          size_bytes: att.size,
          cid: att.contentId,
          is_inline: isInline,
          remote_ref: att.remoteRef,
        });
      }
    }

    // The row id is drawn from the emails sequence UP FRONT (the same sequence the insert default
    // uses) because the CID rewrite bakes it into attachment URLs and the body blob must be
    // uploaded BEFORE the transaction opens: an Azure Storage round-trip inside the transaction
    // held a pooled connection and pinned the vacuum horizon for its whole duration, so two
    // tenants syncing large mail at once could starve the API of connections. Attachments (above)
    // already upload pre-transaction for the same reason.
    const allocated = await sql<{ id: string }>`
      SELECT nextval(pg_get_serial_sequence('public.emails', 'id')) AS id
    `.execute(this.db);
    const allocatedRow = allocated.rows[0];
    if (!allocatedRow) throw new Error('Failed to allocate an emails id from the sequence');
    const emailId = String(allocatedRow.id);

    // Rewrite inline CID references in body content, then store the body.
    //
    // The rewrite points at our own endpoint rather than embedding the bytes, so it applies to
    // deferred inline images too — the endpoint materializes them on first view. In Spam it is
    // skipped entirely: loading an image in junk mail confirms the address is live, and those
    // payloads are never fetched anyway.
    // For a message that leaves Spam later, EmailsController.getEmailBody does it when it is opened.
    const shownCids = [...materialized, ...deferred].flatMap(({ cid, is_inline }) => (is_inline && cid ? [cid] : []));
    const bodyHtml = allowsInlineImages(folderId)
      ? linkInlineImages(sanitizedHtml, { apiUrl: env.apiUrl, emailId, cids: shownCids })
      : sanitizedHtml;

    // Keep a searchable text extract in Postgres; push the HTML itself to blob storage unless it
    // is small enough that a round-trip would cost more than it saves.
    const bodyText = extractBodyText(bodyHtml);
    const keepInline = Buffer.byteLength(bodyHtml, 'utf8') <= INLINE_BODY_MAX_BYTES;
    let bodyStorageKey: string | null = null;

    if (!keepInline) {
      const key = `emails/bodies/${crypto.randomUUID()}.html`;
      try {
        await this.storageService.upload(key, Buffer.from(bodyHtml, 'utf8'), 'text/html; charset=utf-8');
        bodyStorageKey = key;
      } catch (err) {
        // Storage is unavailable — fall back to inline rather than losing the body entirely.
        logger.error({ err }, `Failed to store body blob for message ${email.id}; keeping it inline`);
      }
    }

    // Blobs written above that no row refers to unless the transaction commits.
    const uploadedKeys = materialized.filter((a) => a.existing_file_id === null).map((a) => a.storage_key);
    if (bodyStorageKey) uploadedKeys.push(bodyStorageKey);

    try {
      const inserted = await this.db.transaction().execute(async (trx) => {
        if (run && !(await run.holdConnection(trx))) return false;

        // Two syncs of one mailbox can overlap and both have found the message missing above. Take
        // turns per message and look again, so the second one does not insert a copy.
        await sql`SELECT pg_advisory_xact_lock(hashtext(${`email-ingest:${tenantId}:${campaignId}:${dedupeKey}`}))`.execute(
          trx,
        );
        const savedMeanwhile = await trx
          .selectFrom('emails')
          .select('id')
          .where('tenant_id', '=', tenantId)
          .where('campaign_id', '=', campaignId)
          .where('provider_message_id', '=', dedupeKey)
          .executeTakeFirst();
        if (savedMeanwhile) return false;

        // 1. Insert into emails, under the pre-allocated id.
        const emailRow = await trx
          .insertInto('emails')
          .values({
            id: emailId,
            tenant_id: tenantId,
            campaign_id: campaignId,
            folder_id: folderId,
            from_email: email.fromEmail,
            from_name: storedSenderName(email.fromName, email.fromEmail),
            to_email: email.toEmail,
            subject: email.subject,
            provider_message_id: dedupeKey,
            preview_text: previewTextFrom(extractBodyText(sanitizedHtml)),
            assigned_to: null,
            is_favourite: false,
            deleted_at: null,
            status: 'open',
            // Denormalized sort key — mirrors the email_headers.date_sent written below so the
            // inbox can sort on one indexed column instead of a COALESCE across a join.
            date_sent: email.dateSent,
            createdby_id: requestedBy,
            updatedby_id: requestedBy,
          })
          .returningAll()
          .executeTakeFirst();

        if (!emailRow) return false;

        // 2. Store the body row (its blob, if any, was uploaded before the transaction).
        await trx
          .insertInto('email_bodies')
          .values({
            tenant_id: tenantId,
            email_id: emailId,
            body_html: bodyStorageKey ? null : bodyHtml,
            storage_key: bodyStorageKey,
            body_text: bodyText,
            createdby_id: requestedBy,
            updatedby_id: requestedBy,
          })
          .execute();

        // 3. Insert attachment rows. Materialized ones link a `files` row; deferred ones carry only
        //    the provider reference, and get their `file_id` on first download.
        let pos = 0;

        for (const att of materialized) {
          pos++;
          const fileId =
            att.existing_file_id ??
            String(
              (
                await trx
                  .insertInto('files')
                  .values({
                    tenant_id: tenantId,
                    filename: att.filename,
                    mime_type: att.content_type,
                    size_bytes: att.stored_bytes,
                    storage_key: att.storage_key,
                    sha256_hex: att.sha256_hex,
                    uploaded_by: requestedBy,
                  })
                  .returning('id')
                  .executeTakeFirstOrThrow()
              ).id,
            );

          await trx
            .insertInto('email_attachments')
            .values({
              tenant_id: tenantId,
              email_id: emailId,
              filename: att.filename,
              content_type: att.content_type,
              size_bytes: att.size_bytes,
              cid: att.cid,
              is_inline: att.is_inline,
              pos,
              file_id: fileId,
              remote_ref: att.remote_ref,
              createdby_id: requestedBy,
              updatedby_id: requestedBy,
            })
            .execute();
        }

        for (const att of deferred) {
          pos++;
          await trx
            .insertInto('email_attachments')
            .values({
              tenant_id: tenantId,
              email_id: emailId,
              filename: att.filename,
              content_type: att.content_type,
              size_bytes: att.size_bytes,
              cid: att.cid,
              is_inline: att.is_inline,
              pos,
              file_id: null,
              remote_ref: att.remote_ref,
              createdby_id: requestedBy,
              updatedby_id: requestedBy,
            })
            .execute();
        }

        // 4. Insert headers
        const internetMessageId = email.internetMessageId ?? '';
        const rawHeaders = `Message-ID: ${internetMessageId}\r\nSubject: ${email.subject ?? ''}\r\nFrom: ${email.fromEmail ?? ''}\r\nTo: ${email.toEmail ?? ''}\r\nDate: ${email.dateSent.toUTCString()}\r\n`;

        await trx
          .insertInto('email_headers')
          .values({
            tenant_id: tenantId,
            email_id: emailId,
            headers_json: JSON.stringify({
              internetMessageId,
              ...(email.replyTo ? { 'reply-to': email.replyTo } : {}),
            }),
            raw_headers: rawHeaders,
            date_sent: email.dateSent,
            createdby_id: requestedBy,
            updatedby_id: requestedBy,
          })
          .execute();

        // 5. Insert recipients
        if (email.recipients.length > 0) {
          const recipientRows = email.recipients.map((r, i) => ({
            tenant_id: tenantId,
            email_id: emailId,
            kind: r.kind,
            name: r.name,
            email: r.email,
            pos: i,
            createdby_id: requestedBy,
            updatedby_id: requestedBy,
          }));
          // In portions: Postgres takes at most 65,535 values in one statement.
          for (let i = 0; i < recipientRows.length; i += RECIPIENTS_PER_INSERT) {
            await trx
              .insertInto('email_recipients')
              .values(recipientRows.slice(i, i + RECIPIENTS_PER_INSERT))
              .execute();
          }
        }

        return true;
      });
      if (!inserted) this.discardBlobs(uploadedKeys);
      if (inserted && String(folderId) === String(ALL_FOLDERS.SENT)) {
        await this.markRepliedFromMailbox(email, tenantId, campaignId, emailId);
      }
      return inserted;
    } catch (err) {
      // The transaction rolled back, and a later sync may try this message again: without this,
      // every try would strand another copy of its blobs in storage.
      this.discardBlobs(uploadedKeys);
      throw err;
    }
  }
}
