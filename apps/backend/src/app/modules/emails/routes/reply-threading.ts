import { z } from 'zod';
import type { FastifyBaseLogger } from 'fastify';
import type { Kysely } from 'kysely';

import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';

/**
 * Threading for replies sent from the shared inbox.
 *
 * The composer names the email it answers (`inReplyToEmailId`, plus `replyAll`). The send route
 * looks that email up in the send's own campaign and, when it is found, makes the outgoing message
 * join the original conversation:
 *  - Gmail: `In-Reply-To` / `References` headers on the raw MIME, and the original's `threadId`.
 *  - Graph: the draft is created with `createReply` / `createReplyAll` on the original, because
 *    Graph does not let a client set `In-Reply-To` itself.
 * Anything missing or out of scope sends the email without threading — never an error, so the
 * answer never tells the caller whether an email id exists in another campaign.
 */

/** Longest Message-ID accepted, well under the 998-character header line limit. */
const MAX_MESSAGE_ID_LENGTH = 900;

/** Most ids kept in References: the first (the conversation's root) and the most recent ones. */
const MAX_REFERENCES = 20;

/** Deadline for the Gmail lookup of the original's thread; threading is not worth a slow send. */
const GMAIL_LOOKUP_TIMEOUT_MS = 15_000;

/** A Gmail message id as Gmail issues it. */
const GMAIL_ID_PATTERN = /^[A-Za-z0-9_-]{1,200}$/;

/** What the composer asked for. */
export interface ReplyTarget {
  emailId: string;
  replyAll: boolean;
}

/** The original email, as far as threading needs it. */
export interface ReplyOriginal {
  /** `google:<id>` / `ms:<id>`, or null when no provider has claimed it. */
  providerMessageId: string | null;
  /** The original's own Message-ID, validated; null when it has none. */
  messageId: string | null;
  /** The original's References, validated and in order. */
  references: string[];
}

/** The two headers a reply carries. `references` is a list of Message-IDs, oldest first. */
export interface ThreadHeaders {
  inReplyTo: string;
  references: string[];
}

/** The reply target named by the multipart fields, or undefined when there is none or it is malformed. */
export function parseReplyTarget(fields: Record<string, string>): ReplyTarget | undefined {
  const id = fields['inReplyToEmailId'];
  if (!id || !/^\d{1,19}$/.test(id)) return undefined;
  return { emailId: id, replyAll: fields['replyAll'] === 'true' };
}

/**
 * A Message-ID that is safe to put in a header: angle brackets around text with no space, CR/LF or
 * further brackets. Provider data is not trusted to be well-formed.
 */
export function cleanMessageId(value: string | null | undefined): string | null {
  const v = (value ?? '').trim();
  if (v.length > MAX_MESSAGE_ID_LENGTH) return null;
  return /^<[^<>\s]+>$/.test(v) ? v : null;
}

/** Every valid Message-ID in a References (or In-Reply-To) header value, in order. */
export function parseReferenceList(value: string | null | undefined): string[] {
  const ids = (value ?? '').match(/<[^<>\s]+>/g) ?? [];
  return ids.map((id) => cleanMessageId(id)).filter((id): id is string => id !== null);
}

/** The References value stored in a `raw_headers` blob, unfolded; empty when there is none. */
export function referencesFromRawHeaders(raw: string | null | undefined): string[] {
  const match = /^References:[ \t]*(.*(?:\r?\n[ \t].*)*)/im.exec(raw ?? '');
  return match ? parseReferenceList(match[1]) : [];
}

/**
 * The headers of a reply to a message with this Message-ID and References: In-Reply-To names the
 * original, References is the original's References followed by the original. A long chain keeps
 * its first id (the conversation's root) and the most recent ones.
 */
export function threadHeadersFor(messageId: string, originalReferences: readonly string[]): ThreadHeaders {
  const chain = [...originalReferences.filter((id) => id !== messageId), messageId];
  const capped = chain.length > MAX_REFERENCES ? [chain[0] ?? messageId, ...chain.slice(-(MAX_REFERENCES - 1))] : chain;
  return { inReplyTo: messageId, references: capped };
}

/** The thread headers for a reply to `original`; undefined when the original has no usable Message-ID. */
export function threadHeadersOf(original: ReplyOriginal | undefined): ThreadHeaders | undefined {
  if (!original?.messageId) return undefined;
  return threadHeadersFor(original.messageId, original.references);
}

/** The `In-Reply-To` / `References` lines for a stored `raw_headers` blob (empty without threading). */
export function threadHeaderLines(thread: ThreadHeaders | undefined): string {
  if (!thread) return '';
  return `In-Reply-To: ${thread.inReplyTo}\r\nReferences: ${thread.references.join(' ')}\r\n`;
}

/**
 * The email being answered — only when it is in this tenant AND this send's campaign. Anything
 * else (another campaign's email, a missing id) is undefined, the same answer, so nothing leaks.
 */
export async function loadReplyOriginal(
  db: Kysely<Models>,
  tenantId: string,
  campaignId: string,
  emailId: string,
): Promise<ReplyOriginal | undefined> {
  const row = await db
    .selectFrom('emails')
    .leftJoin('email_headers', (join) =>
      join.onRef('email_headers.email_id', '=', 'emails.id').on('email_headers.tenant_id', '=', tenantId),
    )
    .select([
      'emails.provider_message_id as provider_message_id',
      'emails.preview as legacy_provider_id',
      'email_headers.internet_message_id as internet_message_id',
      'email_headers.raw_headers as raw_headers',
    ])
    .where('emails.tenant_id', '=', tenantId)
    .where('emails.campaign_id', '=', campaignId)
    .where('emails.id', '=', emailId)
    .executeTakeFirst();
  if (!row) return undefined;
  const providerId = row.provider_message_id ?? row.legacy_provider_id;
  return {
    providerMessageId: providerId && /^(google|ms):/.test(providerId) ? providerId : null,
    messageId: cleanMessageId(row.internet_message_id),
    references: referencesFromRawHeaders(row.raw_headers),
  };
}

/** The provider-side id of the original when it came from that provider, else null. */
export function providerIdOf(original: ReplyOriginal | undefined, provider: 'google' | 'ms'): string | null {
  const prefix = `${provider}:`;
  const id = original?.providerMessageId;
  if (!id?.startsWith(prefix)) return null;
  const rest = id.slice(prefix.length);
  return rest.length > 0 ? rest : null;
}

const gmailMetadataSchema = z.object({
  threadId: z.string().optional(),
  payload: z
    .object({
      headers: z.array(z.object({ name: z.string(), value: z.string() })).optional(),
    })
    .optional(),
});

/** What Gmail says about the original: its thread, and its own Message-ID and References. */
export interface GmailOriginalInfo {
  threadId?: string;
  messageId?: string;
  references?: string[];
}

/**
 * Asks Gmail for the original's thread id and its Message-ID / References headers (the sync does
 * not store References). Any failure answers `{}`: the reply then goes out with what we stored.
 */
export async function fetchGmailOriginal(
  accessToken: string,
  gmailId: string,
  log: FastifyBaseLogger,
): Promise<GmailOriginalInfo> {
  if (!GMAIL_ID_PATTERN.test(gmailId)) return {};
  try {
    const url =
      `https://gmail.googleapis.com/gmail/v1/users/me/messages/${gmailId}` +
      '?format=metadata&metadataHeaders=Message-ID&metadataHeaders=References';
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(GMAIL_LOOKUP_TIMEOUT_MS),
    });
    if (!res.ok) {
      log.warn(`Gmail lookup of the replied-to message answered ${res.status}; sending without its thread`);
      return {};
    }
    const parsed = gmailMetadataSchema.safeParse(await res.json());
    if (!parsed.success) return {};
    const headers = parsed.data.payload?.headers ?? [];
    const header = (name: string) => headers.find((h) => h.name.toLowerCase() === name)?.value;
    const threadId = parsed.data.threadId;
    const messageId = cleanMessageId(header('message-id'));
    const references = header('references');
    return {
      ...(threadId && GMAIL_ID_PATTERN.test(threadId) ? { threadId } : {}),
      ...(messageId ? { messageId } : {}),
      ...(references !== undefined ? { references: parseReferenceList(references) } : {}),
    };
  } catch (err) {
    log.warn(err, 'Gmail lookup of the replied-to message failed; sending without its thread');
    return {};
  }
}
