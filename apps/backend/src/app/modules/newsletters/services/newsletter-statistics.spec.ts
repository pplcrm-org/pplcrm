import type { Transaction } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { BaseRepository } from '../../../lib/base.repo';
import { recomputeNewsletterStatistics } from './newsletter-statistics';

const db = BaseRepository.dbInstance;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

/** Long enough for the second delivery to finish when nothing makes it wait for the first. */
const HEAD_START_MS = 1000;

/** A transaction that calls `hook` once, after the stored events were counted and before the totals are written. */
function afterCounting(trx: Transaction<Models>, hook: () => Promise<void>): Transaction<Models> {
  let done = false;
  return trx.withPlugin({
    transformQuery: ({ node }) => node,
    transformResult: async ({ result }) => {
      // The first result with a `delivered` column is the count of the stored events.
      if (!done && result.rows.some((row) => 'delivered' in row)) {
        done = true;
        await hook();
      }
      return result;
    },
  });
}

/** REVIEW12 D2:11, P5:A2 and S3:MAIL-5: the older of two overlapping recounts was stored last. */
describe('two deliveries of webhook events for one newsletter', () => {
  let tenantId: string;
  let userId: string;
  let newsletterId: string;

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    newsletterId = rand();
    const campaignId = rand();
    const by = { createdby_id: userId, updatedby_id: userId };
    await db.insertInto('tenants').values({ id: tenantId, name: 'T' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `user-${userId}@example.com`,
        password: 'password',
        first_name: 'Test',
        last_name: 'User',
        verified: true,
        ...by,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ id: campaignId, tenant_id: tenantId, admin_id: userId, name: 'C', ...by })
      .execute();
    await db
      .insertInto('newsletters')
      .values({
        id: newsletterId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        name: 'N',
        subject: 'Hello',
        status: 'sent',
        send_date: new Date(),
        total_recipients: 10,
        ...by,
      })
      .execute();
    await storeDelivered(db, 'one@example.com');
  });

  afterEach(async () => {
    for (const table of ['newsletter_events', 'newsletters', 'campaigns', 'authusers'] as const) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  async function storeDelivered(on: typeof db, email: string): Promise<void> {
    await on
      .insertInto('newsletter_events')
      .values({
        tenant_id: tenantId,
        newsletter_id: newsletterId,
        email,
        event_type: 'delivered',
        sg_event_id: `ev-${rand()}`,
        timestamp: new Date(),
        created_at: new Date(),
      })
      .execute();
  }

  async function secondDelivery(): Promise<void> {
    await storeDelivered(db, 'two@example.com');
    await db.transaction().execute((trx) => recomputeNewsletterStatistics(trx, tenantId, newsletterId));
  }

  async function deliveredCount(): Promise<number> {
    const row = await db
      .selectFrom('newsletters')
      .select('delivered_count')
      .where('tenant_id', '=', tenantId)
      .where('id', '=', newsletterId)
      .executeTakeFirstOrThrow();
    return Number(row.delivered_count);
  }

  it('counts both when one is recounted after the other (control)', async () => {
    await db.transaction().execute((trx) => recomputeNewsletterStatistics(trx, tenantId, newsletterId));
    await secondDelivery();

    expect(await deliveredCount()).toBe(2);
  });

  it('counts both when they are recounted at the same time', async () => {
    let second: Promise<void> | undefined;
    await db.transaction().execute((trx) =>
      recomputeNewsletterStatistics(
        afterCounting(trx, async () => {
          second = secondDelivery();
          await Promise.race([second, new Promise((resolve) => setTimeout(resolve, HEAD_START_MS))]);
        }),
        tenantId,
        newsletterId,
      ),
    );
    await second;

    expect(await deliveredCount()).toBe(2);
  });

  it('does not make an event of the same newsletter wait until the recount is finished', async () => {
    let stored = false;
    await db.transaction().execute((trx) =>
      recomputeNewsletterStatistics(
        afterCounting(trx, async () => {
          const event = storeDelivered(db, 'three@example.com').then(() => (stored = true));
          await Promise.race([event, new Promise((resolve) => setTimeout(resolve, HEAD_START_MS))]);
          expect(stored).toBe(true);
        }),
        tenantId,
        newsletterId,
      ),
    );
  });
});
