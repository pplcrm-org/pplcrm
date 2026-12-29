import { z } from 'zod';

import { idSchema } from './core.schema';
import type { FormField } from './web-forms.schema';
import {
  FORM_SUBMISSION_MAX_FIELDS,
  FORM_SUBMISSION_MAX_KEY_LENGTH,
  FORM_SUBMISSION_MAX_VALUE_LENGTH,
} from './web-forms.schema';

/**
 * Sign-up sheet mode: a volunteer's tablet at a stall takes entries for one published form, also with
 * no connection, and uploads them later. Staff make a "stall link" for the form in the CRM.
 */

/** Entries in one upload request. A tablet with 100 waiting entries sends them in four requests. */
export const STALL_ENTRIES_MAX_PER_BATCH = 25;
/**
 * Entries one tablet (device session) may upload in an hour. Entries are counted, not requests: a
 * tablet with a connection sends one request for each entry.
 */
export const STALL_ENTRIES_PER_DEVICE_PER_HOUR = 1000;
/** Entries all tablets of one link may upload in a day. */
export const STALL_ENTRIES_PER_LINK_PER_DAY = 10_000;
/**
 * Days after a link is turned off, or after a volunteer's access ends, in which the tablet may still
 * hand over what it holds. After that the server refuses and the tablet keeps the entries.
 */
export const STALL_GRACE_DAYS = 7;
/** A tablet's clock may be this far ahead before the server uses its own time for an entry. */
export const STALL_CLOCK_AHEAD_MS = 5 * 60 * 1000;
/** The oldest time an entry may claim. Older than any tablet can hold one: sessions last 30 days. */
export const STALL_ENTRY_MAX_AGE_DAYS = 45;
export const STALL_PIN_LENGTH = 4;

export const StallEntryObj = z.object({
  /** Made on the tablet when the person submits. The same id on a later upload is the same entry. */
  op_id: z.string().min(8).max(100),
  /** The tablet's clock when the person pressed submit. */
  submitted_at: z.string().datetime(),
  answers: z
    .record(
      z.string().trim().min(1).max(FORM_SUBMISSION_MAX_KEY_LENGTH),
      z.string().max(FORM_SUBMISSION_MAX_VALUE_LENGTH),
    )
    .refine((answers) => Object.keys(answers).length <= FORM_SUBMISSION_MAX_FIELDS),
});
export type StallEntryType = z.infer<typeof StallEntryObj>;

export const StallUploadObj = z.object({
  /** Entries still on the tablet after this request's entries, so staff can see what is outstanding. */
  waiting: z.number().int().min(0).max(100_000),
  entries: z.array(StallEntryObj).max(STALL_ENTRIES_MAX_PER_BATCH),
});
export type StallUploadType = z.infer<typeof StallUploadObj>;

/**
 * What an upload request must be before any single entry is looked at. The server then checks each
 * entry by itself against `StallEntryObj` and answers one that fails as `refused`, so one entry with
 * an answer that is too long does not hold back the others, or every later upload of that tablet. An
 * entry without a usable `op_id` cannot be answered by id, so that alone refuses the request.
 */
export const StallUploadEnvelopeObj = z.object({
  waiting: StallUploadObj.shape.waiting,
  entries: z.array(z.looseObject({ op_id: StallEntryObj.shape.op_id })).max(STALL_ENTRIES_MAX_PER_BATCH),
});
export type StallUploadEnvelopeType = z.infer<typeof StallUploadEnvelopeObj>;

/**
 * What became of one uploaded entry.
 * - `accepted`: it is a form response now. `duplicate`: it already was. `review`: staff must look at
 *   it. In all three the server has it and the tablet deletes its copy.
 * - `retry`: nothing was saved; send it again later.
 * - `refused`: the server will not take it, now or as it is. The tablet keeps it and tells the
 *   volunteer. `reason` says why when the entry itself is at fault.
 */
export const STALL_ACK_STATUSES = ['accepted', 'duplicate', 'review', 'retry', 'refused'] as const;
export type StallAckStatus = (typeof STALL_ACK_STATUSES)[number];
export interface StallAck {
  op_id: string;
  status: StallAckStatus;
  /** Only with `refused`, and only when the entry itself cannot be taken (an answer is too long). */
  reason?: string;
}

/** `closed`: the link takes no new entries (turned off, or its form is no longer published). */
export type StallLinkState = 'open' | 'closed';

export interface StallUploadResult {
  acks: StallAck[];
  link: StallLinkState;
}

/** What the tablet needs to show the form. Kept on the tablet so the form opens with no connection. */
export interface StallConfig {
  link: StallLinkState;
  org_name: string;
  form: {
    name: string;
    description: string | null;
    submit_label: string | null;
    thanks_title: string | null;
    thanks_body: string | null;
    fields: FormField[];
  } | null;
}

// ---- staff side (tRPC) ------------------------------------------------------------------------

export const AddStallLinkObj = z.object({
  form_id: z.string().uuid(),
  /** For the staff list only, e.g. "Saturday market". */
  label: z.string().trim().max(120).nullable().optional(),
});
export type AddStallLinkType = z.infer<typeof AddStallLinkObj>;

export interface StallLinkRow {
  id: string;
  form_id: string;
  label: string | null;
  code: string;
  url: string;
  created_at: string;
  revoked_at: string | null;
  /** Entries the tablets of this link last said they still hold. */
  waiting: number;
  /** When a tablet of this link last reported. Null when none has. */
  last_reported_at: string | null;
  /** Entries of this link that staff have not decided on. */
  pending_review: number;
}

export const STALL_REVIEW_REASONS = ['rejected', 'access_ended', 'link_revoked'] as const;
export type StallReviewReason = (typeof STALL_REVIEW_REASONS)[number];

export interface StallReviewRow {
  id: string;
  stall_link_id: string;
  link_label: string | null;
  answers: Record<string, string>;
  submitted_at: string;
  reason_code: StallReviewReason;
  reason: string;
  volunteer_name: string | null;
  created_at: string;
}

export const AcceptStallReviewObj = z.object({
  id: idSchema,
  /** The answers as staff corrected them. */
  answers: StallEntryObj.shape.answers,
});
export type AcceptStallReviewType = z.infer<typeof AcceptStallReviewObj>;
