import type { Kysely } from 'kysely';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { ForbiddenError } from '../../errors/app-errors';

const OTHER_CAMPAIGN_MAIL = 'You can only access mail in your assigned campaign.';

/**
 * Campaign isolation for by-id inbox access (§15). Every email and draft belongs to one campaign's
 * mailbox, but by-id requests name only the email, so the tRPC campaign guard cannot see them.
 *
 * `pin` is the caller's campaign (see `resolveCampaignPin`); null means no limit. `id` names an
 * EMAIL — no email endpoint reads drafts any more, and drafts are numbered separately from emails,
 * so checking the draft table too would refuse a missing email because a draft of another campaign
 * happens to share its number. An email of another campaign throws FORBIDDEN. An id that does not
 * exist falls through to the caller's own not-found handling.
 *
 * Used by the tRPC email procedures and by the REST attachment routes. An id that names a draft
 * goes to {@link assertDraftInCampaign}.
 */
export async function assertMailInCampaign(
  db: Kysely<Models>,
  input: { tenant_id: string; pin: string | null; id: string },
): Promise<void> {
  if (input.pin === null) return;

  const email = await db
    .selectFrom('emails')
    .select('campaign_id')
    .where('tenant_id', '=', input.tenant_id)
    .where('id', '=', input.id)
    .executeTakeFirst();
  if (email && String(email.campaign_id) !== input.pin) throw new ForbiddenError(OTHER_CAMPAIGN_MAIL);
}

/** The draft counterpart of {@link assertMailInCampaign}, for an id that names a draft. An id that does not exist is ignored. */
export async function assertDraftInCampaign(
  db: Kysely<Models>,
  input: { tenant_id: string; pin: string | null; id: string },
): Promise<void> {
  if (input.pin === null) return;
  const draft = await db
    .selectFrom('email_drafts')
    .select('campaign_id')
    .where('tenant_id', '=', input.tenant_id)
    .where('id', '=', input.id)
    .executeTakeFirst();
  if (draft && String(draft.campaign_id) !== input.pin) throw new ForbiddenError(OTHER_CAMPAIGN_MAIL);
}

/**
 * The campaign a new email or draft belongs to when it answers (replies to or forwards) `email_id`:
 * the campaign of that email, whatever campaign the request named. An Admin can open an email of a
 * campaign that is not selected, and the answer must leave through the mailbox that received it.
 *
 * A caller who is limited to one campaign and names an email of another gets FORBIDDEN. Without an
 * answered email, or when it no longer exists, the campaign of the request stays.
 */
export async function campaignForAnswer(
  db: Kysely<Models>,
  input: { tenant_id: string; pin: string | null; campaign_id: string; email_id: string | undefined },
): Promise<string> {
  if (!input.email_id) return input.campaign_id;
  const email = await db
    .selectFrom('emails')
    .select('campaign_id')
    .where('tenant_id', '=', input.tenant_id)
    .where('id', '=', input.email_id)
    .executeTakeFirst();
  if (!email) return input.campaign_id;
  const campaignId = String(email.campaign_id);
  if (input.pin !== null && campaignId !== input.pin) throw new ForbiddenError(OTHER_CAMPAIGN_MAIL);
  return campaignId;
}

/**
 * Batch form of {@link assertMailInCampaign} for operations on several emails (no draft fallback).
 * One email of another campaign rejects the whole batch.
 */
export async function assertManyMailInCampaign(
  db: Kysely<Models>,
  input: { tenant_id: string; pin: string | null; ids: string[] },
): Promise<void> {
  if (input.pin === null || input.ids.length === 0) return;

  const rows = await db
    .selectFrom('emails')
    .select('campaign_id')
    .distinct()
    .where('tenant_id', '=', input.tenant_id)
    .where('id', 'in', input.ids)
    .execute();
  if (rows.some((r) => String(r.campaign_id) !== input.pin)) throw new ForbiddenError(OTHER_CAMPAIGN_MAIL);
}
