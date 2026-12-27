import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { runPermanentFailureHooks } from '../../jobs/failure-hooks';
import { BaseRepository } from '../../lib/base.repo';

const db = BaseRepository.dbInstance;
// Untyped like the sibling specs: the fixtures set only the columns that the tests are about.
const fixtures: any = db;
const rand = (): string => String(Math.floor(Math.random() * 900_000_000) + 100_000_000);
const HOUR_MS = 60 * 60 * 1000;

/**
 * What happens when an event could not be delivered to a webhook in all its attempts. A webhook that answers
 * nothing for days is switched off, and the workspace is told; otherwise its Zap has stopped unnoticed.
 */
describe('a webhook whose events are given up', () => {
  let tenantId: string;
  let userId: string;
  let dead: string;
  let healthy: string;

  const addWebhook = async (url: string): Promise<string> => {
    const row = await fixtures
      .insertInto('zapier_subscriptions')
      .values({ tenant_id: tenantId, event_type: 'person_created', webhook_url: url })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  };

  /** One delivery job per given age in hours. */
  const addJobs = (subscriptionId: string, status: 'completed' | 'failed', ages: number[]): Promise<unknown> =>
    fixtures
      .insertInto('background_jobs')
      .values(
        ages.map((hours) => ({
          tenant_id: tenantId,
          queue: 'default',
          status,
          payload: JSON.stringify({ type: 'zapier_trigger', tenant_id: tenantId, subscription_id: subscriptionId }),
          run_at: new Date(),
          updated_at: new Date(Date.now() - hours * HOUR_MS),
        })),
      )
      .execute();

  /** What the worker does after it gave up a delivery job. */
  const giveUp = (subscriptionId: string): Promise<void> =>
    runPermanentFailureHooks({
      cause: 'attempts-exhausted',
      db,
      errorMsg: 'The webhook answered with status 500',
      jobId: '1',
      payload: { type: 'zapier_trigger', tenant_id: tenantId, subscription_id: subscriptionId },
      rowMarkedFailed: true,
    });

  const webhooks = async (): Promise<string[]> => {
    const rows = await db.selectFrom('zapier_subscriptions').select('id').where('tenant_id', '=', tenantId).execute();
    return rows.map((row) => String(row.id)).sort();
  };
  const notices = () =>
    db.selectFrom('notifications').select(['user_id', 'title']).where('tenant_id', '=', tenantId).execute();

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    await fixtures.insertInto('tenants').values({ id: tenantId, name: 'Webhooks' }).execute();
    await fixtures
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `webhooks-${userId}@example.com`,
        password: 'x',
        first_name: 'Sam',
        role: 'owner',
        verified: true,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await db.updateTable('tenants').set({ admin_id: userId }).where('id', '=', tenantId).execute();
    dead = await addWebhook('https://hooks.example.com/dead');
    healthy = await addWebhook('https://hooks.example.com/healthy');
  });

  afterEach(async () => {
    await db.updateTable('tenants').set({ admin_id: null }).where('id', '=', tenantId).execute();
    for (const table of ['background_jobs', 'notifications', 'zapier_subscriptions', 'authusers'] as const) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('is switched off once nothing was delivered for days, and the workspace is told once', async () => {
    await addJobs(dead, 'failed', [100, 90, 80, 70, 60, 50, 40, 1]);

    await giveUp(dead);
    await giveUp(dead);

    expect(await webhooks()).toEqual([healthy]);
    expect((await notices()).map((n) => ({ ...n, user_id: String(n.user_id) }))).toEqual([
      { user_id: userId, title: 'A webhook was switched off' },
    ]);
  });

  it('stays when an event was delivered after most of the failures', async () => {
    await addJobs(dead, 'failed', [100, 90, 80, 70, 60, 50, 40, 1]);
    await addJobs(dead, 'completed', [20]);

    await giveUp(dead);

    expect(await webhooks()).toEqual([dead, healthy].sort());
    expect(await notices()).toEqual([]);
  });
});
