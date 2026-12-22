import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { NewsletterEmailService } from '../../lib/mail/newsletter-mail.service';
import { ListsController } from '../../modules/lists/controller';
import { NewsletterPreflightService } from '../../modules/newsletters/preflight.service';
import { handleSendNewsletter } from './newsletter.handlers';

/**
 * A newsletter goes to the people who match its smart lists when it is sent, not to the members the
 * lists had when they were last refreshed.
 */

vi.mock('../../modules/newsletters/send-guards', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  assertTenantMaySendNewsletter: vi.fn(() => Promise.resolve()),
}));

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

describe('newsletter send: smart lists', () => {
  const db = BaseRepository.dbInstance;
  let tenantId: string;
  let userId: string;
  let campaignId: string;
  let newsletterId: string;
  let householdId: string;
  let audit: { createdby_id: string; updatedby_id: string };
  let mailed: string[];

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    campaignId = rand();
    newsletterId = rand();
    householdId = rand();
    audit = { createdby_id: userId, updatedby_id: userId };
    mailed = [];
    vi.spyOn(NewsletterPreflightService.prototype, 'assertNewsletterContentSendable').mockResolvedValue(undefined);
    vi.spyOn(NewsletterEmailService.prototype, 'sendNewsletter').mockImplementation(async ({ recipients }) => {
      mailed.push(...recipients.map((r) => r.email));
      return recipients.length;
    });

    await db
      .insertInto('tenants')
      .values({ id: tenantId, name: 'Smart List Send', subscription_plan: 'movement' })
      .execute();
    await db
      .insertInto('settings')
      .values({
        tenant_id: tenantId,
        key: 'communications.default_from_email',
        value: JSON.stringify('news@smart-list-test.org'),
      })
      .execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `smart-${userId}@example.com`,
        password: 'x',
        first_name: 'T',
        last_name: 'U',
        verified: true,
        ...audit,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ id: campaignId, tenant_id: tenantId, admin_id: userId, name: 'Office', ...audit })
      .execute();
    await db
      .insertInto('households')
      .values({ id: householdId, tenant_id: tenantId, campaign_id: campaignId, ...audit })
      .execute();
    await db
      .insertInto('newsletters')
      .values({
        id: newsletterId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        name: 'Update',
        subject: 'Hello',
        html_content: '<p>Hi</p>',
        status: 'queuing',
        total_recipients: 1,
        ...audit,
      })
      .execute();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    const tables = [
      'background_jobs',
      'notifications',
      'user_activity',
      'newsletter_send_log',
      'map_newsletters_lists',
      'map_lists_persons',
      'lists',
      'campaign_subscriptions',
      'newsletters',
      'settings',
      'persons',
      'households',
      'campaigns',
      'authusers',
    ] as const;
    for (const table of tables) await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  async function addSubscriber(email: string): Promise<string> {
    const id = rand();
    await db
      .insertInto('persons')
      .values({
        id,
        tenant_id: tenantId,
        campaign_id: campaignId,
        household_id: householdId,
        first_name: 'P',
        email,
        ...audit,
      })
      .execute();
    await db
      .insertInto('campaign_subscriptions')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        person_id: id,
        email,
        status: 'subscribed',
        consent_source: 'import',
        consent_at: new Date(),
        ...audit,
      })
      .execute();
    return id;
  }

  /** A smart list that everyone matches, with only `savedMembers` in its saved membership. */
  async function targetSmartList(mode: 'exclude' | 'include', savedMembers: string[]): Promise<void> {
    const listId = rand();
    await db
      .insertInto('lists')
      .values({
        id: listId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        name: `Everyone ${listId}`,
        object: 'people',
        is_dynamic: true,
        definition: JSON.stringify({}),
        last_refreshed_at: new Date(),
        ...audit,
      })
      .execute();
    for (const person_id of savedMembers) {
      await db
        .insertInto('map_lists_persons')
        .values({ tenant_id: tenantId, list_id: listId, person_id, ...audit })
        .execute();
    }
    await db
      .insertInto('map_newsletters_lists')
      .values({ tenant_id: tenantId, newsletter_id: newsletterId, list_id: listId, mode, ...audit })
      .execute();
  }

  const send = (position: { cursor?: string; offset?: number } = {}) =>
    handleSendNewsletter({ type: 'send-newsletter', tenantId, newsletterId, userId, ...position }, db);
  const status = async () =>
    (await db.selectFrom('newsletters').select('status').where('id', '=', newsletterId).executeTakeFirstOrThrow())
      .status;

  it('mails someone who started matching an included list after its last refresh', async () => {
    const known = await addSubscriber('a-known@example.com');
    await addSubscriber('b-new@example.com');
    await targetSmartList('include', [known]);

    await send();

    expect(mailed).toEqual(['a-known@example.com', 'b-new@example.com']);
    expect(await status()).toBe('sent');
  });

  it('does not mail someone who started matching an excluded list, and returns an empty send to draft', async () => {
    const known = await addSubscriber('a-known@example.com');
    await targetSmartList('include', [known]);
    await targetSmartList('exclude', []);

    await send();

    expect(mailed).toEqual([]);
    expect(await status()).toBe('draft');
  });

  it('mails nobody when a refresh fails, and fails the job so that it is tried again', async () => {
    const known = await addSubscriber('a-known@example.com');
    await targetSmartList('include', [known]);
    vi.spyOn(ListsController.prototype, 'executeListRefresh').mockRejectedValue(new Error('statement timeout'));

    await expect(send()).rejects.toThrow('statement timeout');

    expect(mailed).toEqual([]);
    expect(await status()).toBe('queuing');
  });

  it('does not refresh the lists of a send that has already started', async () => {
    const refresh = vi.spyOn(ListsController.prototype, 'executeListRefresh');
    const known = await addSubscriber('b-known@example.com');
    await targetSmartList('include', [known]);

    await send({ offset: 1, cursor: 'a-first@example.com' });

    expect(refresh).not.toHaveBeenCalled();
    expect(mailed).toEqual(['b-known@example.com']);
  });
});
