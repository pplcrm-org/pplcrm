import type { Kysely, Selectable, Transaction } from 'kysely';

import type { Models } from '../../../../../libs/common/src/lib/kysely.models';
import { ConflictError } from '../errors/app-errors';
import { rulesNeedLabel } from './tag-rules';
import { pinnedCampaignId } from './tenant-context';

/**
 * What a newsletter's stored audience says, and which newsletters would mail more people if a list,
 * a tag or an issue were deleted. Shared by the newsletters, lists and tags modules.
 */

/** Statuses of a newsletter that is finished: it mails nobody any more, whatever its audience. */
export const NEWSLETTER_CLOSED_STATUSES = ['sent', 'archived'] as const;

/** Longest name shown in full in a refusal. */
const MAX_NAME_LENGTH = 20;

type NewsletterRow = Selectable<Models['newsletters']>;
type LabelType = 'tag' | 'issue';

/** A newsletter that excludes something, and the name of what it excludes. */
interface Exclusion {
  newsletterId: string;
  newsletterName: string;
  campaignId: string;
  label: string;
}

/** The included and excluded tag and issue names. */
export interface SegmentNames {
  include: string[];
  exclude: string[];
}

function namesIn(value: unknown): string[] {
  return Array.isArray(value) ? value.map((name) => String(name)) : [];
}

/**
 * `newsletters.segments` as two lists of names. Stored forms: an object with `include` and
 * `exclude`, a plain list, either of those as JSON text, and comma-separated text.
 */
export function readSegmentNames(segments: unknown): SegmentNames {
  let value = segments;
  if (typeof value === 'string') {
    const text = value;
    try {
      value = JSON.parse(text);
    } catch {
      value = text.split(',').flatMap((name) => name.trim() || []);
    }
  }
  if (Array.isArray(value)) return { include: namesIn(value), exclude: [] };
  if (typeof value !== 'object' || value === null) return { include: [], exclude: [] };
  return {
    include: 'include' in value ? namesIn(value.include) : [],
    exclude: 'exclude' in value ? namesIn(value.exclude) : [],
  };
}

/**
 * Refuses the deletion of lists that an unfinished newsletter excludes: without the list, the people
 * on it would be mailed. The lists are locked, so that no newsletter can start to exclude them
 * before the caller's transaction ends.
 */
export async function assertListsNotExcluded(
  trx: Transaction<Models>,
  input: { tenant_id: string; ids: string[] },
): Promise<void> {
  await trx
    .selectFrom('lists')
    .select('id')
    .where('tenant_id', '=', input.tenant_id)
    .where('id', 'in', input.ids)
    .orderBy('id')
    .forUpdate()
    .execute();
  const refusal = await listDeletionRefusal(trx, input);
  if (refusal !== null) throw new ConflictError(refusal);
}

/** Why these lists cannot be deleted now, or null when they can. The pages read it before they ask. */
export async function listDeletionRefusal(
  db: Kysely<Models>,
  input: { tenant_id: string; ids: string[] },
): Promise<string | null> {
  const rows = await db
    .selectFrom('map_newsletters_lists')
    .innerJoin('newsletters', 'newsletters.id', 'map_newsletters_lists.newsletter_id')
    .innerJoin('lists', 'lists.id', 'map_newsletters_lists.list_id')
    .select(['newsletters.id', 'newsletters.name', 'newsletters.campaign_id', 'lists.name as list_name'])
    .where('map_newsletters_lists.tenant_id', '=', input.tenant_id)
    .where('newsletters.tenant_id', '=', input.tenant_id)
    .where('lists.tenant_id', '=', input.tenant_id)
    .where('map_newsletters_lists.list_id', 'in', input.ids)
    .where('map_newsletters_lists.mode', '=', 'exclude')
    .where('newsletters.status', 'not in', [...NEWSLETTER_CLOSED_STATUSES])
    .orderBy('newsletters.id')
    .execute();
  return exclusionRefusal(
    rows.map((row) => ({
      newsletterId: String(row.id),
      newsletterName: row.name,
      campaignId: String(row.campaign_id),
      label: row.list_name,
    })),
    'on the list',
  );
}

/**
 * Refuses the deletion of tags or issues that an unfinished newsletter excludes, by name or through a
 * smart list that looks for them. Also refuses it for a tag that a newsletter includes while an issue
 * has the same name: the stored name would then mean the issue, and the newsletter would go to other
 * people.
 */
export async function assertLabelsNotExcluded(
  trx: Transaction<Models>,
  input: { tenant_id: string; labels: { id: string; name: string; type: string }[] },
): Promise<void> {
  await assertExcludedSmartListsDoNotNeed(trx, input);
  const newsletters = await trx
    .selectFrom('newsletters')
    .select(['id', 'name', 'campaign_id', 'segments'])
    .where('tenant_id', '=', input.tenant_id)
    .where('segments', 'is not', null)
    .where('status', 'not in', [...NEWSLETTER_CLOSED_STATUSES])
    .orderBy('id')
    .execute();
  if (newsletters.length === 0) return;

  const deletedIds = input.labels.map((label) => label.id);
  const tagNames = input.labels.filter((label) => label.type === 'tag').map((label) => label.name);
  const sameNamedIssues =
    tagNames.length === 0
      ? []
      : await trx
          .selectFrom('tags')
          .select('name')
          .where('tenant_id', '=', input.tenant_id)
          .where('type', '=', 'issue')
          .where('name', 'in', tagNames)
          .where('id', 'not in', deletedIds)
          .execute();
  const alsoAnIssue = new Set(sameNamedIssues.map((row) => row.name));

  const names = [...new Set(input.labels.map((label) => label.name))];
  const using = (pick: (segments: SegmentNames, name: string) => boolean): Exclusion[] =>
    newsletters.flatMap((row: Pick<NewsletterRow, 'campaign_id' | 'id' | 'name' | 'segments'>) => {
      const segments = readSegmentNames(row.segments);
      return names
        .filter((name) => pick(segments, name))
        .map((label) => ({
          newsletterId: String(row.id),
          newsletterName: row.name,
          campaignId: String(row.campaign_id),
          label,
        }));
    });
  const refusal = exclusionRefusal(
    using((segments, name) => segments.exclude.includes(name)),
    'who have it',
  );
  if (refusal !== null) throw new ConflictError(refusal);
  const replaced = using((segments, name) => segments.include.includes(name) && alsoAnIssue.has(name));
  if (replaced.length > 0) {
    throw new ConflictError(
      `${deleteFirst(replaced)} An issue has the same name, and the people with that issue would receive the ` +
        `newsletter instead.${inOtherCampaigns(replaced)}`,
    );
  }
}

/**
 * The send works an excluded smart list out again. Without the tag or issue that its rule looks for, the
 * people who were on the list because of it are no longer on it, and would be mailed.
 */
async function assertExcludedSmartListsDoNotNeed(
  trx: Transaction<Models>,
  input: { tenant_id: string; labels: { name: string; type: string }[] },
): Promise<void> {
  const rows = await trx
    .selectFrom('map_newsletters_lists')
    .innerJoin('newsletters', 'newsletters.id', 'map_newsletters_lists.newsletter_id')
    .innerJoin('lists', 'lists.id', 'map_newsletters_lists.list_id')
    .select(['newsletters.id', 'newsletters.name', 'newsletters.campaign_id', 'lists.definition'])
    .where('map_newsletters_lists.tenant_id', '=', input.tenant_id)
    .where('newsletters.tenant_id', '=', input.tenant_id)
    .where('lists.tenant_id', '=', input.tenant_id)
    .where('map_newsletters_lists.mode', '=', 'exclude')
    .where('newsletters.status', 'not in', [...NEWSLETTER_CLOSED_STATUSES])
    .where('lists.is_dynamic', '=', true)
    .orderBy('newsletters.id')
    .execute();
  const uses = rows.flatMap((row) =>
    input.labels
      .filter((label) => rulesNeedLabel(row.definition, label.type === 'issue' ? 'issue' : 'tag', label.name))
      .map((label) => ({
        newsletterId: String(row.id),
        newsletterName: row.name,
        campaignId: String(row.campaign_id),
        label: label.name,
      })),
  );
  const refusal = exclusionRefusal(uses, 'on a smart list that looks for it');
  if (refusal !== null) throw new ConflictError(refusal);
}

/** True when the tenant has a tag, or an issue, with this name. */
export async function labelExists(
  trx: Transaction<Models>,
  input: { tenant_id: string; name: string; type: LabelType },
): Promise<boolean> {
  const row = await trx
    .selectFrom('tags')
    .select('id')
    .where('tenant_id', '=', input.tenant_id)
    .where('name', '=', input.name)
    .where('type', '=', input.type)
    .executeTakeFirst();
  return row !== undefined;
}

function exclusionRefusal(uses: Exclusion[], people: string): string | null {
  if (uses.length === 0) return null;
  return (
    `${deleteFirst(uses)} The people ${people} are left out now, and would receive the newsletter after the ` +
    `deletion.${inOtherCampaigns(uses)}`
  );
}

/**
 * What to do before the deletion. It comes first and stays short, because a message on screen shows only
 * three lines.
 */
function deleteFirst(uses: Exclusion[]): string {
  const { visible, hidden } = byCampaign(uses);
  const label = shortNames(uses.map((use) => use.label));
  if (visible.length + hidden === 1) {
    const newsletter =
      visible[0] === undefined ? 'a newsletter in another campaign' : `newsletter ${shortNames(visible)}`;
    return `To delete ${label}, change who gets ${newsletter}, or wait until it is sent.`;
  }
  const newsletters =
    visible[0] === undefined
      ? `${hidden} newsletters in other campaigns`
      : `newsletter ${shortNames(visible, visible.length + hidden)}`;
  return `To delete ${label}, change who gets ${newsletters}, or wait until they are sent.`;
}

/** Added when only some of the newsletters are in campaigns that the caller may not open. */
function inOtherCampaigns(uses: Exclusion[]): string {
  const { visible, hidden } = byCampaign(uses);
  if (visible.length === 0 || hidden === 0) return '';
  return hidden === 1 ? ' One of them is in another campaign.' : ` ${hidden} of them are in other campaigns.`;
}

/** The names of the newsletters the caller may open. Those of other campaigns are counted, never named. */
function byCampaign(uses: Exclusion[]): { visible: string[]; hidden: number } {
  const pin = pinnedCampaignId();
  const visible = new Map<string, string>();
  const hidden = new Set<string>();
  for (const use of uses) {
    if (pin === null || use.campaignId === pin) visible.set(use.newsletterId, use.newsletterName);
    else hidden.add(use.newsletterId);
  }
  return { visible: [...visible.values()], hidden: hidden.size };
}

/** One name in quotes, cut when it is long. */
export function shortName(name: string): string {
  const letters = [...name];
  return `“${letters.length > MAX_NAME_LENGTH ? `${letters.slice(0, MAX_NAME_LENGTH - 1).join('')}…` : name}”`;
}

/** The first name in quotes and the number of others, so that a refusal stays short: “Donors” and 2 more. */
export function shortNames(names: string[], total?: number): string {
  const distinct = [...new Set(names)];
  const others = (total ?? distinct.length) - 1;
  return `${shortName(distinct[0] ?? '')}${others > 0 ? ` and ${others} more` : ''}`;
}
