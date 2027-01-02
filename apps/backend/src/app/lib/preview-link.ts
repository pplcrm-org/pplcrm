import { createHash, randomBytes, timingSafeEqual } from 'crypto';

import { PREVIEW_LINK_PARAM } from '@common';

/*
 * The word of a private preview link: `https://<address>/<page>?preview=<word>` shows a website or a
 * form that is not published to whoever holds the link. The word is stored on the row
 * (`preview_token`); clearing it turns the link off.
 */

/** 24 random bytes: 32 characters in the link, far too many to guess. */
const PREVIEW_TOKEN_BYTES = 24;
/** Longer than any word the server makes; a longer one is not looked up. */
const MAX_TOKEN_LENGTH = 128;

export function newPreviewToken(): string {
  return randomBytes(PREVIEW_TOKEN_BYTES).toString('base64url');
}

const digest = (value: string): Buffer => createHash('sha256').update(value).digest();

/** Compared as equal-length digests, so the time it takes says nothing about the stored word. */
export function samePreviewToken(sent: string, stored: string): boolean {
  return timingSafeEqual(digest(sent), digest(stored));
}

/** The word a request carries (`?preview=`), or null when it carries none. */
export function previewTokenOf(query: unknown): string | null {
  if (typeof query !== 'object' || query === null) return null;
  const value: unknown = Reflect.get(query, PREVIEW_LINK_PARAM);
  return typeof value === 'string' && value !== '' && value.length <= MAX_TOKEN_LENGTH ? value : null;
}
