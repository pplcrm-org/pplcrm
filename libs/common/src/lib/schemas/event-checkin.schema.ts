import { z } from 'zod';

import { PERSON_NAME_MAX_LENGTH, PHONE_MAX_LENGTH, emailSchema, idSchema } from './core.schema';

/**
 * Event check-in in the volunteer companion: what staff see of an event's check-in link, the guest
 * list a door volunteer's phone holds, and the changes the phone sends back.
 *
 * The guest list carries names, ticket types and whether each guest has arrived. It never carries an
 * email address, a phone number, an address, donations or notes.
 */

/** A check-in link stops working this long after its event's end time. */
export const CHECKIN_LINK_GRACE_HOURS = 12;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/**
 * How long after the link has ended the server still takes a check-in that the phone recorded
 * before the end, for a phone that had no signal at the venue.
 */
export const CHECKIN_LATE_SYNC_DAYS = 7;

/** Most changes the server accepts in one request. The phone sends no more than this at once. */
export const CHECKIN_OPS_MAX_PER_BATCH = 100;

/** The moment a check-in link of an event with this end time stops working. */
export function checkinLinkEndsAt(eventEnd: Date | string): Date {
  return new Date(new Date(eventEnd).getTime() + CHECKIN_LINK_GRACE_HOURS * HOUR_MS);
}

/** The last moment the server takes a change that was recorded before the link ended. */
export function checkinLateSyncEndsAt(eventEnd: Date | string): Date {
  return new Date(checkinLinkEndsAt(eventEnd).getTime() + CHECKIN_LATE_SYNC_DAYS * DAY_MS);
}

/** Input of the staff procedures: which event's link. */
export const EventCheckinLinkInputObj = z.object({ event_id: idSchema });

/** An event's check-in link as the event page shows it. */
export interface EventCheckinLink {
  id: string;
  code: string;
  /** The address a door volunteer opens. Built on the server. */
  url: string;
  /** The QR code of `url` as a grid of dark and light squares. */
  matrix: boolean[][];
  created_at: string;
  /** When the link stops working: 12 hours after the event ends. */
  ends_at: string;
  /** True once `ends_at` has passed. */
  ended: boolean;
  /** People who signed up through this link and wait for an admin's approval. */
  pending_count: number;
}

export const CheckinCheckInObj = z.object({
  registration_id: idSchema,
  /** The volunteer answered "Check in anyway?" for a guest who had cancelled and has no seat. */
  over_capacity: z.boolean().optional(),
});

export const CheckinUndoObj = z.object({ registration_id: idSchema });

/** A guest who is not on the list. The name is required; one contact may be added. */
export const CheckinWalkInObj = z.object({
  first_name: z.string().trim().min(1, 'Enter a first name.').max(PERSON_NAME_MAX_LENGTH),
  last_name: z.string().trim().max(PERSON_NAME_MAX_LENGTH).nullable().optional(),
  email: emailSchema.or(z.literal('')).nullable().optional(),
  mobile: z.string().trim().max(PHONE_MAX_LENGTH).nullable().optional(),
  ticket_type_id: idSchema.nullable().optional(),
});

const checkinOpBase = {
  /** Made on the phone. The server applies each `op_id` once, however often it is sent. */
  op_id: z.string().min(8).max(100),
  /** When the volunteer tapped, by the phone's clock. Kept as the check-in time. */
  recorded_at: z.string().datetime().nullable().optional(),
};

export const CheckinOpObj = z.discriminatedUnion('type', [
  z.object({ ...checkinOpBase, type: z.literal('check_in'), payload: CheckinCheckInObj }),
  z.object({ ...checkinOpBase, type: z.literal('undo_check_in'), payload: CheckinUndoObj }),
  z.object({ ...checkinOpBase, type: z.literal('walk_in'), payload: CheckinWalkInObj }),
]);

/**
 * What a results request must be before any single change is looked at. Each change is then checked
 * by itself, so one that is refused does not hold back the others in the same request.
 */
export const CheckinResultsEnvelopeObj = z.object({
  ops: z
    .array(z.looseObject({ op_id: checkinOpBase.op_id }))
    .min(1)
    .max(CHECKIN_OPS_MAX_PER_BATCH),
});

export type CheckinOpType = z.infer<typeof CheckinOpObj>;
export type CheckinWalkInType = z.infer<typeof CheckinWalkInObj>;

export const CHECKIN_GUEST_STATUSES = ['registered', 'attended', 'no_show', 'cancelled'] as const;
export type CheckinGuestStatus = (typeof CHECKIN_GUEST_STATUSES)[number];

/** Who had already checked a guest in when this phone's check-in arrived. */
const CheckinAlreadyObj = z.object({
  at: z.string(),
  /** The door volunteer's name; null when staff checked the guest in. */
  by: z.string().nullable(),
});

/**
 * What a change hands back to the phone. Stored with the `op_id`, so a request that is sent again
 * gets the same answer.
 */
export const CheckinOpResultObj = z.object({
  /** The guest the change was about. For a walk-in: the new guest, in place of the phone's own id. */
  registration_id: idSchema.optional(),
  /** Set when the guest had been checked in before this change arrived. Nothing was written. */
  already: CheckinAlreadyObj.optional(),
  /** The change was taken, with something the volunteer should know. */
  warning: z.string().optional(),
});
export type CheckinOpResultType = z.infer<typeof CheckinOpResultObj>;

/** Why a change was refused, where the phone does something about it. */
export type CheckinRefusal = 'event_full' | 'ticket_sold_out';

/** The server's answer to one change. `duplicate` means it was applied by an earlier request. */
export interface CheckinOpAck extends CheckinOpResultType {
  op_id: string;
  status: 'applied' | 'duplicate' | 'rejected';
  error?: string;
  refusal?: CheckinRefusal;
}

export interface CheckinResultsResponse {
  acks: CheckinOpAck[];
}

export interface CheckinTicketType {
  id: string;
  name: string;
  /** Null = no limit. */
  capacity: number | null;
}

export interface CheckinGuest {
  registration_id: string;
  first_name: string;
  last_name: string;
  ticket_type_id: string | null;
  status: CheckinGuestStatus;
  checked_in_at: string | null;
  /** The door volunteer who checked the guest in; null when staff did, or nobody yet. */
  checked_in_by: string | null;
  /** This volunteer checked the guest in, on this phone or another. Only they can undo it. */
  by_you: boolean;
}

/** Response of GET /api/checkin/:code. */
export interface CheckinPayload {
  event: {
    id: string;
    name: string;
    start_time: string;
    end_time: string;
    location: string | null;
    /** Null = no limit. */
    capacity: number | null;
  };
  ticket_types: CheckinTicketType[];
  guests: CheckinGuest[];
  volunteer_id: string;
  volunteer_name: string;
  /** When the link stops working. The phone deletes its copy of the guest list then. */
  ends_at: string;
}
