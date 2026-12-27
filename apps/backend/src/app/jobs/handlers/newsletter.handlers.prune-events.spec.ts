import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { scheduleNextRun } from '../../lib/jobs/reschedule';
import { NewslettersController } from '../../modules/newsletters/controller';
import { recomputeNewsletterStatistics } from '../../modules/newsletters/services/newsletter-statistics';
import { handlePruneNewsletterEvents } from './newsletter.handlers';

// The daily job queues its own next run; that row would outlive this file.
vi.mock('../../lib/jobs/reschedule', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scheduleNextRun: vi.fn(() => Promise.resolve()),
}));

const rand = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);
const DAY_MS = 86_400_000;
const LINK = 'https://example.org/donate';

/**
 * The daily job folds old newsletter events into one row per address and deletes them. A webhook
 * request recalculates the newsletter's totals, and may arrive after that: people open old mail.
 */
describe('newsletter totals after old events are pruned', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test-only access to the shared Kysely handle
  const db = (BaseRepository as any)._db;
  let tenantId: string;
  let newsletterId: string;

  beforeEach(async () => {
    tenantId = rand();
    newsletterId = rand();
    const userId = rand();
    const campaignId = rand();
    const by = { createdby_id: userId, updatedby_id: userId };
    // No plan: events are kept for 15 days.
    await db.insertInto('tenants').values({ id: tenantId, name: 'Prune' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `prune-${userId}@example.com`,
        password: 'x',
        first_name: 'P',
        last_name: 'R',
        verified: true,
        ...by,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ id: campaignId, tenant_id: tenantId, admin_id: userId, name: 'Office', ...by })
      .execute();
    await db
      .insertInto('newsletters')
      .values({
        id: newsletterId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        name: 'June',
        subject: 'June',
        status: 'sent',
        total_recipients: 10,
        send_date: new Date(Date.now() - 20 * DAY_MS),
        ...by,
      })
      .execute();
  });

  afterEach(async () => {
    for (const table of [
      'newsletter_events',
      'person_newsletter_engagements',
      'newsletters',
      'campaigns',
      'authusers',
    ]) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  async function addEvent(email: string, type: string, ageDays: number, extra: object = {}): Promise<void> {
    const at = new Date(Date.now() - ageDays * DAY_MS);
    await db
      .insertInto('newsletter_events')
      .values({
        tenant_id: tenantId,
        newsletter_id: newsletterId,
        email,
        event_type: type,
        sg_event_id: `sg-${rand()}-${rand()}`,
        timestamp: at,
        created_at: at,
        ...extra,
      })
      .execute();
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test transaction from the untyped handle
  const recompute = () =>
    db.transaction().execute((trx: any) => recomputeNewsletterStatistics(trx, tenantId, newsletterId));
  const totals = async () => {
    const row = await db.selectFrom('newsletters').selectAll().where('id', '=', newsletterId).executeTakeFirstOrThrow();
    return {
      delivered: row.delivered_count,
      bounced: row.bounce_count,
      opens: row.unique_opens,
      clicks: row.unique_clicks,
      unsubscribes: row.unsubscribe_count,
      spam: row.spam_complaint_count,
      openRate: Number(row.open_rate),
      clickRate: Number(row.click_rate),
      links: row.top_links,
    };
  };
  const eventCount = async () =>
    (await db.selectFrom('newsletter_events').select('id').where('tenant_id', '=', tenantId).execute()).length;

  /** Four delivered, three opened, two clicked, one bounced, one left, one complained; then pruned. */
  async function sendAndPrune(): Promise<void> {
    for (const name of ['a', 'b', 'c', 'd']) await addEvent(`${name}@example.org`, 'delivered', 20);
    for (const name of ['a', 'b', 'c']) await addEvent(`${name}@example.org`, 'open', 20);
    for (const name of ['a', 'b']) await addEvent(`${name}@example.org`, 'click', 20, { url: LINK });
    await addEvent('e@example.org', 'bounce', 20, { bounce_type: 'bounce' });
    await addEvent('c@example.org', 'unsubscribe', 20);
    await addEvent('d@example.org', 'spamreport', 20);
    await recompute();
    await handlePruneNewsletterEvents(db);
    expect(await eventCount()).toBe(0);
  }

  it('keeps every total when someone who had opened it opens it again', async () => {
    await sendAndPrune();
    const before = await totals();
    expect(before).toEqual({
      delivered: 4,
      bounced: 1,
      opens: 3,
      clicks: 2,
      unsubscribes: 1,
      spam: 1,
      openRate: 30,
      clickRate: 20,
      links: [{ url: LINK, clicks: 2 }],
    });

    await addEvent('A@example.org', 'open', 0);
    await recompute();
    expect(await totals()).toEqual(before);
  });

  it('replaces the number of accepted messages with the number delivered on a recent send', async () => {
    await db
      .updateTable('newsletters')
      .set({ delivered_count: 10, send_date: new Date() })
      .where('id', '=', newsletterId)
      .execute();
    await addEvent('a@example.org', 'delivered', 0);
    await addEvent('b@example.org', 'bounce', 0, { bounce_type: 'bounce' });
    await recompute();
    expect(await totals()).toMatchObject({ delivered: 1, bounced: 1 });
  });

  it('goes on with the next workspace when one cannot be pruned, then ends as failed', async () => {
    await addEvent('a@example.org', 'open', 20);
    // The run sees two workspaces, and the first cannot be read. The second is the one of this test.
    const visited = [
      { id: 'broken', subscription_plan: null },
      { id: tenantId, subscription_plan: null },
    ];
    const seen = new Proxy(db, {
      get(target, prop): unknown {
        if (prop === 'selectFrom') return () => ({ select: () => ({ execute: () => Promise.resolve(visited) }) });
        const value: unknown = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });

    vi.mocked(scheduleNextRun).mockClear();

    await expect(handlePruneNewsletterEvents(seen)).rejects.toThrow(
      'Removing old newsletter events failed for 1 workspace(s): broken',
    );

    expect(await eventCount()).toBe(0);
    expect(scheduleNextRun).toHaveBeenCalledTimes(1);
  });

  it('adds someone who opens and clicks it for the first time', async () => {
    await sendAndPrune();
    await addEvent('d@example.org', 'open', 0);
    await addEvent('d@example.org', 'click', 0, { url: 'https://example.org/new' });
    await recompute();
    expect(await totals()).toMatchObject({
      delivered: 4,
      opens: 4,
      clicks: 3,
      openRate: 40,
      clickRate: 30,
      links: [
        { url: LINK, clicks: 2 },
        { url: 'https://example.org/new', clicks: 1 },
      ],
    });
  });

  it('does not count a spam complaint as an unsubscribe in the report', async () => {
    await sendAndPrune();
    const report = await new NewslettersController().getReport(tenantId, newsletterId);
    expect([report.unsubscribes.total, report.spam_reports.total]).toEqual([1, 1]);
  });

  it('keeps a temporary bounce apart from a permanent one', async () => {
    await addEvent('soft@example.org', 'bounce', 20, { bounce_type: 'blocked' });
    await addEvent('hard@example.org', 'bounce', 20, { bounce_type: 'bounce' });
    await addEvent('unknown@example.org', 'bounce', 20);
    await handlePruneNewsletterEvents(db);

    const rows = await db
      .selectFrom('person_newsletter_engagements')
      .select(['email', 'hard_bounced', 'soft_bounced'])
      .where('tenant_id', '=', tenantId)
      .orderBy('email')
      .execute();
    expect(rows).toEqual([
      { email: 'hard@example.org', hard_bounced: true, soft_bounced: false },
      { email: 'soft@example.org', hard_bounced: false, soft_bounced: true },
      { email: 'unknown@example.org', hard_bounced: true, soft_bounced: false },
    ]);
  });
});
