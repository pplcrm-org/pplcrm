import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { DashboardController } from './controller';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test-only: plain inserts of fixture rows
const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

describe('the day a new person is counted on in the dashboard chart (workspace in Toronto time)', () => {
  let tenantId: string;
  let userId: string;

  beforeEach(async () => {
    vi.useFakeTimers({ now: new Date('2026-12-23T17:00:00Z'), toFake: ['Date'] });
    tenantId = rand();
    userId = rand();
    const by = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
    await db.insertInto('tenants').values({ id: tenantId, name: 'Growth' }).execute();
    await db
      .insertInto('authusers')
      .values({ ...by, id: userId, email: `g-${userId}@example.com`, password: 'x', first_name: 'S', verified: true })
      .execute();
    await db
      .insertInto('settings')
      .values({ tenant_id: tenantId, key: 'organization.timezone', value: JSON.stringify('America/Toronto') })
      .execute();
  });

  afterEach(async () => {
    vi.useRealTimers();
    for (const table of ['persons', 'households', 'settings', 'background_jobs', 'dashboard_stats', 'authusers']) {
      await db
        .deleteFrom(table)
        .where('tenant_id', '=', tenantId)
        .execute()
        .catch(() => undefined);
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  const dayOf = async (createdAt: string): Promise<string | undefined> => {
    const by = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
    const household = await db.insertInto('households').values(by).returning('id').executeTakeFirstOrThrow();
    await db
      .insertInto('persons')
      .values({ ...by, household_id: household.id, first_name: 'New', created_at: new Date(createdAt) })
      .execute();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the auth fields getStats reads
    const stats = await new DashboardController().getStats({ tenant_id: tenantId, user_id: userId, name: 'S' } as any);
    return stats.contactsGrowth.find((point) => point.count === 1)?.date;
  };

  it('added at 15:00 on 20 December is counted on 20 December', async () => {
    expect(await dayOf('2026-12-20T20:00:00Z')).toBe('2026-12-20');
  });

  it('added at 21:00 on 20 December is counted on 20 December', async () => {
    expect(await dayOf('2026-12-21T02:00:00Z')).toBe('2026-12-20');
  });

  it('ends with today in the workspace, also when the UTC day has already changed', async () => {
    vi.setSystemTime(new Date('2026-12-24T02:00:00Z'));
    expect(await dayOf('2026-12-24T01:00:00Z')).toBe('2026-12-23');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the auth fields getStats reads
    const stats = await new DashboardController().getStats({ tenant_id: tenantId, user_id: userId, name: 'S' } as any);
    expect(stats.contactsGrowth.map((point) => point.date).slice(-2)).toEqual(['2026-12-22', '2026-12-23']);
    expect(stats.contactsGrowth).toHaveLength(31);
  });

  it('gives every day once when the clocks change within the period', async () => {
    vi.setSystemTime(new Date('2026-11-10T17:00:00Z'));
    // 23:30 on 1 November, the day of 25 hours.
    expect(await dayOf('2026-11-02T04:30:00Z')).toBe('2026-11-01');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the auth fields getStats reads
    const stats = await new DashboardController().getStats({ tenant_id: tenantId, user_id: userId, name: 'S' } as any);
    expect(new Set(stats.contactsGrowth.map((point) => point.date)).size).toBe(31);
  });
});
