import { z } from 'zod';

import { idSchema } from './core.schema';

/**
 * Campaign join codes — the QR (and typeable) front door for volunteers who are not in
 * the database yet. See `companion-access.schema.ts` for the gate states a scan lands in.
 *
 * No `JoinCodeObj` read-shape: nothing validates a join code coming back off the wire,
 * so the read type is a hand-assembled row (below) rather than a third Zod object. See
 * the note in `pplcrm-schemas-validation` about incomplete triads.
 */

export const JOIN_CODE_STATUSES = ['active', 'revoked'] as const;
export type JoinCodeStatus = (typeof JOIN_CODE_STATUSES)[number];

/** Codes are 8 chars of a Crockford-style alphabet — no 0/O/1/I, because people type these. */
export const JOIN_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
export const JOIN_CODE_LENGTH = 8;

/** How many volunteers a new or rotated link accepts. Counts people who verified, not requests. */
export const JOIN_LINK_START_LIMIT = 200;
/** How much one press of the "allow more" button adds. */
export const JOIN_LINK_LIMIT_STEP = 100;
/** The most volunteers one link can ever accept. The database checks the same number. */
export const JOIN_LINK_MAX_LIMIT = 500;
/** Sign-up requests a link accepts for each allowed volunteer. Bounds the cost of the codes it sends. */
export const JOIN_LINK_REQUESTS_PER_VOLUNTEER = 3;
const WARN_PERCENT = 80;

export const AddJoinCodeObj = z.object({
  /** Null = the office context rather than a specific campaign (Campaigns §15). */
  campaign_id: idSchema.or(z.literal('')).nullable().optional(),
  /** Set = everyone who scans lands on this turf together; null = they pick their own. */
  turf_id: idSchema.or(z.literal('')).nullable().optional(),
  /** What the poster says ("Saturday launch — Maple"), for the admin's own list. */
  label: z.string().trim().max(120).nullable().optional(),
  expires_at: z.string().trim().max(40).nullable().optional(),
});

export const UpdateJoinCodeObj = z.object({
  label: z.string().trim().max(120).nullable().optional(),
  status: z.enum(JOIN_CODE_STATUSES).optional(),
  expires_at: z.string().trim().max(40).nullable().optional(),
});

/**
 * Raise a link's limit by one step. `current_limit` is the limit the admin saw, so a double click or
 * two admins at once raise it once. This is the only input that can change a limit.
 */
export const RaiseJoinCodeLimitObj = z.object({
  id: idSchema,
  current_limit: z.number().int().min(1).max(JOIN_LINK_MAX_LIMIT),
});

export type AddJoinCodeType = z.infer<typeof AddJoinCodeObj>;
export type UpdateJoinCodeType = z.infer<typeof UpdateJoinCodeObj>;
export type RaiseJoinCodeLimitType = z.infer<typeof RaiseJoinCodeLimitObj>;

/** One row of the admin's join-code list, with the counts that make it worth reading. */
export interface JoinCodeRow {
  id: string;
  code: string;
  label: string | null;
  campaign_id: string | null;
  campaign_name: string | null;
  turf_id: string | null;
  turf_name: string | null;
  status: JoinCodeStatus;
  expires_at: string | null;
  /** How many people may verify through this link. */
  max_uses: number;
  /** Sign-up requests, including repeats and people who never verified. */
  use_count: number;
  /** People who verified for the first time through this link. Compared with `max_uses`. */
  verified_count: number;
  /** People who verified and are waiting for an admin. */
  pending_count: number;
  created_at: string;
  /** The URL the QR encodes — built server-side so the companion origin is never guessed. */
  url: string;
}

/** A join code plus the QR bitmap for it. `matrix[row][col]` — true = dark module. */
export interface JoinCodeQr {
  code: string;
  url: string;
  matrix: boolean[][];
}

/**
 * "Send to my phone" — the result of texting yourself the organizer link for a code.
 *
 * `no_mobile` is not an error: an admin with no mobile on file did nothing wrong, and the
 * UI's job is to point at Personal settings rather than to show a red toast (§3, guide
 * don't error). Hence a discriminated result instead of a thrown `BadRequestError`.
 */
export interface JoinCodePhoneSendResult {
  status: 'sent' | 'no_mobile';
  /** Masked destination, so "sent" can name where it went without printing the number. */
  masked?: string;
}

type JoinLinkCounts = Pick<JoinCodeRow, 'max_uses' | 'use_count' | 'verified_count'>;

/**
 * - open: accepting people
 * - nearly_full: accepting people, at 80% of the limit or more
 * - full: every place is taken
 * - out_of_requests: places are left, but the link has sent all the codes its limit allows
 */
export type JoinLinkState = 'open' | 'nearly_full' | 'full' | 'out_of_requests';

/** The count at which the admins are told a link is nearly full. */
export function joinLinkWarnAt(limit: number): number {
  return Math.ceil((limit * WARN_PERCENT) / 100);
}

/** How many sign-up requests a link with this limit accepts in total. */
export function joinLinkRequestLimit(limit: number): number {
  return limit * JOIN_LINK_REQUESTS_PER_VOLUNTEER;
}

/** The limit after one press of the "allow more" button. */
export function raisedJoinLinkLimit(limit: number): number {
  return Math.min(limit + JOIN_LINK_LIMIT_STEP, JOIN_LINK_MAX_LIMIT);
}

export function joinLinkState(link: JoinLinkCounts): JoinLinkState {
  if (link.verified_count >= link.max_uses) return 'full';
  if (link.use_count >= joinLinkRequestLimit(link.max_uses)) return 'out_of_requests';
  return link.verified_count >= joinLinkWarnAt(link.max_uses) ? 'nearly_full' : 'open';
}

/** Whether someone new can still join with this link. */
export function joinLinkAccepts(link: JoinLinkCounts): boolean {
  const state = joinLinkState(link);
  return state === 'open' || state === 'nearly_full';
}

/** The links of one scope (a turf, or the whole campaign when null) that still work, newest first. */
export function activeJoinLinks<T extends Pick<JoinCodeRow, 'id' | 'turf_id' | 'status' | 'expires_at' | 'created_at'>>(
  rows: readonly T[],
  turfId: string | null,
  now: Date = new Date(),
): T[] {
  return rows
    .filter((r) => r.status === 'active' && (r.turf_id ?? null) === turfId)
    .filter((r) => !r.expires_at || new Date(r.expires_at) >= now)
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || Number(b.id) - Number(a.id));
}

/** The one link to print or copy for a scope: the newest that still accepts people, else the newest. */
export function pickJoinLink(
  rows: readonly JoinCodeRow[],
  turfId: string | null,
  now: Date = new Date(),
): JoinCodeRow | null {
  const links = activeJoinLinks(rows, turfId, now);
  return links.find(joinLinkAccepts) ?? links[0] ?? null;
}
