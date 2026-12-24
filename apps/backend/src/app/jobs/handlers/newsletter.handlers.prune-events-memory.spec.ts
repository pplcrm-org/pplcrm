import { sql } from 'kysely';
import { Client } from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import {
  randomId,
  removeWorkspace,
  seedAutomationWorkspace,
  type AutomationWorkspace,
} from '../../lib/test-utils/automation-workspace';
import { handlePruneNewsletterEvents } from './newsletter.handlers';

/**
 * A13-3. After a move to a smaller plan the events of up to 75 days expire on one night. The nightly
 * job must not read all of them into memory at once: the API runs in the same process.
 */
describe('the nightly removal of old newsletter events', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = BaseRepository.dbInstance as any;
  /** The events stay in the database: only counts come back. */
  const MOST_ROWS_AT_ONCE = 1_000;
  const RECIPIENTS = 100;

  let w: AutomationWorkspace;
  let newsletterId: string;

  beforeEach(async () => {
    w = await seedAutomationWorkspace();
    await db.updateTable('tenants').set({ subscription_plan: 'free' }).where('id', '=', w.tenantId).execute();
    newsletterId = randomId();
    await db
      .insertInto('newsletters')
      .values({
        id: newsletterId,
        tenant_id: w.tenantId,
        campaign_id: w.campaignId,
        name: 'Old newsletter',
        subject: 'Hello',
        status: 'sent',
        createdby_id: w.userId,
        updatedby_id: w.userId,
      })
      .execute();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db
      .deleteFrom('background_jobs')
      .where(sql`payload->>'type'`, '=', 'prune_newsletter_events')
      .execute();
    for (const table of ['person_newsletter_engagements', 'newsletter_events', 'newsletters']) {
      await db.deleteFrom(table).where('tenant_id', '=', w.tenantId).execute();
    }
    await removeWorkspace(w);
  });

  /** Stores `count` expired opens, runs the job, and returns the most rows one query brought back. */
  async function mostRowsRead(count: number): Promise<number> {
    await sql`
      INSERT INTO newsletter_events (tenant_id, newsletter_id, email, event_type, sg_event_id, timestamp, created_at)
      SELECT ${w.tenantId}, ${newsletterId}, 'p' || (g % ${RECIPIENTS}::int) || '@example.com', 'open',
        'ev-' || ${newsletterId}::text || '-' || g, now() - interval '40 days', now() - interval '40 days'
      FROM generate_series(1, ${count}::int) g`.execute(db);

    let most = 0;
    const realQuery = Client.prototype.query;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    vi.spyOn(Client.prototype, 'query').mockImplementation(function (this: Client, ...args: any[]) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const result = (realQuery as any).apply(this, args);
      if (typeof result?.then !== 'function') return result;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return result.then((res: any) => {
        most = Math.max(most, res?.rows?.length ?? 0);
        return res;
      });
    });
    await handlePruneNewsletterEvents(db);
    vi.restoreAllMocks();

    const totals = await db
      .selectFrom('person_newsletter_engagements')
      .select([sql<string>`count(*)`.as('recipients'), sql<string>`sum(open_count)`.as('opens')])
      .where('tenant_id', '=', w.tenantId)
      .executeTakeFirstOrThrow();
    expect([Number(totals.recipients), Number(totals.opens)]).toEqual([RECIPIENTS, count]);
    return most;
  }

  it('control: 1,000 expired events are added up and stay below the limit', async () => {
    const most = await mostRowsRead(1_000);
    expect(most).toBeGreaterThan(0); // the query count is seen at all
    expect(most).toBeLessThanOrEqual(MOST_ROWS_AT_ONCE);
  });

  it('30,000 expired events are not read into memory at once', async () => {
    expect(await mostRowsRead(30_000)).toBeLessThanOrEqual(MOST_ROWS_AT_ONCE);
  });
});
