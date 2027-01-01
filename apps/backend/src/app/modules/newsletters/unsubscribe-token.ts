import { createHmac, timingSafeEqual } from 'crypto';

import { env } from '../../../env';
import { publicApiUrl } from '../../lib/public-tenant';

// Every newsletter and automation email carries its own unsubscribe link for each recipient.
// The link must be unforgeable (it ends consent for a specific person)
// and must keep working indefinitely — an email can sit in an inbox for months — so unlike
// oauth-state tokens (lib/oauth-state.ts, same HMAC shape) it deliberately has NO TTL.
// Compromise requires the server secret; the token grants nothing but "unsubscribe me".

export interface UnsubscribeTokenPayload {
  tenantId: string;
  personId: string;
  email: string;
  /**
   * The newsletter whose email carried the link, so that its report can count the unsubscribe. Absent
   * for an automation email. It does not limit the opt-out: every link stops all email of the
   * organization. Newsletter links made before that rule hold a `campaignId` instead, which is ignored.
   */
  newsletterId?: string;
}

function sign(data: string): string {
  return createHmac('sha256', env.sharedSecret).update(`unsubscribe:${data}`).digest('base64url');
}

/**
 * The link that ends all newsletters and automation emails of one organization for one recipient. It
 * is under the organization's own address (`<slug>.pplforms.com`) when `tenantSlug` is given. The
 * token names the workspace, so a link made under an earlier address keeps working.
 */
export function unsubscribeUrlFor(payload: UnsubscribeTokenPayload, tenantSlug: string | null): string {
  return publicApiUrl(tenantSlug, `/api/unsubscribe/${encodeUnsubscribeToken(payload)}`);
}

/** In place of a token in a test email, which has no recipient to unsubscribe. */
export const TEST_UNSUBSCRIBE_TOKEN = 'test';

/** The link in a test email. It opens a page that says so, and unsubscribes nobody. */
export function testUnsubscribeUrl(tenantSlug: string | null): string {
  return publicApiUrl(tenantSlug, `/api/unsubscribe/${TEST_UNSUBSCRIBE_TOKEN}`);
}

/** Produce the signed token in one recipient's unsubscribe link. */
export function encodeUnsubscribeToken(payload: UnsubscribeTokenPayload): string {
  const data = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${data}.${sign(data)}`;
}

/** Verify and decode an unsubscribe token. Null on any tamper/malformation — callers MUST 404. */
export function decodeUnsubscribeToken(raw: string | undefined | null): UnsubscribeTokenPayload | null {
  if (!raw || typeof raw !== 'string' || raw.length > 2048) return null;

  const dot = raw.lastIndexOf('.');
  if (dot <= 0) return null;

  const data = raw.slice(0, dot);
  const providedSig = raw.slice(dot + 1);
  const expectedSig = sign(data);

  const a = Buffer.from(providedSig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  let parsed: UnsubscribeTokenPayload;
  try {
    parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  if (!parsed.tenantId || !parsed.personId || !parsed.email) return null;

  return {
    tenantId: String(parsed.tenantId),
    personId: String(parsed.personId),
    email: String(parsed.email),
    ...(parsed.newsletterId ? { newsletterId: String(parsed.newsletterId) } : {}),
  };
}
