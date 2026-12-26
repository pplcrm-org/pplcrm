import type { IAuthKeyPayload } from '../../../../../../libs/common/src';
import { NewslettersController } from '../../modules/newsletters/controller';
import { BaseRepository } from '../base.repo';

/**
 * Committed rows for the specs about who a newsletter goes to. The controllers open their own
 * transactions, so a transaction that is rolled back at the end of the test cannot be used. Every row
 * belongs to one random workspace, and `removeNewsletterWorkspace` deletes them all.
 */

// Untyped on purpose: the generated insert types require every column that has a database default,
// and these fixtures set only the columns the tests are about (the sibling specs do the same).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = BaseRepository.dbInstance as any;

const randomId = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);

export interface NewsletterWorkspace {
  tenantId: string;
  userId: string;
  campaignId: string;
  otherCampaignId: string;
  householdId: string;
  auth: IAuthKeyPayload;
}

export interface NewsletterSeed {
  name?: string;
  status?: string;
  campaignId?: string;
  sendDate?: Date;
  deliveredCount?: number;
  resendOf?: string;
  includeLists?: string[];
  excludeLists?: string[];
  include?: string[];
  exclude?: string[];
}

const audit = (w: NewsletterWorkspace) => ({
  tenant_id: w.tenantId,
  createdby_id: w.userId,
  updatedby_id: w.userId,
});

export async function seedNewsletterWorkspace(): Promise<NewsletterWorkspace> {
  const [tenantId, userId] = [randomId(), randomId()];
  const w: NewsletterWorkspace = {
    tenantId,
    userId,
    campaignId: randomId(),
    otherCampaignId: randomId(),
    householdId: randomId(),
    auth: { tenant_id: tenantId, user_id: userId, name: 'Sam Staff', session_id: 'spec', role: 'owner' },
  };
  await db
    .insertInto('tenants')
    .values({ id: tenantId, name: 'Newsletter spec', subscription_plan: 'movement' })
    .execute();
  await db
    .insertInto('authusers')
    .values({
      ...audit(w),
      id: userId,
      email: `newsletter-${userId}@example.com`,
      password: 'x',
      first_name: 'Sam',
      last_name: 'Staff',
      role: 'owner',
      verified: true,
    })
    .execute();
  await db
    .insertInto('campaigns')
    .values([
      { ...audit(w), id: w.campaignId, admin_id: userId, name: 'Office', kind: 'office' },
      { ...audit(w), id: w.otherCampaignId, admin_id: userId, name: 'Election', kind: 'election' },
    ])
    .execute();
  await db
    .insertInto('households')
    .values({ ...audit(w), id: w.householdId, campaign_id: w.campaignId })
    .execute();
  return w;
}

/** A person who receives the newsletters of the office campaign, at `<name>@example.com`. */
export async function addSubscriber(w: NewsletterWorkspace, name: string): Promise<string> {
  const id = randomId();
  const email = `${name}@example.com`;
  await db
    .insertInto('persons')
    .values({ ...audit(w), id, campaign_id: w.campaignId, household_id: w.householdId, first_name: name, email })
    .execute();
  await db
    .insertInto('campaign_subscriptions')
    .values({ ...audit(w), campaign_id: w.campaignId, person_id: id, email, status: 'subscribed' })
    .execute();
  return id;
}

/** A tag or an issue that these people have. */
export async function addLabel(
  w: NewsletterWorkspace,
  name: string,
  personIds: string[] = [],
  type: 'tag' | 'issue' = 'tag',
): Promise<string> {
  const id = randomId();
  await db
    .insertInto('tags')
    .values({ ...audit(w), id, name, type })
    .execute();
  for (const person_id of personIds) {
    await db
      .insertInto('map_peoples_tags')
      .values({ ...audit(w), person_id, tag_id: id })
      .execute();
  }
  return id;
}

export async function addList(
  w: NewsletterWorkspace,
  name: string,
  personIds: string[] = [],
  object: 'people' | 'households' = 'people',
): Promise<string> {
  const id = randomId();
  await db
    .insertInto('lists')
    .values({ ...audit(w), id, campaign_id: w.campaignId, name, object, is_dynamic: false, status: 'idle' })
    .execute();
  await addToList(w, id, personIds);
  return id;
}

export async function addToList(w: NewsletterWorkspace, listId: string, personIds: string[]): Promise<void> {
  for (const person_id of personIds) {
    await db
      .insertInto('map_lists_persons')
      .values({ ...audit(w), list_id: listId, person_id })
      .execute();
  }
}

/** A stored newsletter, whatever the controllers would have refused. */
export async function addNewsletter(w: NewsletterWorkspace, seed: NewsletterSeed): Promise<string> {
  const id = randomId();
  const { includeLists = [], excludeLists = [], include = [], exclude = [] } = seed;
  await db
    .insertInto('newsletters')
    .values({
      ...audit(w),
      id,
      campaign_id: seed.campaignId ?? w.campaignId,
      name: seed.name ?? 'Spring news',
      subject: 'Hello',
      html_content: '<p>Hello</p>',
      status: seed.status ?? 'draft',
      send_date: seed.sendDate ?? null,
      delivered_count: seed.deliveredCount ?? 0,
      resend_of_id: seed.resendOf ?? null,
      target_lists: JSON.stringify({ include: includeLists, exclude: excludeLists }),
      segments: JSON.stringify({ include, exclude }),
    })
    .execute();
  for (const [mode, ids] of [
    ['include', includeLists],
    ['exclude', excludeLists],
  ] as const) {
    for (const list_id of ids) {
      await db
        .insertInto('map_newsletters_lists')
        .values({ ...audit(w), newsletter_id: id, list_id, mode })
        .execute();
    }
  }
  return id;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function newsletterRow(w: NewsletterWorkspace, id: string): Promise<any> {
  return db
    .selectFrom('newsletters')
    .selectAll()
    .where('tenant_id', '=', w.tenantId)
    .where('id', '=', id)
    .executeTakeFirst();
}

/** The first names of the people the send job would mail, in order. */
export async function recipientsOf(w: NewsletterWorkspace, id: string): Promise<string[]> {
  const query = await new NewslettersController().buildRecipientQuery(w.tenantId, await newsletterRow(w, id));
  const rows: { first_name: string }[] = await query
    .select('persons.first_name')
    .orderBy('persons.first_name')
    .execute();
  return rows.map((row) => row.first_name);
}

export async function removeNewsletterWorkspace(w: NewsletterWorkspace): Promise<void> {
  for (const table of [
    'background_jobs',
    'user_activity',
    'newsletter_events',
    'person_newsletter_engagements',
    'email_suppressions',
    'newsletters',
    'map_peoples_tags',
    'tags',
    'map_lists_persons',
    'lists',
    'campaign_subscriptions',
    'persons',
    'households',
    'campaigns',
    'authusers',
  ]) {
    await db.deleteFrom(table).where('tenant_id', '=', w.tenantId).execute();
  }
  await db.deleteFrom('tenants').where('id', '=', w.tenantId).execute();
}
