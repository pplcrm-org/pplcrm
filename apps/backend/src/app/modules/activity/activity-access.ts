import type { Kysely } from 'kysely';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { NotFoundError } from '../../errors/app-errors';
import { OUTSIDE_CAMPAIGN_MESSAGE } from '../../lib/base.repo';
import { pinnedCampaignId } from '../../lib/tenant-context';

/** Records every member of the workspace may open, under each name the activity log uses for them. */
const SHARED_ENTITIES: ReadonlySet<string> = new Set([
  'person',
  'persons',
  'people',
  'household',
  'households',
  'company',
  'companies',
  'task',
  'tasks',
  'team',
  'teams',
  'tag',
  'tags',
  'workflow',
  'workflows',
  'volunteer_event',
  'volunteer_events',
  'volunteer_shift',
  'volunteer_shifts',
]);

/** Records that belong to one campaign, and the table that says which. */
const CAMPAIGN_TABLES = {
  donations: 'donations',
  delivery_request: 'delivery_requests',
  email: 'emails',
  emails: 'emails',
  events: 'events',
  lists: 'lists',
  newsletters: 'newsletters',
  turf: 'turfs',
  web_forms: 'web_forms',
} as const;

const NUMERIC_ID = /^\d{1,18}$/;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The database refuses an id of the wrong kind with an error, so it is checked before the query. */
const isIdOf = (entity: keyof typeof CAMPAIGN_TABLES, id: string): boolean =>
  (CAMPAIGN_TABLES[entity] === 'web_forms' ? UUID : NUMERIC_ID).test(id);

const isCampaignEntity = (entity: string): entity is keyof typeof CAMPAIGN_TABLES =>
  Object.hasOwn(CAMPAIGN_TABLES, entity);

/**
 * Campaigns §15: refuse the history of a record the caller may not open. Does nothing for callers
 * who are not limited to one campaign.
 *
 * For the others, a record that no longer exists is refused too, because nothing is left to say
 * which campaign it was in. So is any kind of record not listed above: settings, users and join
 * codes are the admins' to review, and a new kind stays closed until it is added here.
 */
export async function assertMayReadHistory(
  db: Kysely<Models>,
  input: { tenant_id: string; entity: string; entityId: string },
): Promise<void> {
  const campaignId = pinnedCampaignId();
  if (campaignId === null) return;

  const entity = input.entity.toLowerCase();
  if (SHARED_ENTITIES.has(entity)) return;

  if (isCampaignEntity(entity) && isIdOf(entity, input.entityId)) {
    const row = await db
      .selectFrom(CAMPAIGN_TABLES[entity])
      .select('campaign_id')
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.entityId)
      .executeTakeFirst();
    if (row?.campaign_id != null && String(row.campaign_id) === campaignId) return;
  }
  throw new NotFoundError(OUTSIDE_CAMPAIGN_MESSAGE);
}
