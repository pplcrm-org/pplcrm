import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { useTestTransaction } from '../../lib/test-utils/db-test-isolation';
import { NewslettersController } from './controller';

const rand = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);

/** The hourly buckets of the report name a moment, whatever time zone the database session uses (frontend-a-6). */
describe('newsletter report timeline', () => {
  const ctx = useTestTransaction();
  const internals = BaseRepository as any;
  let pool: unknown;
  let tenantId: string;
  let newsletterId: string;

  async function addOpen(timestamp: string): Promise<void> {
    await ctx.trx
      .insertInto('newsletter_events')
      .values({
        tenant_id: tenantId,
        newsletter_id: newsletterId,
        email: `reader-${rand()}@example.com`,
        event_type: 'open',
        sg_event_id: `timeline-${rand()}`,
        timestamp: new Date(timestamp),
      })
      .execute();
  }

  beforeEach(async () => {
    tenantId = rand();
    newsletterId = rand();
    const userId = rand();
    const campaignId = rand();
    const audit = { createdby_id: userId, updatedby_id: userId };
    // The report reads through the shared pool; this puts it on the connection whose zone is set here.
    pool = internals._db;
    internals._db = ctx.trx;
    await sql`SET LOCAL TIME ZONE 'America/Toronto'`.execute(ctx.trx);

    await ctx.trx
      .insertInto('tenants')
      .values({ id: tenantId, name: 'Timeline Tenant' } as any)
      .execute();
    await ctx.trx
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `timeline-${userId}@example.com`,
        password: 'password',
        first_name: 'Test',
        last_name: 'User',
        verified: true,
        ...audit,
      } as any)
      .execute();
    await ctx.trx
      .insertInto('campaigns')
      .values({ id: campaignId, tenant_id: tenantId, admin_id: userId, name: 'Office', ...audit } as any)
      .execute();
    await ctx.trx
      .insertInto('newsletters')
      .values({
        id: newsletterId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        name: 'Timeline newsletter',
        subject: 'Hello',
        status: 'sent',
        send_date: new Date('2026-03-01T14:30:00Z'),
        ...audit,
      } as any)
      .execute();
  });

  afterEach(() => {
    internals._db = pool;
  });

  const getReport = (): ReturnType<NewslettersController['getReport']> =>
    new NewslettersController().getReport(tenantId, newsletterId);

  it('gives each bucket as the start of its hour in UTC', async () => {
    await addOpen('2026-03-01T14:45:00Z');
    await addOpen('2026-03-01T14:59:59Z');
    await addOpen('2026-03-01T15:00:00Z');

    const report = await getReport();

    expect(report.timeline).toEqual([
      { time: '2026-03-01T14:00:00Z', opens: 2, clicks: 0 },
      { time: '2026-03-01T15:00:00Z', opens: 1, clicks: 0 },
    ]);
  });

  it('counts an open just inside 24 hours and leaves out one just outside', async () => {
    await addOpen('2026-03-02T14:10:00Z');
    await addOpen('2026-03-02T15:10:00Z');

    expect((await getReport()).opens_in_24h_pct).toBe(50);
  });
});
