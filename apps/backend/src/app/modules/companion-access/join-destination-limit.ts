import { createHmac } from 'node:crypto';

import { env } from '../../../env';
import { checkDurableRateLimit } from '../../lib/durable-rate-limiter';

/**
 * Limits on how many verification codes one phone number or email address can be sent through
 * join codes (finding PUB-2).
 *
 * On the join path the caller is anonymous and types the destination, so the per-address and
 * per-join-code limits alone let one public poster send texts to any number, repeatedly. These
 * count per destination, across every workspace and join code: the cost and the nuisance land on
 * the number's owner, so using a second poster must not give a caller a fresh allowance.
 *
 * Counted on both sends that reach a typed destination: the join itself and "resend". Links that
 * staff send to a contact already on file are not counted here. They have their own limits, and
 * sharing this one would let a stranger with a poster block a volunteer's own link.
 */

/** The first code plus four resends. Room for a volunteer who mistypes or misses a text. */
const CODES_PER_HOUR = 5;
/** Without a daily limit the hourly one alone would still allow 120 messages a day. */
const CODES_PER_DAY = 10;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/**
 * The same text whether or not the contact belongs to a person in the database: the count depends
 * only on how many codes were requested, so refusing says nothing about who is on file.
 */
export const JOIN_DESTINATION_LIMIT_MESSAGE =
  'Too many codes have been requested for this contact. Try again later, or ask your organizer for help.';

/**
 * The limiter key for a destination. Keyed hash, not the contact itself: `rate_limits` rows reach
 * query logs and backups, and a plain hash of a phone number can be reversed by trying every
 * number. The part of an email after "+" is dropped because `ann+1@` and `ann+2@` usually deliver
 * to one inbox.
 */
export function joinDestinationKey(destination: string): string {
  const normalized = destination
    .trim()
    .toLowerCase()
    .replace(/^([^+@]+)\+[^@]*@/, '$1@');
  const digest = createHmac('sha256', env.sharedSecret)
    .update(`companion-join-destination:${normalized}`)
    .digest('hex');
  return `companionJoin:destination:${digest}`;
}

/**
 * Record one code about to be sent to `destination`, or throw `TooManyRequestsError`.
 *
 * @param destination an email address, or a phone number already in E.164 form
 */
export async function assertJoinDestinationAllowed(destination: string): Promise<void> {
  const key = joinDestinationKey(destination);
  await checkDurableRateLimit(`${key}:hour`, CODES_PER_HOUR, HOUR_MS, JOIN_DESTINATION_LIMIT_MESSAGE);
  await checkDurableRateLimit(`${key}:day`, CODES_PER_DAY, DAY_MS, JOIN_DESTINATION_LIMIT_MESSAGE);
}
