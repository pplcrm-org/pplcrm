import { createHmac, timingSafeEqual } from 'node:crypto';

import type { CompanionVerifyChannel } from '../../../../../../libs/common/src';
import { env } from '../../../env';
import { generateToken } from '../../lib/token-hash';

/**
 * The one-shot claim `joinStart` hands to somebody who scanned a join code.
 *
 * A claim is a random token plus a keyed hash of the one contact that person typed. The hash is
 * what lets a "resend" be limited to that contact: the joiner is anonymous and may have been
 * matched to a person already in the CRM, so sending to any other contact on file would reveal
 * that the person exists and message somebody who asked for nothing.
 *
 * The typed contact is carried by the claim, not stored, and the holder cannot change it: only the
 * hash of the WHOLE claim is in the database, so an altered claim matches no volunteer. The hash is
 * keyed with the application secret and is made only from what the holder typed, so it tells them
 * nothing about who is on file.
 */
const SEPARATOR = '.';

function contactTag(channel: CompanionVerifyChannel, destination: string): string {
  return createHmac('sha256', env.sharedSecret)
    .update(`companion-join-contact:${channel}:${destination}`)
    .digest('hex');
}

/** @param destination a trimmed, lower-case email address, or a phone number in E.164 form */
export function mintJoinClaim(channel: CompanionVerifyChannel, destination: string): string {
  return `${generateToken()}${SEPARATOR}${contactTag(channel, destination)}`;
}

/**
 * Whether `destination` is the contact that was typed when this claim was minted. False for a claim
 * in the older form, which carried no contact.
 */
export function joinClaimCovers(claim: string, channel: CompanionVerifyChannel, destination: string): boolean {
  const carried = Buffer.from(claim.slice(claim.indexOf(SEPARATOR) + 1), 'utf8');
  const expected = Buffer.from(contactTag(channel, destination), 'utf8');
  return carried.length === expected.length && timingSafeEqual(carried, expected);
}
