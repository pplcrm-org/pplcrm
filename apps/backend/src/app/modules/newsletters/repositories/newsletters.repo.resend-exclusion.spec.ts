import type { Transaction } from 'kysely';
import { describe, expect, it } from 'vitest';

import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { useTestTransaction } from '../../../lib/test-utils/db-test-isolation';
import { NewslettersRepo } from './newsletters.repo';

/**
 * A resend to non-openers must leave out everyone who opened or clicked the original — also
 * after prune_newsletter_events has folded the raw newsletter_events rows into
 * person_newsletter_engagements and deleted them.
 *
 * `buildRecipientQuery` builds on the repo's own connection; the test compiles it and runs it
 * through the test transaction, which holds the seeded rows and is rolled back afterwards.
 */
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
const TAG_NAME = 'Resend audience';

interface Seeded {
  tenantId: string;
  campaignId: string;
  originalId: string;
  people: Record<'opened' | 'clicked' | 'openedRaw' | 'quiet', { id: string; email: string }>;
}

async function seed(typedTrx: Transaction<Models>): Promise<Seeded> {
  // Untyped on purpose: the generated insert types require every column that has a database
  // default, and these fixtures only set what the test is about (the sibling specs do the same).
  const trx: any = typedTrx;
  const tenantId = rand();
  const userId = rand();
  await trx.insertInto('tenants').values({ id: tenantId, name: 'Resend exclusion' }).execute();
  await trx
    .insertInto('authusers')
    .values({
      id: userId,
      tenant_id: tenantId,
      email: `resend-${userId}@example.com`,
      password: 'password',
      first_name: 'Test',
      last_name: 'Owner',
      verified: true,
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();
  const campaignId = rand();
  await trx
    .insertInto('campaigns')
    .values({
      id: campaignId,
      tenant_id: tenantId,
      admin_id: userId,
      name: 'Campaign',
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();
  const householdId = rand();
  await trx
    .insertInto('households')
    .values({
      id: householdId,
      tenant_id: tenantId,
      campaign_id: campaignId,
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();
  const tagId = rand();
  await trx
    .insertInto('tags')
    .values({ id: tagId, tenant_id: tenantId, name: TAG_NAME, createdby_id: userId, updatedby_id: userId })
    .execute();

  const addPerson = async (label: string): Promise<{ id: string; email: string }> => {
    const id = rand();
    // Mixed case on purpose: engagement rows store the address lowercased.
    const email = `${label}-${id}@Example.com`;
    await trx
      .insertInto('persons')
      .values({
        id,
        tenant_id: tenantId,
        campaign_id: campaignId,
        household_id: householdId,
        first_name: label,
        email,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await trx
      .insertInto('campaign_subscriptions')
      .values({
        id: rand(),
        tenant_id: tenantId,
        campaign_id: campaignId,
        person_id: id,
        email,
        status: 'subscribed',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await trx
      .insertInto('map_peoples_tags')
      .values({ tenant_id: tenantId, person_id: id, tag_id: tagId, createdby_id: userId, updatedby_id: userId })
      .execute();
    return { id, email };
  };
  const people = {
    opened: await addPerson('opened'),
    clicked: await addPerson('clicked'),
    openedRaw: await addPerson('openedraw'),
    quiet: await addPerson('quiet'),
  };

  const originalId = rand();
  await trx
    .insertInto('newsletters')
    .values({
      id: originalId,
      tenant_id: tenantId,
      campaign_id: campaignId,
      name: 'Original',
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();

  // A resend only goes to the people the original was sent to.
  await trx
    .insertInto('newsletter_recipients')
    .values(Object.values(people).map(({ email }) => ({ tenant_id: tenantId, newsletter_id: originalId, email })))
    .execute();
  // Pruned engagement: only the aggregate row is left.
  await trx
    .insertInto('person_newsletter_engagements')
    .values([
      { tenant_id: tenantId, newsletter_id: originalId, email: people.opened.email.toLowerCase(), open_count: 2 },
      { tenant_id: tenantId, newsletter_id: originalId, email: people.clicked.email.toLowerCase(), click_count: 1 },
      // A bounce alone is not engagement — this person still gets the resend.
      {
        tenant_id: tenantId,
        newsletter_id: originalId,
        email: people.quiet.email.toLowerCase(),
        soft_bounced: true,
      },
    ])
    .execute();
  // Not yet pruned: the raw event is still there.
  await trx
    .insertInto('newsletter_events')
    .values({
      id: rand(),
      tenant_id: tenantId,
      newsletter_id: originalId,
      email: people.openedRaw.email,
      event_type: 'open',
      sg_event_id: `sg-${rand()}`,
      timestamp: new Date(),
    })
    .execute();

  return { tenantId, campaignId, originalId, people };
}

describe('NewslettersRepo.buildRecipientQuery — resend to non-openers', () => {
  const ctx = useTestTransaction();

  async function recipientIds(s: Seeded, resendOfId: string | null): Promise<string[]> {
    const query = new NewslettersRepo()
      .buildRecipientQuery(s.tenantId, {
        campaign_id: s.campaignId,
        include_list_ids: [],
        exclude_list_ids: [],
        include_tags: [TAG_NAME],
        exclude_tags: [],
        resend_of_id: resendOfId,
      })
      .select('persons.id');
    const result = await ctx.trx.executeQuery<{ id: string }>(query.compile());
    return result.rows.map((r) => String(r.id)).sort();
  }

  it('excludes openers and clickers whose events were already pruned into engagements', async () => {
    const s = await seed(ctx.trx);

    expect(await recipientIds(s, s.originalId)).toEqual([s.people.quiet.id]);
  });

  it('reaches the whole audience when the newsletter is not a resend', async () => {
    const s = await seed(ctx.trx);

    expect(await recipientIds(s, null)).toEqual(
      [s.people.opened.id, s.people.clicked.id, s.people.openedRaw.id, s.people.quiet.id].sort(),
    );
  });
});
