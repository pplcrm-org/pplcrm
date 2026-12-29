import { Client } from '@microsoft/microsoft-graph-client';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { allowsAttachmentDownload } from '../../../../../../../libs/common/src/lib/emails';
import { env } from '../../../../env';
import { logger } from '../../../logger';
import { EmailIngesterService } from './email-ingester.service';
import { GoogleOAuthService } from '../../google-sync/google-oauth.service';
import { MsOAuthService } from '../../ms-sync/ms-oauth.service';

/**
 * On-demand attachment materialization.
 *
 * Syncing a mailbox records what attachments exist without downloading them — only small files in
 * the folders people work out of are fetched up front. Everything else arrives here, the first time
 * someone actually clicks it, and is then stored permanently so the second click is free and the
 * file survives the message being deleted upstream.
 *
 * Two things this deliberately does NOT do:
 *  - Materialize anything in Spam. Junk-folder payloads never enter our storage account, so they
 *    are refused here regardless of who asks. The row stays visible so a false positive is still
 *    recognisable; retrieving the file means moving the message out of Spam in the mail client.
 *  - Guess. If the provider no longer has the message, the attachment is simply gone; callers get
 *    null and say so, rather than reporting a generic failure.
 */

export type MaterializeResult =
  { status: 'ok'; fileId: string } | { status: 'forbidden' } | { status: 'unavailable' } | { status: 'too_large' };

const BYTES_PER_MB = 1024 * 1024;

/**
 * Largest attachment that is fetched from the mail provider on first open.
 *
 * Both providers return the file as base64 inside one JSON reply, so the fetch holds the whole
 * file in memory more than once. Gmail delivers at most 50 MB and Microsoft Graph at most 150 MB;
 * the limit is 100 MB (owner decision, 2026-12-29), and a row that records more than that is
 * refused before the provider is asked.
 */
export const MAX_MATERIALIZED_ATTACHMENT_BYTES = 100 * BYTES_PER_MB;

/** What the person is told when an attachment is above {@link MAX_MATERIALIZED_ATTACHMENT_BYTES}. */
export const ATTACHMENT_TOO_LARGE_MESSAGE = `This attachment is larger than ${
  MAX_MATERIALIZED_ATTACHMENT_BYTES / BYTES_PER_MB
} MB, which is too large to open here. Open the message in your mail program to get the file.`;

/** Deadline for provider attachment downloads — generous because payloads can be large,
 *  but a hung connection must not stall a worker slot indefinitely. */
const ATTACHMENT_FETCH_TIMEOUT_MS = 60_000;

/** Which provider a synced email came from, read from its dedupe key. */
function parseProviderKey(key: string | null): { provider: 'google' | 'ms'; messageId: string } | null {
  if (!key) return null;
  if (key.startsWith('google:')) return { provider: 'google', messageId: key.slice('google:'.length) };
  if (key.startsWith('ms:')) return { provider: 'ms', messageId: key.slice('ms:'.length) };
  return null;
}

interface GmailAttachmentPart {
  attachmentId: string;
  size: number;
}

/**
 * Which of the message's same-named parts is this attachment: the one with its size, or, among
 * parts of equal size, the one Gmail still lists under the stored id, else the one at the same
 * place in the order. Null when no part has its size: a file under the same name is not this one.
 */
async function pickGmailPart(
  parts: GmailAttachmentPart[],
  attachment: { size_bytes: string; remote_ref: string | null },
  orderAmongSameNameAndSize: () => Promise<number>,
): Promise<string | null> {
  if (parts.length === 1) return parts[0]?.attachmentId ?? null;
  const sameSize = parts.filter((p) => p.size === Number(attachment.size_bytes));
  if (sameSize.some((p) => p.attachmentId === attachment.remote_ref)) return attachment.remote_ref;
  if (sameSize.length <= 1) return sameSize[0]?.attachmentId ?? null;
  return sameSize[await orderAmongSameNameAndSize()]?.attachmentId ?? null;
}

/**
 * Gmail may reissue an attachmentId, so the stored `remote_ref` is only a hint. Re-read the message
 * and locate the part by filename and size (falling back to the stored id) before fetching.
 */
async function fetchGmailAttachmentContent(
  accessToken: string,
  messageId: string,
  attachment: { filename: string; size_bytes: string; remote_ref: string | null },
  orderAmongSameNameAndSize: () => Promise<number>,
): Promise<Buffer> {
  const { filename, remote_ref: remoteRef } = attachment;
  const msgRes = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${messageId}?format=full`, {
    signal: AbortSignal.timeout(ATTACHMENT_FETCH_TIMEOUT_MS),
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!msgRes.ok) {
    throw new Error(`Gmail message ${messageId} unavailable: ${msgRes.status}`);
  }

  const data = (await msgRes.json()) as { payload?: unknown };
  const sameName: GmailAttachmentPart[] = [];

  const visit = (part: unknown): void => {
    if (typeof part !== 'object' || part === null) return;
    const p = part as { filename?: string; body?: { attachmentId?: string; size?: number }; parts?: unknown[] };
    if (p.filename === filename && p.body?.attachmentId) {
      sameName.push({ attachmentId: p.body.attachmentId, size: Number(p.body.size ?? 0) });
    }
    for (const child of p.parts ?? []) visit(child);
  };
  visit(data.payload);

  const idToFetch = (await pickGmailPart(sameName, attachment, orderAmongSameNameAndSize)) ?? remoteRef;
  if (!idToFetch) {
    throw new Error(`Attachment ${filename} not found on Gmail message ${messageId}`);
  }

  const attRes = await fetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages/${messageId}/attachments/${idToFetch}`,
    { signal: AbortSignal.timeout(ATTACHMENT_FETCH_TIMEOUT_MS), headers: { Authorization: `Bearer ${accessToken}` } },
  );
  if (!attRes.ok) {
    throw new Error(`Gmail attachment ${idToFetch} unavailable: ${attRes.status}`);
  }

  const attData = (await attRes.json()) as { data?: string };
  if (!attData.data) {
    throw new Error(`Gmail attachment ${idToFetch} returned no data`);
  }
  let base64 = attData.data.replace(/-/g, '+').replace(/_/g, '/');
  while (base64.length % 4) base64 += '=';
  return Buffer.from(base64, 'base64');
}

const graphAttachmentSchema = z.object({ contentBytes: z.string().min(1) });
const graphAttachmentListSchema = z.object({
  value: z.array(z.object({ id: z.string(), name: z.string().nullish(), size: z.number().nullish() })),
});

function isNotFound(err: unknown): boolean {
  return err instanceof Error && 'statusCode' in err && err.statusCode === 404;
}

/** One Graph GET on the attachment path, with the attachment deadline rather than the sync's. */
async function graphGet(client: Client, path: string): Promise<unknown> {
  return client
    .api(path)
    .options({ signal: AbortSignal.timeout(ATTACHMENT_FETCH_TIMEOUT_MS) })
    .get();
}

async function fetchGraphAttachmentBytes(client: Client, messageId: string, attachmentId: string): Promise<Buffer> {
  const parsed = graphAttachmentSchema.safeParse(
    await graphGet(client, `/me/messages/${messageId}/attachments/${attachmentId}`),
  );
  if (!parsed.success) throw new Error(`MS Graph attachment ${attachmentId} returned no content`);
  return Buffer.from(parsed.data.contentBytes, 'base64');
}

/**
 * Graph issues a message a new id when it moves between folders, and its attachments new ids with
 * it. The sync re-points the email at the new message id, but the stored `remote_ref` is still the
 * old attachment id, which now answers 404. Then find the attachment on the current message by
 * name and size; anything but exactly one match is unavailable.
 */
async function fetchGraphAttachmentContent(
  client: Client,
  messageId: string,
  attachment: { filename: string; size_bytes: string; remote_ref: string | null },
): Promise<Buffer> {
  if (attachment.remote_ref) {
    try {
      return await fetchGraphAttachmentBytes(client, messageId, attachment.remote_ref);
    } catch (err) {
      if (!isNotFound(err)) throw err;
    }
  }
  const list = graphAttachmentListSchema.parse(
    await graphGet(client, `/me/messages/${messageId}/attachments?$select=id,name,size`),
  );
  const matches = list.value.filter(
    (a) => a.name === attachment.filename && Number(a.size) === Number(attachment.size_bytes),
  );
  const [match] = matches;
  if (matches.length !== 1 || !match) {
    throw new Error(`Attachment ${attachment.filename} not found on Graph message ${messageId}`);
  }
  return fetchGraphAttachmentBytes(client, messageId, match.id);
}

/**
 * This attachment's place among the email's attachments with the same filename and size. `pos` is
 * the order in the message only within one size: ingestion numbers the files it stored before the
 * ones it left for later, and that choice depends on the size.
 */
async function orderAmongSameNameAndSize(
  db: Kysely<Models>,
  tenantId: string,
  attachment: { id: string; email_id: string; filename: string; size_bytes: string },
): Promise<number> {
  const rows = await db
    .selectFrom('email_attachments')
    .select('id')
    .where('tenant_id', '=', tenantId)
    .where('email_id', '=', attachment.email_id)
    .where('filename', '=', attachment.filename)
    .where('size_bytes', '=', attachment.size_bytes)
    .orderBy('pos')
    .orderBy('id')
    .execute();
  return rows.findIndex((r) => String(r.id) === String(attachment.id));
}

/**
 * Ensure an attachment's payload is stored, fetching it from the provider if this is the first ask.
 * Returns the `files` row id to serve from, or why it cannot be served.
 */
export async function materializeAttachment(
  db: Kysely<Models>,
  tenantId: string,
  attachment: {
    id: string;
    email_id: string;
    filename: string;
    content_type: string;
    size_bytes: string;
    file_id: string | null;
    remote_ref: string | null;
  },
): Promise<MaterializeResult> {
  const email = await db
    .selectFrom('emails')
    .select(['provider_message_id', 'folder_id', 'campaign_id'])
    .where('tenant_id', '=', tenantId)
    .where('id', '=', attachment.email_id)
    .executeTakeFirst();

  if (!email) return { status: 'unavailable' };

  // Spam payloads are never served, no matter who asks — checked before the stored-file shortcut,
  // so a payload stored before the message moved to Spam is refused too.
  if (!allowsAttachmentDownload(email.folder_id)) return { status: 'forbidden' };

  if (attachment.file_id) return { status: 'ok', fileId: attachment.file_id };

  const parsed = parseProviderKey(email.provider_message_id);
  if (!parsed) return { status: 'unavailable' };

  // The size the provider reported at sync. Checked before the fetch, which is what holds the
  // file in memory; a file that is already stored is streamed and has no limit.
  if (Number(attachment.size_bytes) > MAX_MATERIALIZED_ATTACHMENT_BYTES) return { status: 'too_large' };

  const campaignId = String(email.campaign_id);

  let buffer: Buffer;
  try {
    if (parsed.provider === 'google') {
      const oauthSvc = new GoogleOAuthService(db, {
        clientId: env.googleClientId ?? '',
        clientSecret: env.googleClientSecret ?? '',
        redirectUri: env.googleRedirectUri ?? `${env.apiUrl}/auth/google/callback`,
      });
      const accessToken = await oauthSvc.getValidToken(tenantId, campaignId);
      buffer = await fetchGmailAttachmentContent(accessToken, parsed.messageId, attachment, () =>
        orderAmongSameNameAndSize(db, tenantId, attachment),
      );
    } else {
      const oauthSvc = new MsOAuthService(db, {
        clientId: env.msClientId ?? '',
        clientSecret: env.msClientSecret ?? '',
        tenantId: env.msTenantId ?? 'common',
        redirectUri: env.msRedirectUri ?? `${env.apiUrl}/auth/ms/callback`,
      });
      const accessToken = await oauthSvc.getValidToken(tenantId, campaignId);
      const client = Client.init({ authProvider: (done) => done(null, accessToken) });
      buffer = await fetchGraphAttachmentContent(client, parsed.messageId, attachment);
    }
  } catch (err) {
    // Disconnected mailbox, revoked token, or a message deleted upstream. The file is genuinely
    // gone from our reach — the caller reports that plainly rather than as a server error.
    logger.error({ err }, `Could not materialize attachment ${attachment.id} for email ${attachment.email_id}`);
    return { status: 'unavailable' };
  }

  const ingester = new EmailIngesterService(db, parsed.provider);
  const stored = await ingester.storeAttachmentPayload(tenantId, attachment.filename, attachment.content_type, buffer);

  const fileId =
    stored.existing_file_id ??
    String(
      (
        await db
          .insertInto('files')
          .values({
            tenant_id: tenantId,
            filename: stored.filename,
            mime_type: stored.content_type,
            size_bytes: buffer.length,
            storage_key: stored.storage_key,
            sha256_hex: stored.sha256_hex,
            uploaded_by: null,
          })
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id,
    );

  await db
    .updateTable('email_attachments')
    .set({ file_id: fileId, updated_at: new Date() })
    .where('tenant_id', '=', tenantId)
    .where('id', '=', attachment.id)
    .execute();

  return { status: 'ok', fileId };
}
