import type { Kysely, Selectable, Transaction } from 'kysely';

import type { Models } from '../../../../../libs/common/src/lib/kysely.models';

/** The scheduled newsletters of one campaign, which archiving the campaign takes off the calendar. */

interface CampaignRef {
  tenant_id: string;
  campaign_id: string;
}

/** Their names, the next one to be sent first. */
export async function findScheduledNewsletterNames(db: Kysely<Models>, input: CampaignRef): Promise<string[]> {
  const rows = await db
    .selectFrom('newsletters')
    .select('name')
    .where('tenant_id', '=', input.tenant_id)
    .where('campaign_id', '=', input.campaign_id)
    .where('status', '=', 'scheduled')
    .orderBy('send_date')
    .orderBy('id')
    .execute();
  return rows.map((row) => row.name);
}

/** Return all of them to draft, without a send date. */
export function returnScheduledNewslettersToDraft(
  trx: Transaction<Models>,
  input: CampaignRef & { user_id: string },
): Promise<Pick<Selectable<Models['newsletters']>, 'id' | 'name'>[]> {
  return trx
    .updateTable('newsletters')
    .set({ status: 'draft', send_date: null, updatedby_id: input.user_id, updated_at: new Date() })
    .where('tenant_id', '=', input.tenant_id)
    .where('campaign_id', '=', input.campaign_id)
    .where('status', '=', 'scheduled')
    .returning(['id', 'name'])
    .execute();
}
