import crypto from 'crypto';
import type { FastifyBaseLogger } from 'fastify';
import type { Kysely } from 'kysely';

import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import type { EmailAnswerLink } from '../../../../../../../libs/common/src/lib/schemas/emails.schema';
import { purgeUnreferencedFiles } from '../../../lib/file-references';
import type { StorageService } from '../../../lib/storage.service';
import { sanitizeFilename } from '../../../lib/storage-key';
import { EmailDraftsRepo } from '../repositories/email-drafts.repo';

/**
 * Storage bookkeeping for the compose-and-send route.
 *
 * Every blob this request uploads must end in one of two places: recorded by a `files` row (and
 * so reachable by the email delete sweep), or deleted again before the request ends. Uploading
 * first and asking questions later used to leave orphaned blobs whenever no mailbox was
 * connected, the bytes were already stored, the database write failed, or the send failed and
 * the local copy was thrown away.
 */

type StorageHandle = Pick<StorageService, 'upload' | 'delete'>;

/** One attachment as the client sent it. */
export interface IncomingAttachment {
  filename: string;
  mimetype: string;
  buffer: Buffer;
}

/** An attachment ready to be persisted as an email attachment by `saveLocalEmail`. */
export interface UploadedEmailFile {
  filename: string;
  content_type: string;
  size_bytes: number;
  /**
   * Blob this request uploaded. `null` when an email-attachment `files` row with the same bytes
   * already existed, so nothing was uploaded and `saveLocalEmail` reuses that row.
   */
  storage_key: string | null;
  sha256_hex: string;
  cid: string | null;
  is_inline: boolean;
}

/**
 * The `files` row an attachment with these bytes can share. Restricted to rows that are
 * themselves email attachments, for the reason given in `saveLocalEmail`.
 */
export async function findEmailAttachmentFile(
  db: Kysely<Models>,
  tenantId: string,
  sha256Hex: string,
): Promise<string | null> {
  const row = await db
    .selectFrom('files')
    .innerJoin('email_attachments', 'email_attachments.file_id', 'files.id')
    .select('files.id as id')
    .where('files.tenant_id', '=', tenantId)
    .where('email_attachments.tenant_id', '=', tenantId)
    .where('files.sha256_hex', '=', sha256Hex)
    .limit(1)
    .executeTakeFirst();
  return row ? String(row.id) : null;
}

/**
 * Hash each attachment and upload only the ones whose bytes are not stored yet. Returns the
 * prepared rows and the keys of every blob uploaded. If an upload fails, the blobs already
 * uploaded by this call are deleted before the error is rethrown.
 */
export async function prepareOutboundAttachments(
  db: Kysely<Models>,
  storage: StorageHandle,
  log: FastifyBaseLogger,
  tenantId: string,
  files: readonly IncomingAttachment[],
): Promise<{ prepared: UploadedEmailFile[]; uploadedKeys: string[] }> {
  const prepared: UploadedEmailFile[] = [];
  const uploadedKeys: string[] = [];
  try {
    for (const file of files) {
      const sha256_hex = crypto.createHash('sha256').update(file.buffer).digest('hex');
      let storage_key: string | null = null;
      if ((await findEmailAttachmentFile(db, tenantId, sha256_hex)) == null) {
        // Only the sanitized name goes into the key; the name as typed stays the display name.
        storage_key = `emails/attachments/${crypto.randomUUID()}_${sanitizeFilename(file.filename)}`;
        await storage.upload(storage_key, file.buffer, file.mimetype);
        uploadedKeys.push(storage_key);
      }
      prepared.push({
        filename: file.filename,
        content_type: file.mimetype,
        size_bytes: file.buffer.length,
        storage_key,
        sha256_hex,
        cid: null,
        is_inline: false,
      });
    }
  } catch (err) {
    await deleteBlobs(storage, log, uploadedKeys);
    throw err;
  }
  return { prepared, uploadedKeys };
}

/**
 * Delete the blobs from `keys` that no `files` row records. Call it once the save transaction has
 * committed or rolled back: a rolled-back save records none of them, and a committed save can
 * still skip one when another request stored the same bytes first.
 */
export async function discardUnrecordedBlobs(
  db: Kysely<Models>,
  storage: StorageHandle,
  log: FastifyBaseLogger,
  tenantId: string,
  keys: readonly string[],
): Promise<void> {
  if (keys.length === 0) return;
  let recorded: Set<string>;
  try {
    const rows = await db
      .selectFrom('files')
      .select('storage_key')
      .where('tenant_id', '=', tenantId)
      .where('storage_key', 'in', [...keys])
      .execute();
    recorded = new Set(rows.map((r) => String(r.storage_key)));
  } catch (err) {
    // Without the answer, deleting could remove a recorded blob. Leaking is the safer mistake.
    log.error(err, 'Could not check which uploaded attachment blobs were recorded');
    return;
  }
  await deleteBlobs(
    storage,
    log,
    keys.filter((k) => !recorded.has(k)),
  );
}

async function deleteBlobs(storage: StorageHandle, log: FastifyBaseLogger, keys: readonly string[]): Promise<void> {
  for (const key of keys) {
    try {
      await storage.delete(key);
    } catch (err) {
      log.error(err, `Could not delete uploaded attachment blob ${key}`);
    }
  }
}

/**
 * Remove our local copy of an email that was not sent, with its storage. The FK cascade removes
 * the body, headers, recipients and attachment rows but not the `files` rows or their blobs, so
 * those go through `purgeUnreferencedFiles`, which deletes a `files` row (committed) before its
 * blob and leaves alone any file another record still uses. Never throws.
 */
export async function discardLocalEmail(
  db: Kysely<Models>,
  storage: Pick<StorageService, 'delete'>,
  log: FastifyBaseLogger,
  tenantId: string,
  emailId: string,
): Promise<void> {
  try {
    const fileIds = (
      await db
        .selectFrom('email_attachments')
        .select('file_id')
        .where('tenant_id', '=', tenantId)
        .where('email_id', '=', emailId)
        .execute()
    )
      .map((r) => r.file_id)
      .filter((id) => id != null)
      .map(String);
    await db.deleteFrom('emails').where('tenant_id', '=', tenantId).where('id', '=', emailId).execute();
    await purgeUnreferencedFiles(db, storage, tenantId, [...new Set(fileIds)]);
  } catch (err) {
    log.error(err, `Could not remove the local copy of unsent email ${emailId}`);
  }
}

/**
 * Save the text of an email that was not sent (or not confirmed sent) to the sender's Drafts,
 * which lists the `email_drafts` table. When the composer already had a draft open (`draftId`),
 * that draft is updated rather than a second one created. Returns the draft id, or null when the
 * draft could not be written — a failure here must not replace the answer about the send.
 */
export async function saveUnsentAsDraft(
  log: FastifyBaseLogger,
  input: {
    tenantId: string;
    campaignId: string;
    userId: string;
    draftId: string | undefined;
    to: string[];
    cc: string[];
    bcc: string[];
    subject: string;
    html: string;
    /** The email the unsent message answers, kept so the draft still threads and marks it. */
    answering?: EmailAnswerLink | null;
  },
): Promise<string | null> {
  const repo = new EmailDraftsRepo();
  const content = {
    to_list: input.to,
    cc_list: input.cc,
    bcc_list: input.bcc,
    subject: input.subject,
    body_html: input.html,
    answering: input.answering ?? null,
  };
  try {
    if (input.draftId) {
      const updated = await repo.saveDraft(input.tenantId, input.campaignId, input.userId, {
        ...content,
        id: input.draftId,
      });
      if (updated) return String(updated.id);
    }
    const created = await repo.saveDraft(input.tenantId, input.campaignId, input.userId, content);
    return created ? String(created.id) : null;
  } catch (err) {
    log.error(err, 'Could not save an unsent email to Drafts');
    return null;
  }
}
