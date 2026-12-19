import type { Kysely } from 'kysely';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { ForbiddenError } from '../../errors/app-errors';

const OTHER_CAMPAIGN_MAIL = 'You can only access mail in your assigned campaign.';

/**
 * Campaign isolation for by-id inbox access (§15). Every email and draft belongs to one campaign's
 * mailbox, but by-id requests name only the email, so the tRPC campaign guard cannot see them.
 *
 * `pin` is the caller's campaign (see `resolveCampaignPin`); null means no limit. `id` may name an
 * email OR a draft, because several reads fall back to drafts, so both are checked. A record of
 * another campaign throws FORBIDDEN. An id that does not exist falls through to the caller's own
 * not-found handling.
 *
 * Used by the tRPC email procedures and by the REST attachment routes. An id that can only name a
 * draft must go to {@link assertDraftInCampaign}: emails and drafts are numbered separately, so an
 * email of another campaign can carry the same id.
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
  if (email) {
    if (String(email.campaign_id) !== input.pin) throw new ForbiddenError(OTHER_CAMPAIGN_MAIL);
    return;
  }

  await assertDraftInCampaign(db, input);
}

/** {@link assertMailInCampaign} for an id that names a draft. An id that does not exist is ignored. */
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
