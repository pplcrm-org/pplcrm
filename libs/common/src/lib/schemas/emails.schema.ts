import { z } from 'zod';
import { ALL_FOLDERS, isRegularFolderId, isSpecialFolderId } from '../emails';
import { MAX_SEARCH_LENGTH, idSchema } from './core.schema';

/**
 * The six storable folder ids (Sent/Spam/Trash/Drafts/Outbox/Inbox). The only
 * valid write targets for emails.folder_id — enforced here at the tRPC
 * boundary and by the chk_emails_folder_id CHECK constraint in the DB (there
 * is no email_folders table; folders are code-defined in EMAIL_FOLDERS).
 */
export const regularFolderIdSchema = z.string().refine(isRegularFolderId, 'Unknown folder');

/**
 * The folders a person can file an email into by hand: Inbox, Spam and Trash. Drafts, Outbox and
 * Sent hold only mail the CRM itself writes there (unsent drafts live in email_drafts, not
 * emails), so an email moved into one of them would sit where no view lists it.
 */
export const MOVABLE_FOLDER_IDS = [ALL_FOLDERS.INBOX, ALL_FOLDERS.SPAM, ALL_FOLDERS.TRASH] as const;

/** One of MOVABLE_FOLDER_IDS. */
export type MovableFolderId = (typeof MOVABLE_FOLDER_IDS)[number];

export const movableFolderIdSchema = z.enum(MOVABLE_FOLDER_IDS, { message: 'Mail cannot be moved to that folder' });

/** Inbox list order by date sent. Omitted means newest first. */
export const inboxSortSchema = z.enum(['newest', 'oldest']);

/** What the person typed in the inbox search box. Empty text, or only spaces, means no search. */
export const inboxSearchSchema = z
  .string()
  .trim()
  .max(MAX_SEARCH_LENGTH, `Search for at most ${MAX_SEARCH_LENGTH} characters.`);

/** Most addresses on one line (To, Cc or Bcc) of a draft. */
export const MAX_DRAFT_RECIPIENTS = 100;

/** Longest subject of an email or a draft: the limit of one header line (RFC 5322). */
export const MAX_EMAIL_SUBJECT_LENGTH = 998;

/**
 * Largest single text field of a send or a draft, in bytes. Pictures pasted into the message travel
 * inside its HTML, so a body is often several megabytes. One limit for both, so that a message which
 * can be sent can also be saved.
 */
export const MAX_EMAIL_FIELD_BYTES = 10 * 1024 * 1024;

/** Any folder id, including the virtual query-filter folders — valid for reads. */
export const folderIdSchema = z.string().refine((v) => isRegularFolderId(v) || isSpecialFolderId(v), 'Unknown folder');

export const EmailCommentObj = z.object({
  id: z.string(),
  email_id: z.string(),
  author_id: z.string(),
  comment: z.string(),
  created_at: z.date(),
});

/**
 * How a compose answers an earlier email: Reply, Reply all or Forward. Kept on a saved draft
 * (`email_drafts.meta.answering`) so a draft reopened later still threads and marks the original.
 */
export const ANSWER_KINDS = ['reply', 'reply-all', 'forward'] as const;
export type AnswerKind = (typeof ANSWER_KINDS)[number];

export const EmailAnswerLinkObj = z.object({
  emailId: z.string().regex(/^\d{1,19}$/, 'Invalid email id'),
  kind: z.enum(ANSWER_KINDS),
});
export type EmailAnswerLink = z.infer<typeof EmailAnswerLinkObj>;

/** An entry may be unfinished ("Jane"): a draft keeps what was typed, and only sending needs real addresses. */
const draftAddresses = (label: string) =>
  z
    .array(z.string().trim().min(1, `Empty ${label} address`).max(320, 'Email is too long'))
    .max(MAX_DRAFT_RECIPIENTS, `Too many ${label === 'recipient' ? '' : `${label} `}recipients`);

/** What saving a draft takes: the REST route the composer uses, and the older tRPC procedure. */
export const SaveDraftObj = z.object({
  campaignId: idSchema,
  id: idSchema.optional(),
  to: draftAddresses('recipient').optional().default([]),
  cc: draftAddresses('CC').optional(),
  bcc: draftAddresses('BCC').optional(),
  subject: z.string().trim().max(MAX_EMAIL_SUBJECT_LENGTH, 'Subject is too long').optional(),
  html: z.string().max(MAX_EMAIL_FIELD_BYTES, 'HTML body is too long').optional(),
  /** The email the draft answers; null clears it, omitted keeps it. */
  answering: EmailAnswerLinkObj.nullish(),
});

/**
 * What the send route wrote on the original after an accepted Reply / Reply all / Forward, so the
 * inbox can show the marker at once. Returned beside the sent email as `answered_original`.
 */
export interface EmailAnswerMark {
  email_id: string;
  kind: 'reply' | 'forward';
  at: string;
  by_id: string;
  by_name: string | null;
}

export const EmailDraftObj = z.object({
  id: z.string(),
  /** The campaign whose mailbox the draft is sent from. */
  campaign_id: z.string(),
  to_list: z.array(z.string()),
  cc_list: z.array(z.string()),
  bcc_list: z.array(z.string()),
  subject: z.string().optional(),
  body_html: z.string().optional(),
  body_delta: z.unknown().optional(),
  /** The email this draft answers, when it was started with Reply / Reply all / Forward. */
  answering: EmailAnswerLinkObj.optional(),
  updated_at: z.date(),
});

export const EmailFolderObj = z.object({
  id: z.string(),
  name: z.string(),
  icon: z.string(),
  sort_order: z.number(),
  is_default: z.boolean(),
  is_virtual: z.boolean(),
});

export const EmailObj = z.object({
  id: z.string(),
  /** The campaign whose mailbox holds the email. An email opened through a link carries it. */
  campaign_id: z.string().optional(),
  folder_id: z.string(),
  from_email: z.string().optional(),
  from_name: z.string().optional(),
  to_email: z.string().optional(),
  subject: z.string().optional(),
  /** Provider dedupe key (`google:<id>` / `ms:<id>`), not a snippet — never render it. */
  preview: z.string().optional(),
  /** The snippet shown under the subject in the inbox list. */
  preview_text: z.string().nullish(),
  assigned_to: z.string().optional(),
  updated_at: z.date(),
  date_sent: z.date().nullable().optional(),
  is_favourite: z.boolean(),
  attachment_count: z.number(),
  has_attachment: z.boolean(),
  status: z.enum(['open', 'closed']).nullable().default('open'),
  is_read: z.boolean().optional(),
  sender_first_name: z.string().nullish(),
  sender_last_name: z.string().nullish(),
  /** Last answered: by a CRM reply (replied_by_id set) or a reply found in the mailbox's Sent (null). */
  replied_at: z.date().nullish(),
  replied_by_id: z.string().nullish(),
  /** "First Last" of replied_by_id, for the marker; null when unknown. */
  replied_by_name: z.string().nullish(),
  /** Last forwarded from the CRM. */
  forwarded_at: z.date().nullish(),
  forwarded_by_id: z.string().nullish(),
  forwarded_by_name: z.string().nullish(),
});
