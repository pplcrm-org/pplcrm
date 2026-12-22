import '@fastify/cookie'; // FastifyReply.setCookie/clearCookie + FastifyRequest.cookies augmentation
import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';

import { env } from '../../env';

// OAuth `state` must be unforgeable: it is the ONLY thing that binds the
// mailbox being connected to a specific (userId, tenantId). If it is not
// authenticated, an attacker can craft an authorization URL whose state points
// at their own account, trick a victim into authorizing, and have the victim's
// mailbox tokens stored under the attacker's user — a full account takeover.
// We therefore HMAC-sign the state with the server secret and give it a short
// TTL so a leaked/observed value cannot be replayed indefinitely.
//
// A signature alone is not enough: an Admin can start a connection in their own workspace and send
// the resulting consent link to someone else. The state would be genuine, and the other person's
// mailbox would be stored in the Admin's workspace. So the state also carries a random nonce that is
// set as an HttpOnly cookie in the browser that asked for the consent link, and the callback accepts
// the state only when that same browser presents the same nonce. The callback clears the cookie,
// so the same browser cannot use a state twice either.

const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MS_PER_SECOND = 1000;
const NONCE_BYTES = 32;

/** The mailbox providers that use this state. Each has its own cookie so two flows do not collide. */
export type OAuthProvider = 'google' | 'ms';

export const OAUTH_NONCE_COOKIE: Readonly<Record<OAuthProvider, string>> = {
  google: 'pc_oauth_google',
  ms: 'pc_oauth_ms',
};

/**
 * The fixed error codes a mailbox callback may put in `google_error` / `ms_error`. The settings
 * screens show a fixed message for each one; no provider or internal text is ever put in the URL.
 */
export const OAUTH_CALLBACK_ERROR = {
  accessDenied: 'access_denied',
  providerError: 'provider_error',
  missingCode: 'missing_code',
  invalidState: 'invalid_state',
  connectionFailed: 'connection_failed',
} as const;

/** Map the `error` query value a provider sends to one of {@link OAUTH_CALLBACK_ERROR}. */
export function providerErrorCode(error: string): string {
  return error === 'access_denied' ? OAUTH_CALLBACK_ERROR.accessDenied : OAUTH_CALLBACK_ERROR.providerError;
}

export interface OAuthStatePayload {
  userId: string;
  tenantId: string;
  /** The campaign context (§15) the mailbox is being connected under. */
  campaignId: string;
  returnTo?: string;
  /** Random value also stored in the starting browser's cookie; see {@link verifyOAuthNonce}. */
  nonce: string;
}

interface SignedStateBody extends OAuthStatePayload {
  iat: number;
}

function sign(data: string): string {
  return createHmac('sha256', env.sharedSecret).update(data).digest('base64url');
}

/** Produce a signed, tamper-proof state string for an OAuth authorization URL. */
export function encodeOAuthState(payload: OAuthStatePayload): string {
  const body: SignedStateBody = { ...payload, iat: Date.now() };
  const data = Buffer.from(JSON.stringify(body)).toString('base64url');
  return `${data}.${sign(data)}`;
}

/**
 * Verify and decode a state string returned to an OAuth callback.
 * Returns `null` if the signature is missing/invalid, the payload is malformed,
 * or the state has expired — callers MUST treat null as an invalid request.
 * A non-null result still has to pass {@link verifyOAuthNonce} before it is trusted.
 */
export function decodeOAuthState(raw: string | undefined | null): OAuthStatePayload | null {
  if (!raw || typeof raw !== 'string') return null;

  const dot = raw.lastIndexOf('.');
  if (dot <= 0) return null;

  const data = raw.slice(0, dot);
  const providedSig = raw.slice(dot + 1);
  const expectedSig = sign(data);

  const a = Buffer.from(providedSig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  let parsed: SignedStateBody;
  try {
    parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
  } catch {
    return null;
  }

  if (!parsed || typeof parsed.iat !== 'number') return null;
  if (Date.now() - parsed.iat > STATE_TTL_MS) return null;
  if (!parsed.userId || !parsed.tenantId || !parsed.campaignId) return null;
  if (typeof parsed.nonce !== 'string' || !parsed.nonce) return null;

  return {
    userId: parsed.userId,
    tenantId: parsed.tenantId,
    campaignId: parsed.campaignId,
    returnTo: parsed.returnTo,
    nonce: parsed.nonce,
  };
}

/**
 * Path the nonce cookie is scoped to: the callback's own path, so the browser sends the cookie only
 * to the callback. The callback's host is the API host, and the cookie has no Domain attribute, so
 * it stays on that host.
 */
function cookieOptions(callbackUrl: string): { path: string; secure: boolean } {
  let path = '/';
  try {
    path = new URL(callbackUrl).pathname || '/';
  } catch {
    // A malformed redirect URI fails the provider's own check long before this matters.
  }
  return { path, secure: callbackUrl.startsWith('https://') };
}

/**
 * Create the state for a new consent link and set its nonce cookie on `reply`, the response to the
 * browser that asked for the link. `callbackUrl` is the provider redirect URI.
 *
 * The cookie is SameSite=Lax: the provider sends the browser back to the callback with a top-level
 * GET, which carries Lax cookies. The SPA fetches the consent link with `credentials: 'include'`
 * from a same-site origin (app. and api. share the registrable domain), so the browser stores it.
 */
export function startOAuthState(
  reply: FastifyReply,
  provider: OAuthProvider,
  callbackUrl: string,
  payload: Omit<OAuthStatePayload, 'nonce'>,
): string {
  const nonce = randomBytes(NONCE_BYTES).toString('base64url');
  const { path, secure } = cookieOptions(callbackUrl);
  reply.setCookie(OAUTH_NONCE_COOKIE[provider], nonce, {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path,
    maxAge: STATE_TTL_MS / MS_PER_SECOND,
  });
  return encodeOAuthState({ ...payload, nonce });
}

/**
 * Whether the browser that reached the callback is the one that started this flow: its nonce cookie
 * must equal the nonce in the signed state. Always clears the cookie, so each state is accepted at
 * most once by that browser.
 */
export function verifyOAuthNonce(
  req: FastifyRequest,
  reply: FastifyReply,
  provider: OAuthProvider,
  callbackUrl: string,
  state: OAuthStatePayload,
): boolean {
  const name = OAUTH_NONCE_COOKIE[provider];
  const cookieNonce = req.cookies?.[name];
  clearOAuthNonce(reply, provider, callbackUrl);
  if (!cookieNonce) return false;
  const a = Buffer.from(cookieNonce);
  const b = Buffer.from(state.nonce);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Remove the nonce cookie (every callback outcome ends the flow it belonged to). */
export function clearOAuthNonce(reply: FastifyReply, provider: OAuthProvider, callbackUrl: string): void {
  const { path, secure } = cookieOptions(callbackUrl);
  reply.clearCookie(OAUTH_NONCE_COOKIE[provider], { path, secure, httpOnly: true, sameSite: 'lax' });
}
