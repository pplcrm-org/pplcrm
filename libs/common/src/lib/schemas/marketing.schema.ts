import { z } from 'zod';

import { idSchema } from './core.schema';

export const marketingEmailTopLinkObj = z.object({
  url: z.string(),
  clicks: z.number().int().nonnegative(),
});

export const MarketingEmailObj = z.object({
  id: z.string(),
  tenant_id: z.string(),
  name: z.string(),
  status: z.enum(['draft', 'scheduled', 'paused', 'sent', 'archived']).default('sent'),
  subject: z.string().nullable().optional(),
  preview_text: z.string().nullable().optional(),
  audience_description: z.string().nullable().optional(),
  /** Saved as JSON text, but read back as an object ({ include, exclude }); older rows hold other shapes. */
  target_lists: z.unknown(),
  /** The included and excluded tag and issue names, stored like `target_lists`. */
  segments: z.unknown(),
  total_recipients: z.number().int().nonnegative(),
  /** How many of total_recipients an unfinished send has passed; null once it is finished. */
  send_offset: z.number().int().nonnegative().nullable().optional(),
  delivered_count: z.number().int().nonnegative(),
  bounce_count: z.number().int().nonnegative(),
  open_rate: z.number(),
  click_rate: z.number(),
  unique_opens: z.number().int().nonnegative(),
  unique_clicks: z.number().int().nonnegative(),
  unsubscribe_count: z.number().int().nonnegative(),
  spam_complaint_count: z.number().int().nonnegative(),
  send_date: z.coerce.date().nullable(),
  last_engagement_at: z.coerce.date().nullable().optional(),
  summary: z.string().nullable().optional(),
  html_content: z.string().nullable().optional(),
  plain_text_content: z.string().nullable().optional(),
  top_links: z.array(marketingEmailTopLinkObj).nullable().optional(),
  /** The sent newsletter this row is a non-opener follow-up of; null for originals. */
  resend_of_id: z.string().nullable().optional(),
  /** From name chosen in the composer; null means "use the workspace default". */
  from_name: z.string().nullable().optional(),
  /** From address chosen in the composer; null means "use the workspace default". */
  from_email: z.string().nullable().optional(),
  updated_at: z.coerce.date(),
  created_at: z.coerce.date(),
  createdby_id: z.string(),
  updatedby_id: z.string(),
});

/**
 * The only newsletter statuses a client may write through `newsletters.add` / `newsletters.update`
 * — the two the composer sets ("Save draft" and "Schedule").
 *
 * Every other status (`queuing`, `sending`, `sent`, `paused`, `archived`) is written by the server
 * alone: `newsletters.send` claims any newsletter that is not `sent`/`queuing`/`sending`, and
 * resumes from the stored send position only when the status is `paused`. A client that could
 * write those statuses could move a sent newsletter back to `draft` and mail the whole audience a
 * second time, so they are refused here, at the input boundary.
 */
export const NEWSLETTER_CLIENT_STATUSES = ['draft', 'scheduled'] as const;

export const AddMarketingEmailObj = z.object({
  /** Campaigns §15 — the context this newsletter sends within; backend defaults to the office. */
  campaign_id: idSchema.optional(),
  name: z.string(),
  status: z.enum(NEWSLETTER_CLIENT_STATUSES).default('draft').optional(),
  subject: z.string().nullable().optional(),
  preview_text: z.string().nullable().optional(),
  audience_description: z.string().nullable().optional(),
  target_lists: z.string().nullable().optional(),
  segments: z.string().nullable().optional(),
  /** The composer's audience estimate at save time; the send job overwrites it with the real count. */
  total_recipients: z.number().int().nonnegative().default(0).optional(),
  // Delivery and engagement statistics (delivered_count, bounce_count, open_rate, click_rate,
  // unique_opens, unique_clicks, unsubscribe_count, spam_complaint_count, last_engagement_at,
  // top_links) are deliberately absent: only the send job and the provider
  // webhook write them. A client that sends them has them dropped by z.object's key stripping.
  send_date: z.coerce.date().nullable().optional(),
  summary: z.string().nullable().optional(),
  html_content: z.string().nullable().optional(),
  plain_text_content: z.string().nullable().optional(),
  /** From name to send under; null/absent means "use the workspace default". */
  from_name: z.string().max(200).nullable().optional(),
  /** From address to send from; null/absent means "use the workspace default". Must be one of
   * the workspace's verified senders — re-checked at send time, not trusted from the client. */
  from_email: z.email().nullable().optional(),
});

/**
 * `status` is re-declared without the create-time default. `.partial()` keeps a field's
 * `.default(...)`, so with the Add field unchanged every update that did not mention a status was
 * parsed as `status: 'draft'` — renaming a sent newsletter also moved it back to draft. An update
 * changes the status only when the caller asks it to; the backend then allows that change only
 * from `draft` or `scheduled` (NewslettersController.update).
 */
export const UpdateMarketingEmailObj = AddMarketingEmailObj.partial().extend({
  status: z.enum(NEWSLETTER_CLIENT_STATUSES).optional(),
  // Same reason as `status`: without this, an update that did not mention the estimate was
  // parsed as `total_recipients: 0` and overwrote the stored recipient count.
  total_recipients: z.number().int().nonnegative().optional(),
});

/* ------------------------------------------------------------------ */
/* Newsletter report — the shape of newsletters.getReport             */
/* ------------------------------------------------------------------ */

/** A CRM person matched by email — enough to render a link to their record. */
export const NewsletterReportPersonObj = z.object({
  id: z.string(),
  /** Opaque public id — the canonical /people/:id route key. */
  public_id: z.string().nullable(),
  name: z.string(),
});

export const NewsletterReportBounceObj = z.object({
  email: z.string(),
  /** hard = permanent, soft = provider deferral ('blocked'), dropped = never attempted. */
  kind: z.enum(['hard', 'soft', 'dropped']),
  reason: z.string().nullable(),
  occurred_at: z.coerce.date().nullable(),
  person: NewsletterReportPersonObj.nullable(),
});

export const NewsletterReportEngagedObj = z.object({
  email: z.string(),
  opens: z.number().int().nonnegative(),
  clicks: z.number().int().nonnegative(),
  /** Distinct links clicked — 0 when unknown (raw events already pruned). */
  links: z.number().int().nonnegative(),
  person: NewsletterReportPersonObj.nullable(),
});

export const NewsletterReportLinkObj = z.object({
  url: z.string(),
  clicks: z.number().int().nonnegative(),
  /** Unique clickers of this link — null when unknown (raw events already pruned). */
  people: z.number().int().nonnegative().nullable(),
});

export const NewsletterReportPreviousSendObj = z.object({
  id: z.string(),
  name: z.string(),
  send_date: z.coerce.date().nullable(),
  open_rate: z.number(),
  click_rate: z.number(),
  unsubscribe_rate: z.number(),
  bounce_rate: z.number(),
});

export const NewsletterReportObj = z.object({
  /** Hourly opens/clicks buckets from raw events (empty once events are pruned). */
  timeline: z.array(
    z.object({
      /** Start of the hour in UTC, as ISO text. */
      time: z.string(),
      opens: z.number().int().nonnegative(),
      clicks: z.number().int().nonnegative(),
    }),
  ),
  /** Share of all opens that landed within 24h of send — null when not computable. */
  opens_in_24h_pct: z.number().nullable(),
  bounces: z.object({
    total: z.number().int().nonnegative(),
    hard: z.number().int().nonnegative(),
    soft: z.number().int().nonnegative(),
    dropped: z.number().int().nonnegative(),
    rows: z.array(NewsletterReportBounceObj),
  }),
  top_links: z.array(NewsletterReportLinkObj),
  tracked_links: z.number().int().nonnegative(),
  total_clicks: z.number().int().nonnegative(),
  unique_clickers: z.number().int().nonnegative(),
  most_engaged: z.array(NewsletterReportEngagedObj),
  unsubscribes: z.object({
    total: z.number().int().nonnegative(),
    /** Reason buckets; null reason = "No reason given" (no unsubscribe survey exists yet). */
    reasons: z.array(z.object({ reason: z.string().nullable(), count: z.number().int().nonnegative() })),
  }),
  spam_reports: z.object({
    total: z.number().int().nonnegative(),
    rows: z.array(z.object({ email: z.string().nullable(), occurred_at: z.coerce.date().nullable() })),
  }),
  audience: z.object({
    lists: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        mode: z.enum(['include', 'exclude']),
        members: z.number().int().nonnegative(),
      }),
    ),
    /** Members in more than one included list, counted once. */
    overlap_removed: z.number().int().nonnegative(),
    /** Included members whose address is on the suppression list. */
    suppressed_skipped: z.number().int().nonnegative(),
  }),
  /** Up to the last 5 sent newsletters in this campaign, oldest → newest, ending with this send. */
  previous_sends: z.array(NewsletterReportPreviousSendObj),
  from: z.object({ name: z.string().nullable(), email: z.string().nullable() }).nullable(),
});

export const CreateClickersListResultObj = z.object({
  id: z.string(),
  name: z.string(),
  members: z.number().int().nonnegative(),
});
