import type { Kysely } from 'kysely';

import type { Models } from '../../../../../libs/common/src/lib/kysely.models';
import { NotFoundError } from '../errors/app-errors';
import type { AnyEB, AnyQB } from './base.repo';
import { OUTSIDE_CAMPAIGN_MESSAGE } from './base.repo';
import { pinnedCampaignId } from './tenant-context';

/**
 * A list follows the campaign of the caller (Campaigns §15), also where it is only named: as a filter
 * on people or households, or in an automation. For a caller who belongs to one campaign the list must
 * be a list of that campaign, as on the Lists page. The same holds for a form, an event or a campaign
 * that an automation names. Administrators and owners are not limited. A
 * background job has no caller: it either runs the read inside `runWithTenant` with the campaign of
 * the person it works for, or the lists were checked when its instructions were saved.
 */

/**
 * The ids of the members of one list, as the subquery of a filter on people or on households. A list
 * of another campaign has no members here, which is also the answer for a list that does not exist.
 */
export function listMemberIds(
  eb: AnyEB,
  members: 'people' | 'households',
  input: { tenant_id: string; list_id: string },
): AnyQB {
  const pin = pinnedCampaignId();
  const ids: AnyQB =
    members === 'people'
      ? eb
          .selectFrom('map_lists_persons')
          .select('person_id')
          .where('tenant_id', '=', input.tenant_id)
          .where('list_id', '=', input.list_id)
      : eb
          .selectFrom('map_lists_households')
          .select('household_id')
          .where('tenant_id', '=', input.tenant_id)
          .where('list_id', '=', input.list_id);
  if (pin === null) return ids;
  return ids.where('list_id', 'in', (lists: AnyEB) =>
    lists.selectFrom('lists').select('id').where('tenant_id', '=', input.tenant_id).where('campaign_id', '=', pin),
  );
}

/**
 * Refuse the request when one of these lists belongs to a campaign other than the caller's. Ids that
 * name no list are ignored. NOT_FOUND, as for a list that does not exist, so the answer does not
 * confirm that another campaign has the list.
 */
export function assertListsInCallersCampaign(
  db: Kysely<Models>,
  input: { tenant_id: string; ids: string[] },
): Promise<void> {
  return assertRecordsInCallersCampaign(db, 'lists', input);
}

/** The tables whose records an automation names and that belong to one campaign. */
export type CampaignRecordTable = 'lists' | 'web_forms' | 'events';

/** `assertListsInCallersCampaign` for the records of any of these tables. */
export async function assertRecordsInCallersCampaign(
  db: Kysely<Models>,
  table: CampaignRecordTable,
  input: { tenant_id: string; ids: string[] },
): Promise<void> {
  const pin = pinnedCampaignId();
  if (pin === null || input.ids.length === 0) return;
  const outside = await db
    .selectFrom(table)
    .select(({ fn }) => [fn.countAll<string>().as('count')])
    .where('tenant_id', '=', input.tenant_id)
    .where('id', 'in', input.ids)
    .where('campaign_id', '!=', pin)
    .executeTakeFirst();
  if (Number(outside?.count ?? 0) > 0) throw new NotFoundError(OUTSIDE_CAMPAIGN_MESSAGE);
}

/**
 * Refuse the request when it names a campaign other than the caller's. NOT_FOUND, as above.
 */
export function assertCampaignsAreCallers(ids: readonly string[]): void {
  const pin = pinnedCampaignId();
  if (pin !== null && ids.some((id) => id !== pin)) throw new NotFoundError(OUTSIDE_CAMPAIGN_MESSAGE);
}
