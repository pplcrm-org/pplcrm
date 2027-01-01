import { Client } from '@microsoft/microsoft-graph-client';
import crypto from 'crypto';
import { z } from 'zod';
import { ALL_FOLDERS, MAX_EMAIL_ATTACHMENTS, outboundProvider } from '../../../../../../../libs/common/src/lib/emails';
import { MAX_EMAIL_FIELD_BYTES, SaveDraftObj } from '../../../../../../../libs/common/src/lib/schemas/emails.schema';
import type { FastifyBaseLogger, FastifyPluginCallback, FastifyReply, FastifyRequest } from 'fastify';
import type { Insertable, Kysely, Transaction } from 'kysely';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { env } from '../../../../env';
import { isPrivilegedRole } from '../../../../../../../libs/common/src';
import { BadRequestError, ForbiddenError } from '../../../errors/app-errors';
import { authenticateRest } from '../../../lib/rest-auth';
import { EmailsController } from '../controller';
import { assertMailInCampaign, campaignForAnswer } from '../inbox-campaign-scope';
import { verifyEmailAttachmentToken } from '../../../lib/signed-download';
import { assertInboxAccess, planGateMessage } from '../../../lib/plan-gate';
import { BaseRepository } from '../../../lib/base.repo';
import { bindRequestTenant } from '../../../lib/tenant-context';
import { requestFailureText } from '../../../lib/failure-text';
import { attachmentDisposition } from '../../../lib/download-headers';
import { storedSenderName } from '../../../lib/mail/address-list';
import { sanitizeComposedHtml } from '../../../lib/mail/sanitize-util';
import { StorageService } from '../../../lib/storage.service';
import { GoogleOAuthService } from '../../google-sync/google-oauth.service';
import { MsOAuthService } from '../../ms-sync/ms-oauth.service';
import { ATTACHMENT_TOO_LARGE_MESSAGE, materializeAttachment } from '../services/attachment-materializer';
import { extractBodyText, previewTextFrom } from '../../../lib/mail/email-body-text';
import { attachFileToGraphDraft } from './graph-attachment-upload';
import { type AnswerTarget, markOriginalAnswered, parseForwardTarget } from './answer-marker';
import {
  type ThreadHeaders,
  fetchGmailOriginal,
  loadReplyOriginal,
  parseReplyTarget,
  providerIdOf,
  threadHeaderLines,
  threadHeadersFor,
  threadHeadersOf,
} from './reply-threading';
import {
  type IncomingAttachment,
  type UploadedEmailFile,
  discardLocalEmail,
  discardUnrecordedBlobs,
  prepareOutboundAttachments,
  saveUnsentAsDraft,
} from './outbound-attachments';

export type { UploadedEmailFile } from './outbound-attachments';

/** Max addresses per header. Well above any real send, low enough to bound the raw MIME. */
const MAX_RECIPIENTS_PER_FIELD = 100;

/**
 * Total-request deadline for one provider call on the send path (Gmail send, Graph draft /
 * attachment upload / send). Generous because the Gmail send is ONE request carrying the whole
 * message — 25 MB of attachments becomes ~33 MB of base64 in a single body, which at two
 * minutes needs ~275 KB/s of sustained upload. The point is that a black-holed provider
 * releases the user's request in minutes instead of undici's ~300s defaults. Applied per
 * request — a signal in Client.init's fetchOptions would be shared by every request and abort
 * them all once fired.
 */
const SEND_REQUEST_TIMEOUT_MS = 120_000;

/** Per-request fetch options giving one Graph call on the send path its own deadline. */
function sendTimeout() {
  return { signal: AbortSignal.timeout(SEND_REQUEST_TIMEOUT_MS) };
}

/**
 * Did this send fail because OUR deadline fired — as opposed to the provider refusing it?
 * The distinction decides what to tell the user: aborting the request does not undo work the
 * provider already started, so a timed-out send may in fact have been delivered, and treating
 * it as a clean failure ("failed — compose it again") invites a duplicate send (REVIEW7 B5).
 * AbortSignal.timeout throws a DOMException named 'TimeoutError'; undici and the Graph client
 * can surface it as 'AbortError' or wrapped one level down in `cause`.
 */
function isDeadlineAbort(err: unknown): boolean {
  const names = (e: unknown): string[] =>
    e instanceof Error ? [e.name, ...(e.cause instanceof Error ? [e.cause.name] : [])] : [];
  return names(err).some((n) => n === 'TimeoutError' || n === 'AbortError');
}

const UNCONFIRMED_SEND_MESSAGE =
  'We couldn’t confirm that your email was sent. It may have gone through. Check your Sent folder before trying again.';

/**
 * What the error message says about the copy kept in Drafts. Drafts hold text only, so when the
 * email had attachments the person is told to add them again.
 */
export function draftNote(draftId: string | null, hadAttachments: boolean): string {
  if (!draftId) return '';
  return hadAttachments
    ? ' The text was saved to Drafts, but the attachments were not: add them again before sending.'
    : ' The message was saved to Drafts.';
}

/** Error code on the 413 the send route returns, so the client can tell it apart. */
const TOO_LARGE_CODE = 'FST_REQ_FILE_TOO_LARGE';
/** The upload parser's error for more files than the limit it was given. */
const TOO_MANY_FILES_CODE = 'FST_FILES_LIMIT';

/**
 * A Message-ID for mail we compose, placed on the outgoing message and stored with our copy so
 * the next sync can match the provider's Sent copy back to it. The domain is the sender's when it
 * is a plain hostname, so the header is valid RFC 5322 and looks like the sender's own mail.
 */
export function newMessageId(fromEmail: string): string {
  const domain = fromEmail.split('@').pop()?.toLowerCase() ?? '';
  const safeDomain = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(domain)
    ? domain
    : 'pplcrm.com';
  return `<${crypto.randomUUID()}@${safeDomain}>`;
}

/**
 * Once the send request has left, only a clear refusal means "not sent". A dropped connection or a
 * provider-side (5xx) error leaves the outcome unknown. So does a 404: the Graph client repeats a
 * send that answered 504, and the draft is gone once the first attempt went through.
 */
function isClearRefusal(err: unknown): boolean {
  const status = err instanceof Error && 'statusCode' in err ? err.statusCode : undefined;
  return typeof status === 'number' && status >= 400 && status < 500 && status !== 404;
}

type SavedEmail = Awaited<ReturnType<typeof saveLocalEmail>>;

/** Waits before each attempt to record an accepted email as sent. */
const RECORD_SENT_WAITS_MS = [0, 500, 2_000] as const;

/**
 * Move our copy to Sent after the provider accepted the email. This never throws: the email is on
 * its way, so a database failure here must not be reported as a failed send, or the person sends it
 * again.
 */
async function recordAsSent(
  db: Kysely<Models>,
  log: FastifyBaseLogger,
  email: SavedEmail,
  providerMessageId: string | null,
): Promise<SavedEmail> {
  const sent = {
    folder_id: ALL_FOLDERS.SENT,
    updated_at: new Date(),
    ...(providerMessageId ? { provider_message_id: providerMessageId } : {}),
  };
  for (const wait of RECORD_SENT_WAITS_MS) {
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    try {
      const row = await db
        .updateTable('emails')
        .set(sent)
        .where('tenant_id', '=', email.tenant_id)
        .where('id', '=', email.id)
        .returningAll()
        .executeTakeFirst();
      return row ?? { ...email, ...sent };
    } catch (err) {
      log.error(err, `Email ${email.id} was sent, but could not be recorded as sent`);
    }
  }
  return { ...email, ...sent };
}

/**
 * Best effort: remove the Graph draft a refused send left in the person's Outlook Drafts. Never
 * throws, so it cannot replace the answer about the send.
 */
async function deleteGraphDraft(client: Client, draftId: string, log: FastifyBaseLogger): Promise<void> {
  try {
    await client.api(`/me/messages/${draftId}`).options(sendTimeout()).delete();
  } catch (err) {
    log.warn(err, `Could not delete Graph draft ${draftId} after a refused send`);
  }
}

/** Recipient lists arrive as JSON strings in a multipart form, so they get parsed, not bound. */
const recipientListSchema = z.array(z.string().trim().email()).max(MAX_RECIPIENTS_PER_FIELD);

/**
 * Parse one `to`/`cc`/`bcc` multipart field. These are the only values in the send path that
 * reach a mail header unencoded, so a malformed or hostile value has to fail as a 400 here
 * rather than as a 500 (raw `SyntaxError`) or, worse, as an injected header downstream.
 */
export function parseRecipientField(raw: string | undefined, label: 'to' | 'cc' | 'bcc'): string[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new BadRequestError(`The "${label}" field is not valid JSON.`);
  }
  const result = recipientListSchema.safeParse(parsed);
  if (!result.success) {
    throw new BadRequestError(
      `The "${label}" field must be a list of up to ${MAX_RECIPIENTS_PER_FIELD} email addresses.`,
    );
  }
  return result.data;
}

/**
 * CR/LF in a header value terminates the header and lets the rest of the string be read as
 * new headers (a hidden `Bcc:`, a forged `Reply-To:`). Zod's `.email()` already rejects them
 * on the recipient path; this is the second line of defence that also covers the sender name
 * and address, and it guards every future caller of `buildRawMime`.
 */
function assertHeaderSafe(value: string, label: string): string {
  if (/[\r\n]/.test(value)) {
    throw new BadRequestError(`The ${label} contains a line break, which is not allowed.`);
  }
  return value;
}

/**
 * Same concern as {@link assertHeaderSafe}, but for the `raw_headers` blob we persist as a
 * record of a sent message. A line break there can't reach the wire, but it would make the
 * stored headers parse as forged ones, so it is folded to a space rather than rejected — by
 * the time this runs the message is already composed, and a stray break in a subject is a
 * typo, not an attack.
 */
function stripHeaderBreaks(value: string): string {
  return value.replace(/[\r\n]+/g, ' ');
}

/**
 * The `raw_headers` we store for a message we compose. Message-ID stays on the first line: the
 * generated `email_headers.internet_message_id` column reads it from there.
 */
function composedRawHeaders(h: {
  messageId: string;
  subject: string;
  fromName: string;
  fromEmail: string;
  to: string[];
  thread?: ThreadHeaders;
}): string {
  return (
    `Message-ID: ${h.messageId}\r\n` +
    threadHeaderLines(h.thread) +
    `Subject: ${stripHeaderBreaks(h.subject)}\r\nFrom: "${stripHeaderBreaks(h.fromName)}" <${stripHeaderBreaks(h.fromEmail)}>\r\n` +
    `To: ${h.to.join(', ')}\r\nDate: ${new Date().toUTCString()}\r\n`
  );
}

/**
 * Best effort: rewrite the stored headers of our copy (a new Message-ID or thread headers learnt
 * after it was saved). Never throws: the stored copy is a record, not the send.
 */
async function rewriteStoredHeaders(
  db: Kysely<Models>,
  log: FastifyBaseLogger,
  tenantId: string,
  emailId: string,
  h: Parameters<typeof composedRawHeaders>[0],
): Promise<void> {
  try {
    await db
      .updateTable('email_headers')
      .set({
        headers_json: JSON.stringify({ internetMessageId: h.messageId }),
        raw_headers: composedRawHeaders(h),
        updated_at: new Date(),
      })
      .where('tenant_id', '=', tenantId)
      .where('email_id', '=', emailId)
      .execute();
  } catch (err) {
    log.error(err, `Could not update the stored headers of email ${emailId}`);
  }
}

/**
 * Queue a post-send mailbox sync so the Sent copy and any new folders show up.
 *
 * This used to be `syncSvc.syncTenant(...).catch(log)` — a detached promise doing long HTTP work
 * against Gmail/Graph plus database writes, with no job row, no retry, no timeout, and silent
 * death on deploy. When it was killed the user's Sent folder simply never synced. The `ms_sync` /
 * `google_sync` job types already exist and the worker already has permanent-failure recovery for
 * both, so this just hands the work to the outbox like every other background task in the app.
 */
async function queueMailboxSync(
  db: Kysely<Models>,
  type: 'ms_sync' | 'google_sync',
  tenantId: string,
  campaignId: string,
  userId: string,
): Promise<void> {
  await db
    .insertInto('background_jobs')
    .values({
      tenant_id: tenantId,
      queue: 'default',
      status: 'pending',
      payload: JSON.stringify({ type, tenantId, campaignId, requestedBy: userId }),
      run_at: new Date(),
      max_attempts: 3,
    })
    .execute();
}

const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;

/** A value in double quotes, for a header. */
function quoted(value: string): string {
  return `"${value.replace(/[\\"]/g, '\\$&')}"`;
}

/** Bytes of UTF-8 per encoded word: 60 characters of base64, 72 with its markers (the limit is 75). */
const ENCODED_WORD_BYTES = 45;

/**
 * A display name for a header. Headers are ASCII, so any other name is written as encoded words (RFC
 * 2047), which must not be inside quotes. A long name takes several words, split between characters.
 */
function headerPhrase(name: string): string {
  if (PRINTABLE_ASCII.test(name)) return quoted(name);
  const chunks: string[] = [];
  let chunk = '';
  for (const char of name) {
    if (Buffer.byteLength(chunk + char) > ENCODED_WORD_BYTES) {
      chunks.push(chunk);
      chunk = '';
    }
    chunk += char;
  }
  chunks.push(chunk);
  return chunks.map((c) => `=?UTF-8?B?${Buffer.from(c).toString('base64')}?=`).join('\r\n ');
}

/**
 * The two header lines that carry an attachment's name. A name that is not plain ASCII goes only in
 * Content-Disposition, encoded (RFC 5987) beside an ASCII stand-in. A line break becomes a space, so
 * it cannot start a header of its own.
 */
function attachmentNameHeaders(filename: string, contentType: string): string[] {
  const name = filename.replace(/[\r\n]+/g, ' ');
  if (!PRINTABLE_ASCII.test(name)) {
    return [`Content-Type: ${contentType}`, `Content-Disposition: ${attachmentDisposition(name)}`];
  }
  return [
    `Content-Type: ${contentType}; name=${quoted(name)}`,
    `Content-Disposition: attachment; filename=${quoted(name)}`,
  ];
}

export function buildRawMime(options: {
  fromName: string;
  fromEmail: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  html: string;
  attachments: { filename: string; content: Buffer; contentType: string }[];
  /** `<id@domain>`; the header is left out when absent. */
  messageId?: string;
  /** In-Reply-To / References of a reply; left out when absent. */
  thread?: ThreadHeaders;
}): Buffer {
  const boundary = `----=_Part_${crypto.randomBytes(8).toString('hex')}_${Date.now()}`;
  const headers: string[] = [];

  for (const [label, list] of [
    ['recipient list', options.to],
    ['Cc list', options.cc],
    ['Bcc list', options.bcc],
  ] as const) {
    for (const address of list) assertHeaderSafe(address, label);
  }

  const fromName = headerPhrase(assertHeaderSafe(options.fromName, 'sender name'));
  headers.push(`From: ${fromName} <${assertHeaderSafe(options.fromEmail, 'sender address')}>`);
  headers.push(`To: ${options.to.join(', ')}`);
  if (options.cc.length > 0) {
    headers.push(`Cc: ${options.cc.join(', ')}`);
  }
  if (options.bcc.length > 0) {
    headers.push(`Bcc: ${options.bcc.join(', ')}`);
  }

  const base64Subject = Buffer.from(options.subject).toString('base64');
  headers.push(`Subject: =?utf-8?B?${base64Subject}?=`);

  if (options.messageId) {
    headers.push(`Message-ID: ${assertHeaderSafe(options.messageId, 'Message-ID')}`);
  }
  if (options.thread) {
    headers.push(`In-Reply-To: ${assertHeaderSafe(options.thread.inReplyTo, 'In-Reply-To')}`);
    // Folded one id per line, so a long chain never passes the 998-character line limit.
    const refs = options.thread.references.map((id) => assertHeaderSafe(id, 'References'));
    if (refs.length > 0) headers.push(`References: ${refs.join('\r\n ')}`);
  }
  headers.push(`MIME-Version: 1.0`);
  headers.push(`Content-Type: multipart/mixed; boundary="${boundary}"`);
  headers.push('');

  const bodyParts: string[] = [];

  bodyParts.push(`--${boundary}`);
  bodyParts.push(`Content-Type: text/html; charset="UTF-8"`);
  bodyParts.push(`Content-Transfer-Encoding: base64`);
  bodyParts.push('');
  bodyParts.push(Buffer.from(options.html).toString('base64'));
  bodyParts.push('');

  for (const att of options.attachments) {
    bodyParts.push(`--${boundary}`);
    bodyParts.push(...attachmentNameHeaders(att.filename, att.contentType));
    bodyParts.push(`Content-Transfer-Encoding: base64`);
    bodyParts.push('');
    bodyParts.push(att.content.toString('base64'));
    bodyParts.push('');
  }

  bodyParts.push(`--${boundary}--`);

  const rawMimeString = headers.join('\r\n') + '\r\n' + bodyParts.join('\r\n');
  return Buffer.from(rawMimeString, 'utf-8');
}

// Total attachment bytes accepted for one outbound email (see the send route's multipart loop).
const MAX_TOTAL_ATTACHMENT_BYTES = 25 * 1024 * 1024;
/** HTTP status for an attachment that is too large to fetch from the mail provider. */
const HTTP_PAYLOAD_TOO_LARGE = 413;

/**
 * Past the field limit the form parser cuts a field short and carries on (its default is 1 MiB),
 * which sent a broken email; a cut field is refused with this instead.
 */
function messageTooLarge(reply: FastifyReply) {
  return reply.status(413).send({
    status: 'error',
    code: TOO_LARGE_CODE,
    message: `The message is over the ${Math.floor(MAX_EMAIL_FIELD_BYTES / (1024 * 1024))} MB limit, counting the pictures inside it. Remove some pictures, or attach them as files instead.`,
  });
}

/** A multipart text field that holds JSON; undefined when it was not sent. */
function parseJsonField(raw: string | undefined, label: string): unknown {
  if (raw === undefined) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    throw new BadRequestError(`The "${label}" field is not valid JSON.`);
  }
}

const storageService = new StorageService();
const emails = new EmailsController();

let _oauthSvc: MsOAuthService | null = null;

function getOAuthService(db: Kysely<Models>) {
  if (!_oauthSvc) {
    _oauthSvc = new MsOAuthService(db, {
      clientId: env.msClientId ?? '',
      clientSecret: env.msClientSecret ?? '',
      tenantId: env.msTenantId ?? 'common',
      redirectUri: env.msRedirectUri ?? `${env.apiUrl}/auth/ms/callback`,
    });
  }
  return _oauthSvc;
}

export async function saveLocalEmail(
  db: Kysely<Models>,
  tenantId: string,
  campaignId: string,
  userId: string,
  fromEmail: string,
  fromName: string,
  toList: string[],
  ccList: string[],
  bccList: string[],
  subject: string,
  html: string,
  uploadedFiles: UploadedEmailFile[],
  internetMessageId: string = newMessageId(fromEmail),
  thread?: ThreadHeaders,
) {
  return db.transaction().execute(async (trx: Transaction<Models>) => {
    // 1. Insert into emails table (Outbox)
    const createdEmail = await trx
      .insertInto('emails')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        folder_id: ALL_FOLDERS.OUTBOX,
        from_email: fromEmail,
        from_name: storedSenderName(fromName, fromEmail),
        to_email: toList.join(', '),
        subject: subject,
        // Set to `google:<id>` / `ms:<id>` once the provider has the message, never before.
        provider_message_id: null,
        // Mail we composed gets the same snippet treatment as mail we received, or the Sent
        // folder would be the one place in the inbox with a blank second line.
        preview_text: previewTextFrom(extractBodyText(html)),
        assigned_to: userId,
        is_favourite: false,
        deleted_at: null,
        status: 'open',
        // Denormalized sort key — must mirror the email_headers.date_sent written below, or the
        // message sorts to the wrong place in the inbox (see the sort-indexes-hot-lists migration).
        date_sent: new Date(),
        createdby_id: userId,
        updatedby_id: userId,
      })
      .returningAll()
      .executeTakeFirstOrThrow();

    const emailId = String(createdEmail.id);

    // 2. Insert html into email_bodies.
    //    Locally composed mail stays inline — it is small and already in hand — but it still gets a
    //    text extract so sent mail is searchable alongside everything synced.
    await trx
      .insertInto('email_bodies')
      .values({
        tenant_id: tenantId,
        email_id: emailId,
        body_html: html,
        storage_key: null,
        body_text: extractBodyText(html),
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();

    // 3. Insert files and email_attachments metadata
    for (const [i, uFile] of uploadedFiles.entries()) {
      let fileId: string;

      // Persist (or reuse, via sha256 dedup) the file row, then link the
      // attachment to it so downloads can resolve the stored blob.
      //
      // The join restricts reuse to a `files` row that is ITSELF an email attachment, matching
      // EmailIngesterService.storeAttachmentPayload. Matching any row in the tenant gave this
      // attachment part-ownership of whatever else happened to have the same bytes (an avatar, a
      // newsletter image), which the email delete sweep then destroyed. Storing identical bytes
      // twice in that rare case is the cheaper mistake.
      const existingFile = await trx
        .selectFrom('files')
        .innerJoin('email_attachments', 'email_attachments.file_id', 'files.id')
        .select('files.id as id')
        .where('files.tenant_id', '=', tenantId)
        .where('email_attachments.tenant_id', '=', tenantId)
        .where('files.sha256_hex', '=', uFile.sha256_hex)
        .limit(1)
        .executeTakeFirst();

      if (existingFile) {
        fileId = String(existingFile.id);
      } else if (uFile.storage_key == null) {
        // The request found these bytes stored before uploading, and they are gone now (deleted
        // in between). Fail the save; the caller asks the person to try again.
        throw new Error(`The stored copy of attachment ${uFile.filename} disappeared before it could be reused`);
      } else {
        const fileResult = await trx
          .insertInto('files')
          .values({
            tenant_id: tenantId,
            filename: uFile.filename,
            mime_type: uFile.content_type,
            size_bytes: uFile.size_bytes,
            storage_key: uFile.storage_key,
            sha256_hex: uFile.sha256_hex,
            uploaded_by: userId,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        fileId = String(fileResult.id);
      }

      await trx
        .insertInto('email_attachments')
        .values({
          tenant_id: tenantId,
          email_id: emailId,
          filename: uFile.filename,
          content_type: uFile.content_type,
          size_bytes: uFile.size_bytes,
          cid: uFile.cid,
          is_inline: uFile.is_inline,
          pos: i + 1,
          file_id: fileId,
          // Composed locally, so there is no provider-side attachment to fetch later.
          remote_ref: null,
          createdby_id: userId,
          updatedby_id: userId,
        })
        .execute();
    }

    // 4. Insert headers
    const rawHeaders = composedRawHeaders({
      messageId: internetMessageId,
      subject,
      fromName,
      fromEmail,
      to: toList,
      thread,
    });

    await trx
      .insertInto('email_headers')
      .values({
        tenant_id: tenantId,
        email_id: emailId,
        headers_json: JSON.stringify({ internetMessageId }),
        raw_headers: rawHeaders,
        date_sent: new Date(),
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();

    // 5. Insert recipients
    const recipientRows: Insertable<Models['email_recipients']>[] = [];
    toList.forEach((emailAddr: string, idx: number) => {
      recipientRows.push({
        tenant_id: tenantId,
        email_id: emailId,
        kind: 'to',
        name: null,
        email: emailAddr,
        pos: idx,
        createdby_id: userId,
        updatedby_id: userId,
      });
    });
    ccList.forEach((emailAddr: string, idx: number) => {
      recipientRows.push({
        tenant_id: tenantId,
        email_id: emailId,
        kind: 'cc',
        name: null,
        email: emailAddr,
        pos: idx,
        createdby_id: userId,
        updatedby_id: userId,
      });
    });
    bccList.forEach((emailAddr: string, idx: number) => {
      recipientRows.push({
        tenant_id: tenantId,
        email_id: emailId,
        kind: 'bcc',
        name: null,
        email: emailAddr,
        pos: idx,
        createdby_id: userId,
        updatedby_id: userId,
      });
    });

    if (recipientRows.length > 0) {
      await trx.insertInto('email_recipients').values(recipientRows).execute();
    }

    return createdEmail;
  });
}

/**
 * The type to serve an inline (`cid:`) attachment under, or null when it must not render inline:
 * images only, and never SVG, which can carry script.
 */
export function inlineImageType(contentType: string | null | undefined): string | null {
  const base = (contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (!/^image\/[a-z0-9][a-z0-9.+-]*$/.test(base) || base === 'image/svg+xml') return null;
  return base;
}

type AttachmentAccess = { ok: true; tenantId: string } | { ok: false; status: 401 | 403; error: string };

/**
 * Who may download files of this email. Two ways in:
 *  - a short-lived token for this one email (links and inline images in the rendered body, which
 *    cannot send a header). `getEmailHeader` issues it only after its own campaign check.
 *  - the app's Authorization header, where the caller's campaign is checked here, with the same rule
 *    as the tRPC email procedures (§15).
 */
async function authorizeAttachmentRead(
  req: FastifyRequest,
  emailId: string,
  signedToken: string | undefined,
  cid?: string,
): Promise<AttachmentAccess> {
  if (signedToken) {
    try {
      const { tenant_id } = verifyEmailAttachmentToken(signedToken, String(emailId), cid);
      bindRequestTenant(tenant_id);
      return { ok: true, tenantId: tenant_id };
    } catch (_err) {
      return { ok: false, status: 401, error: 'Unauthorized: Invalid token' };
    }
  }

  const authResult = await authenticateRest(req);
  if (!authResult.ok) return authResult;
  const { tenant_id, campaign_pin } = authResult.auth;
  try {
    await assertMailInCampaign(BaseRepository.dbInstance, { tenant_id, pin: campaign_pin, id: emailId });
  } catch (err) {
    if (err instanceof ForbiddenError) return { ok: false, status: 403, error: err.message };
    throw err;
  }
  return { ok: true, tenantId: tenant_id };
}

const emailsApiRoute: FastifyPluginCallback = (fastify, _, done) => {
  /** REST mirror of the tRPC `inboxAccessGate`: the shared inbox is Movement+ (demo exempt). */
  async function inboxLocked(tenantId: string): Promise<boolean> {
    try {
      await assertInboxAccess(BaseRepository.dbInstance, tenantId);
      return false;
    } catch (_err) {
      return true;
    }
  }

  // Send composed email
  fastify.post('/send', async (req: FastifyRequest, reply) => {
    // Mutating endpoint: enforce session revocation and block read-only viewers.
    const authResult = await authenticateRest(req, { requireWrite: true });
    if (!authResult.ok) {
      return reply.status(authResult.status).send({ error: authResult.error });
    }

    const tenantId = authResult.auth.tenant_id;
    const userId = authResult.auth.user_id;
    const db = BaseRepository.dbInstance;
    if (await inboxLocked(tenantId)) {
      return reply.status(403).send({ error: planGateMessage('inbox') });
    }

    // Retrieve sender user details
    const user = await db
      .selectFrom('authusers')
      .select(['email', 'first_name', 'last_name'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', userId)
      .executeTakeFirst();

    if (!user) {
      return reply.status(401).send({ error: 'Unauthorized: User not found' });
    }

    const fromEmail = user.email;
    const fromName = `${user.first_name} ${user.last_name || ''}`.trim();

    // Parse multipart request parts
    const fields: Record<string, string> = {};
    const files: IncomingAttachment[] = [];
    const tooLarge = () =>
      reply.status(413).send({
        status: 'error',
        code: TOO_LARGE_CODE,
        message: `Attachments exceed the ${Math.floor(MAX_TOTAL_ATTACHMENT_BYTES / (1024 * 1024))} MB total limit for one email.`,
      });

    // Reject oversized sends while reading, before the whole set is buffered. The global
    // multipart config allows 10 × 50 MB, but Gmail rejects raw messages near 35 MB and Graph is
    // similar — and the Gmail path re-encodes the full message as base64 (+33%), so anything
    // above this cap could only fail later at the provider after the memory was already spent.
    // Bytes are counted as each chunk arrives, so at most the cap is ever held in memory, and
    // busboy stops any single file at the same cap.
    let totalAttachmentBytes = 0;
    try {
      for await (const part of req.parts({
        limits: {
          fileSize: MAX_TOTAL_ATTACHMENT_BYTES,
          fieldSize: MAX_EMAIL_FIELD_BYTES,
          files: MAX_EMAIL_ATTACHMENTS,
        },
      })) {
        if (part.type === 'file') {
          const chunks: Buffer[] = [];
          for await (const chunk of part.file) {
            const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
            totalAttachmentBytes += bytes.length;
            if (totalAttachmentBytes > MAX_TOTAL_ATTACHMENT_BYTES) return tooLarge();
            chunks.push(bytes);
          }
          if (part.file.truncated) return tooLarge();
          files.push({ filename: part.filename, mimetype: part.mimetype, buffer: Buffer.concat(chunks) });
        } else {
          if (part.valueTruncated) return messageTooLarge(reply);
          fields[part.fieldname] = String(part.value);
        }
      }
    } catch (err) {
      if (err instanceof Error && 'code' in err && err.code === TOO_LARGE_CODE) return tooLarge();
      if (err instanceof Error && 'code' in err && err.code === TOO_MANY_FILES_CODE) {
        return reply.status(413).send({
          status: 'error',
          code: TOO_MANY_FILES_CODE,
          message: `One email can carry up to ${MAX_EMAIL_ATTACHMENTS} attachments. Remove some and send again.`,
        });
      }
      throw err;
    }

    // §15 — the active campaign context is sent by the client; the outbound
    // mail and the mailbox it is dispatched through both belong to it.
    const requestedCampaignId = fields.campaignId ? String(fields.campaignId) : null;
    if (!requestedCampaignId) {
      return reply.status(400).send({ status: 'error', message: 'Choose a campaign first.' });
    }

    // Campaigns §15 — Editors/Viewers are pinned to their admin-assigned campaign
    // (office when unassigned); only admins/owners may dispatch mail through
    // another campaign's mailbox.
    if (!isPrivilegedRole(authResult.auth.role) && requestedCampaignId !== authResult.auth.campaign_pin) {
      return reply.status(403).send({ status: 'error', message: 'You can only send from your assigned campaign.' });
    }

    // Parse recipient lists and content fields. These are the only user-supplied values that
    // reach a mail header unencoded, so they are validated rather than trusted (see
    // parseRecipientField).
    const toList = parseRecipientField(fields.to, 'to');
    const ccList = parseRecipientField(fields.cc, 'cc');
    const bccList = parseRecipientField(fields.bcc, 'bcc');
    const subject = fields.subject || '';
    const html = await sanitizeComposedHtml(fields.html, { tenantId, from: 'request' });
    // The composer's own draft, if it has one: a failed send updates it instead of adding another.
    const composerDraftId = fields.draftId && /^\d+$/.test(fields.draftId) ? fields.draftId : undefined;
    // The email a Reply / Reply all answers, so this one joins its conversation.
    const replyTarget = parseReplyTarget(fields);
    // The email this one answers, for the "replied / forwarded" marker: a reply, else a forward.
    const forwardOfEmailId = replyTarget ? undefined : parseForwardTarget(fields);
    const answerTarget: AnswerTarget | undefined = replyTarget
      ? { emailId: replyTarget.emailId, kind: 'reply' }
      : forwardOfEmailId
        ? { emailId: forwardOfEmailId, kind: 'forward' }
        : undefined;
    // An answer belongs to the campaign of the email it answers, also when another one is selected.
    const campaignId = await campaignForAnswer(db, {
      tenant_id: tenantId,
      pin: authResult.auth.campaign_pin,
      campaign_id: requestedCampaignId,
      email_id: answerTarget?.emailId,
    }).catch((err: unknown) => {
      if (err instanceof ForbiddenError) return null;
      throw err;
    });
    if (campaignId === null) {
      return reply.status(403).send({ status: 'error', message: 'You can only send from your assigned campaign.' });
    }
    /** Marks the original once the provider has accepted this email; see answer-marker.ts. */
    const markAnswered = () =>
      answerTarget
        ? markOriginalAnswered(db, fastify.log, { tenantId, campaignId, userId, target: answerTarget })
        : Promise.resolve(undefined);

    // Check if user has connected Microsoft and/or Google accounts — before anything is stored.
    const msToken = await db
      .selectFrom('ms_oauth_tokens')
      .select(['user_id', 'ms_email'])
      .where('tenant_id', '=', tenantId)
      .where('campaign_id', '=', campaignId)
      .executeTakeFirst();

    const googleToken = await db
      .selectFrom('google_oauth_tokens')
      .select(['user_id', 'google_email'])
      .where('tenant_id', '=', tenantId)
      .where('campaign_id', '=', campaignId)
      .executeTakeFirst();

    const hasMsConnected = !!msToken;
    const hasGoogleConnected = !!googleToken;

    // Fail immediately if no send method is configured
    if (!hasMsConnected && !hasGoogleConnected) {
      return reply.status(400).send({
        status: 'error',
        // The selected campaign can have a mailbox while the campaign of the answered email has none.
        message: answerTarget
          ? 'The campaign that this email belongs to has no connected mailbox, so your message was not sent. ' +
            'An Admin or Owner can select that campaign and connect a mailbox under Email sync in the workspace settings.'
          : 'No mailbox is connected, so your message was not sent. Connect a Google or Microsoft account under Email sync in the workspace settings.',
      });
    }

    const sendMethod = outboundProvider({
      google: hasGoogleConnected,
      ms: hasMsConnected,
      googleEmail: googleToken?.google_email,
      userEmail: fromEmail,
    });

    // The email being answered. One that no longer exists sends without threading, like a new email.
    const replyOriginal = replyTarget
      ? await loadReplyOriginal(db, tenantId, campaignId, replyTarget.emailId)
      : undefined;
    // Graph cannot be told In-Reply-To; it threads only by replying to its own copy of the original
    // (createReply), so the headers are stored for Graph once that has happened.
    const graphReplyToId = sendMethod === 'ms' ? providerIdOf(replyOriginal, 'ms') : null;
    let thread = sendMethod === 'google' ? threadHeadersOf(replyOriginal) : undefined;

    // Store the attachments only now, uploading just the bytes not already stored. Every refusal
    // above returns before any storage is written.
    let prepared: UploadedEmailFile[];
    let uploadedKeys: string[];
    try {
      ({ prepared, uploadedKeys } = await prepareOutboundAttachments(db, storageService, fastify.log, tenantId, files));
    } catch (err) {
      fastify.log.error(err, 'Failed to store outbound email attachments');
      return reply.jsendError(
        requestFailureText(err, 'Your attachments could not be stored, so the email was not sent. Please try again.'),
        500,
      );
    }

    // One Message-ID, on the outgoing message and on our copy, so the next sync matches them.
    const internetMessageId = newMessageId(fromEmail);

    // Save outbound email to database under Outbox folder '10' initially
    let emailRow: SavedEmail;
    try {
      emailRow = await saveLocalEmail(
        db,
        tenantId,
        campaignId,
        userId,
        fromEmail,
        fromName,
        toList,
        ccList,
        bccList,
        subject,
        html,
        prepared,
        internetMessageId,
        thread,
      );
    } catch (err) {
      fastify.log.error(err, 'Failed to save outbound email to database');
      await discardUnrecordedBlobs(db, storageService, fastify.log, tenantId, uploadedKeys);
      return reply.jsendError(
        requestFailureText(err, 'Your email could not be saved, so it was not sent. Please try again.'),
        500,
      );
    }
    // A blob can go unrecorded even after a successful save, when another request stored the
    // same bytes first and the save reused that file.
    await discardUnrecordedBlobs(db, storageService, fastify.log, tenantId, uploadedKeys);
    const localEmailId = String(emailRow.id);

    // Set just before the request that sends the email.
    let sendRequested = false;
    const outcomeUnknown = (err: unknown) => isDeadlineAbort(err) || (sendRequested && !isClearRefusal(err));

    /**
     * The email was refused, or may not have gone out. Keep its text in the sender's Drafts (the
     * `email_drafts` table, which is what the Drafts folder lists), remove our local copy with its
     * stored attachments, and say which of the two happened.
     */
    const answerUnsent = async (err: unknown, refusedFallback: string) => {
      const unknownOutcome = outcomeUnknown(err);
      const draftId = await saveUnsentAsDraft(fastify.log, {
        tenantId,
        campaignId,
        userId,
        draftId: composerDraftId,
        to: toList,
        cc: ccList,
        bcc: bccList,
        subject,
        html,
        answering: replyTarget
          ? { emailId: replyTarget.emailId, kind: replyTarget.replyAll ? 'reply-all' : 'reply' }
          : forwardOfEmailId
            ? { emailId: forwardOfEmailId, kind: 'forward' }
            : null,
      });
      await discardLocalEmail(db, storageService, fastify.log, tenantId, localEmailId);
      const note = draftNote(draftId, files.length > 0);
      const message = unknownOutcome
        ? UNCONFIRMED_SEND_MESSAGE + note
        : requestFailureText(err, refusedFallback) + note;
      return reply.jsendError(message, 400, undefined, draftId ? { draftId } : undefined);
    };

    // Dispatch the email synchronously
    try {
      if (sendMethod === 'ms') {
        const oauthSvc = getOAuthService(db);
        let msDraftId: string | null = null;
        let client: Client | null = null;
        try {
          const accessToken = await oauthSvc.getValidToken(tenantId, campaignId);
          client = Client.init({
            authProvider: (done) => done(null, accessToken),
          });

          const msDraftMessage = {
            subject: subject,
            body: {
              contentType: 'html',
              content: html,
            },
            toRecipients: toList.map((emailAddr: string) => ({
              emailAddress: { address: emailAddr },
            })),
            ccRecipients: ccList.map((emailAddr: string) => ({
              emailAddress: { address: emailAddr },
            })),
            bccRecipients: bccList.map((emailAddr: string) => ({
              emailAddress: { address: emailAddr },
            })),
          };

          // A reply starts from Graph's own reply draft, so Outlook sets In-Reply-To / References
          // and files it in the original conversation. Our subject, recipients and body (which
          // already quotes the original) then replace what Graph put in the draft.
          let createdDraft: { id: string; internetMessageId?: string } | null = null;
          if (graphReplyToId) {
            const action = replyTarget?.replyAll ? 'createReplyAll' : 'createReply';
            try {
              const replyDraft = await client
                .api(`/me/messages/${encodeURIComponent(graphReplyToId)}/${action}`)
                .options(sendTimeout())
                .post({});
              msDraftId = replyDraft.id;
              const patched = await client
                .api(`/me/messages/${encodeURIComponent(String(msDraftId))}`)
                .options(sendTimeout())
                .patch(msDraftMessage);
              createdDraft = {
                id: replyDraft.id,
                internetMessageId: patched?.internetMessageId ?? replyDraft.internetMessageId,
              };
              thread = threadHeadersOf(replyOriginal);
            } catch (err) {
              // The original moved or was deleted upstream (its id changed): send unthreaded.
              const status = err instanceof Error && 'statusCode' in err ? err.statusCode : undefined;
              if (status !== 404 || msDraftId) throw err;
              fastify.log.warn(`Replied-to Graph message is gone; sending email ${localEmailId} unthreaded`);
            }
          }
          createdDraft ??= await client.api('/me/messages').options(sendTimeout()).post(msDraftMessage);
          if (!createdDraft) throw new Error('Microsoft Graph did not return the created draft');
          msDraftId = createdDraft.id;
          const graphInternetMessageId = createdDraft.internetMessageId;

          // Update the local email's provider_message_id to `ms:${msDraftId}`
          await db
            .updateTable('emails')
            .set({ provider_message_id: `ms:${msDraftId}`, updated_at: new Date() })
            .where('tenant_id', '=', tenantId)
            .where('id', '=', localEmailId)
            .execute();

          if (graphInternetMessageId) {
            await db
              .updateTable('email_headers')
              .set({
                headers_json: JSON.stringify({ internetMessageId: graphInternetMessageId }),
                raw_headers: composedRawHeaders({
                  messageId: graphInternetMessageId,
                  subject,
                  fromName,
                  fromEmail,
                  to: toList,
                  thread,
                }),
                updated_at: new Date(),
              })
              .where('tenant_id', '=', tenantId)
              .where('email_id', '=', localEmailId)
              .execute();
          }

          // Upload attachments (an upload session for anything Graph will not take in one request).
          for (const file of files) {
            await attachFileToGraphDraft(client, String(msDraftId), file, sendTimeout);
          }

          // Send draft
          sendRequested = true;
          await client.api(`/me/messages/${msDraftId}/send`).options(sendTimeout()).post({});

          const finalEmail = await recordAsSent(db, fastify.log, emailRow, null);
          const answeredOriginal = await markAnswered();

          // Sync folders/Sent items through the outbox so the work survives a deploy.
          try {
            await queueMailboxSync(db, 'ms_sync', tenantId, campaignId, userId);
          } catch (err) {
            fastify.log.error(err, `Failed to queue mailbox sync after sending email ${localEmailId}`);
          }

          try {
            const { queueUsageLimitCheck } = await import('../../billing/usage-limits');
            await queueUsageLimitCheck(tenantId, db);
          } catch (_err) {
            fastify.log.error(_err, `Failed to trigger usage check after sending MS email ${localEmailId}`);
          }

          return reply.jsendSuccess(
            answeredOriginal ? { ...finalEmail, answered_original: answeredOriginal } : finalEmail,
          );
        } catch (err) {
          fastify.log.error(err, `Failed to send email via Microsoft Graph for email ${localEmailId}`);
          // A definite refusal leaves the draft we created in the person's Outlook Drafts. When the
          // outcome is unknown it stays: Graph may have sent it, and then it is no longer a draft.
          if (client && msDraftId && !outcomeUnknown(err)) {
            await deleteGraphDraft(client, msDraftId, fastify.log);
          }
          return await answerUnsent(err, 'Your email could not be sent through Microsoft.');
        }
      } else if (sendMethod === 'google') {
        const oauthSvc = new GoogleOAuthService(db, {
          clientId: env.googleClientId ?? '',
          clientSecret: env.googleClientSecret ?? '',
          redirectUri: env.googleRedirectUri ?? `${env.apiUrl}/auth/google/callback`,
        });

        try {
          const accessToken = await oauthSvc.getValidToken(tenantId, campaignId);

          // A reply to a Gmail message: Gmail gives its thread (so the Sent copy lands in the same
          // conversation) and its References, which the sync does not store.
          let threadId: string | undefined;
          const gmailOriginalId = providerIdOf(replyOriginal, 'google');
          if (gmailOriginalId) {
            const info = await fetchGmailOriginal(accessToken, gmailOriginalId, fastify.log);
            threadId = info.threadId;
            const messageId = replyOriginal?.messageId ?? info.messageId;
            if (messageId) {
              const better = threadHeadersFor(messageId, info.references ?? replyOriginal?.references ?? []);
              if (better.references.join(' ') !== thread?.references.join(' ')) {
                thread = better;
                await rewriteStoredHeaders(db, fastify.log, tenantId, localEmailId, {
                  messageId: internetMessageId,
                  subject,
                  fromName,
                  fromEmail,
                  to: toList,
                  thread,
                });
              }
            }
          }

          const rawMessageBuffer = buildRawMime({
            fromName,
            fromEmail,
            to: toList,
            cc: ccList,
            bcc: bccList,
            subject,
            html,
            attachments: files.map((file) => ({
              filename: file.filename,
              content: file.buffer,
              contentType: file.mimetype,
            })),
            messageId: internetMessageId,
            thread,
          });

          // base64url is the unpadded URL-safe alphabet Gmail expects; encoding it directly
          // avoids materializing the padded base64 string plus three .replace() copies of the
          // whole message.
          const rawBase64Url = rawMessageBuffer.toString('base64url');

          sendRequested = true;
          const gmailRes = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              raw: rawBase64Url,
              ...(threadId ? { threadId } : {}),
            }),
            signal: AbortSignal.timeout(SEND_REQUEST_TIMEOUT_MS),
          });

          if (!gmailRes.ok) {
            const errText = await gmailRes.text();
            throw Object.assign(new Error(`Gmail API send failed: ${errText}`), { statusCode: gmailRes.status });
          }

          // Gmail accepted the email. An unreadable answer only costs us its ID.
          const gmailData = (await gmailRes.json().catch(() => ({}))) as { id?: string };
          const finalEmail = await recordAsSent(
            db,
            fastify.log,
            emailRow,
            gmailData.id ? `google:${gmailData.id}` : null,
          );
          const answeredOriginal = await markAnswered();

          try {
            await queueMailboxSync(db, 'google_sync', tenantId, campaignId, userId);
          } catch (err) {
            fastify.log.error(err, `Failed to queue mailbox sync after sending Google email ${localEmailId}`);
          }

          try {
            const { queueUsageLimitCheck } = await import('../../billing/usage-limits');
            await queueUsageLimitCheck(tenantId, db);
          } catch (_err) {
            fastify.log.error(_err, `Failed to trigger usage check after sending Google email ${localEmailId}`);
          }

          return reply.jsendSuccess(
            answeredOriginal ? { ...finalEmail, answered_original: answeredOriginal } : finalEmail,
          );
        } catch (err) {
          fastify.log.error(err, `Failed to send email via Google for email ${localEmailId}`);
          return await answerUnsent(err, 'Your email could not be sent through Google.');
        }
      }
    } catch (err) {
      fastify.log.error(err, `Unexpected error in send task for email ${localEmailId}`);
      await discardLocalEmail(db, storageService, fastify.log, tenantId, localEmailId);
      return reply.jsendError(
        requestFailureText(err, 'Your email could not be sent because of a problem on our side. Please try again.'),
        500,
      );
    }
  });

  // Save a draft. REST rather than tRPC for its size: a pasted picture travels inside the HTML, and
  // the server limits JSON bodies to 1 MiB. The checks are those of the tRPC procedure.
  fastify.post('/drafts', async (req: FastifyRequest, reply) => {
    const authResult = await authenticateRest(req, { requireWrite: true });
    if (!authResult.ok) return reply.status(authResult.status).send({ error: authResult.error });
    const { tenant_id, user_id, role, campaign_pin } = authResult.auth;
    if (await inboxLocked(tenant_id)) return reply.status(403).send({ error: planGateMessage('inbox') });

    const fields: Record<string, string> = {};
    for await (const part of req.parts({ limits: { files: 0, fieldSize: MAX_EMAIL_FIELD_BYTES } })) {
      if (part.type !== 'field') continue;
      if (part.valueTruncated) return messageTooLarge(reply);
      fields[part.fieldname] = String(part.value);
    }

    const parsed = SaveDraftObj.safeParse({
      campaignId: fields['campaignId'],
      id: fields['id'],
      to: parseJsonField(fields['to'], 'to'),
      cc: parseJsonField(fields['cc'], 'cc'),
      bcc: parseJsonField(fields['bcc'], 'bcc'),
      subject: fields['subject'],
      html: fields['html'],
      answering: parseJsonField(fields['answering'], 'answering'),
    });
    if (!parsed.success) {
      throw new BadRequestError(parsed.error.issues[0]?.message ?? 'We couldn’t read the draft. Try again.');
    }
    const draft = parsed.data;

    // §15 — the tRPC middleware applies this to every procedure; a REST route does it itself.
    if (!isPrivilegedRole(role) && draft.campaignId !== campaign_pin) {
      throw new ForbiddenError('You can only work in your assigned campaign.');
    }

    const content = {
      id: draft.id,
      to_list: draft.to,
      cc_list: draft.cc ?? [],
      bcc_list: draft.bcc ?? [],
      subject: draft.subject,
      body_html: draft.html,
      answering: draft.answering,
    };
    const saved = await emails.saveDraft(tenant_id, draft.campaignId, user_id, content, campaign_pin);
    return reply.jsendSuccess({ id: String(saved.id) });
  });

  // Download attachment by ID
  fastify.get<{ Params: { id: string; attachmentId: string }; Querystring: { st?: string } }>(
    '/:id/attachments/:attachmentId',
    async (req, reply) => {
      const { id, attachmentId } = req.params;

      const access = await authorizeAttachmentRead(req, id, req.query.st);
      if (!access.ok) return reply.status(access.status).send({ error: access.error });
      const { tenantId } = access;
      const db = BaseRepository.dbInstance;
      if (await inboxLocked(tenantId)) {
        return reply.status(403).send({ error: planGateMessage('inbox') });
      }

      const attachment = await db
        .selectFrom('email_attachments')
        .selectAll()
        .where('tenant_id', '=', tenantId)
        .where('id', '=', attachmentId)
        .where('email_id', '=', id)
        .executeTakeFirst();

      if (!attachment) {
        return reply.status(404).send({ error: 'We couldn’t find that attachment.' });
      }

      // Synced attachments are recorded without their payload; the first download fetches it.
      const materialized = await materializeAttachment(db, tenantId, attachment);
      if (materialized.status === 'forbidden') {
        return reply.status(403).send({
          error: 'Attachments on messages marked as spam cannot be downloaded.',
        });
      }
      if (materialized.status === 'unavailable') {
        return reply.status(404).send({ error: 'This attachment is no longer available from the mailbox.' });
      }
      if (materialized.status === 'too_large') {
        return reply.status(HTTP_PAYLOAD_TOO_LARGE).send({ error: ATTACHMENT_TOO_LARGE_MESSAGE });
      }

      const file = await db
        .selectFrom('files')
        .selectAll()
        .where('tenant_id', '=', tenantId)
        .where('id', '=', materialized.fileId)
        .executeTakeFirst();

      if (!file) {
        return reply.status(404).send({ error: 'We couldn’t find that file. It may have been deleted.' });
      }

      try {
        // Streamed, so a large file is never held whole in this process.
        const { stream, contentLength } = await storageService.downloadStream(file.storage_key);
        // The attachment row's own name and type. The `files` row is shared by every attachment
        // with the same bytes, so its name can be another email's — even another campaign's.
        reply.type(attachment.content_type || file.mime_type || 'application/octet-stream');
        reply.header('Content-Disposition', attachmentDisposition(attachment.filename || file.filename));
        reply.header('X-Content-Type-Options', 'nosniff');
        if (contentLength != null) reply.header('Content-Length', contentLength);
        return reply.send(stream);
      } catch (_err) {
        fastify.log.error(_err);
        return reply.status(500).send({ error: 'We couldn’t download the attachment. Try again.' });
      }
    },
  );

  // Serve inline attachment by CID
  fastify.get<{ Params: { id: string; cid: string }; Querystring: { st?: string } }>(
    '/:id/attachments/cid/:cid',
    async (req, reply) => {
      const { id, cid } = req.params;

      const access = await authorizeAttachmentRead(req, id, req.query.st, cid);
      if (!access.ok) return reply.status(access.status).send({ error: access.error });
      const { tenantId } = access;
      const db = BaseRepository.dbInstance;
      if (await inboxLocked(tenantId)) {
        return reply.status(403).send({ error: planGateMessage('inbox') });
      }

      const attachment = await db
        .selectFrom('email_attachments')
        .selectAll()
        .where('tenant_id', '=', tenantId)
        .where('email_id', '=', id)
        .where('cid', '=', cid)
        .where('is_inline', '=', true)
        .executeTakeFirst();

      if (!attachment) {
        return reply.status(404).send({ error: 'We couldn’t find that attachment.' });
      }

      // Inline images are materialized on first view, same as any other attachment — which is why
      // the ingester rewrites `cid:` to point here rather than embedding the bytes. In Spam the
      // rewrite never happens and this path refuses anyway.
      const materialized = await materializeAttachment(db, tenantId, attachment);
      if (materialized.status === 'too_large') {
        return reply.status(HTTP_PAYLOAD_TOO_LARGE).send({ error: ATTACHMENT_TOO_LARGE_MESSAGE });
      }
      if (materialized.status !== 'ok') {
        return reply.status(materialized.status === 'forbidden' ? 403 : 404).send({ error: 'Image not available' });
      }

      const file = await db
        .selectFrom('files')
        .selectAll()
        .where('tenant_id', '=', tenantId)
        .where('id', '=', materialized.fileId)
        .executeTakeFirst();

      if (!file) {
        return reply.status(404).send({ error: 'We couldn’t find that file. It may have been deleted.' });
      }

      try {
        // Streamed, so a large file is never held whole in this process.
        const { stream, contentLength } = await storageService.downloadStream(file.storage_key);
        // The sender chose this type. Only raster images render inline; anything else (HTML, SVG,
        // a script) would run on our origin, so it is served as a download instead.
        const inlineType = inlineImageType(attachment.content_type || file.mime_type);
        if (inlineType) {
          reply.type(inlineType);
        } else {
          reply.type('application/octet-stream');
          reply.header('Content-Disposition', attachmentDisposition(attachment.filename || file.filename));
        }
        reply.header('X-Content-Type-Options', 'nosniff');
        // Private: inline attachments are tenant-scoped and token-gated.
        reply.header('Cache-Control', 'private, max-age=31536000');
        if (contentLength != null) reply.header('Content-Length', contentLength);
        return reply.send(stream);
      } catch (_err) {
        fastify.log.error(_err);
        return reply.status(500).send({ error: 'We couldn’t load this image.' });
      }
    },
  );

  done();
};

export default emailsApiRoute;
