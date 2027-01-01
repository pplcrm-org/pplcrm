import { beforeEach, describe, expect, it } from 'vitest';

import { useTestTransaction } from '../../../lib/test-utils/db-test-isolation';
import { NotificationsRepo } from './notifications.repo';

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
const DAY_MS = 24 * 60 * 60 * 1000;

interface Seeded {
  tenantId: string;
  userId: string;
}

describe('NotificationsRepo.getUrgentUnread', () => {
  const ctx = useTestTransaction();
  const repo = new NotificationsRepo();
  let own: Seeded;

  async function addUser(tenantId: string): Promise<Seeded> {
    const userId = rand();
    await ctx.trx
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `urgent-${userId}@example.com`,
        password: 'x',
        first_name: 'Test',
        last_name: 'User',
        verified: true,
        createdby_id: userId,
        updatedby_id: userId,
      } as any)
      .execute();
    return { tenantId, userId };
  }

  async function addTenant(): Promise<Seeded> {
    const tenantId = rand();
    await ctx.trx
      .insertInto('tenants')
      .values({ id: tenantId, name: 'Urgent' } as any)
      .execute();
    return addUser(tenantId);
  }

  async function notify(to: Seeded, title: string, type: string, more: { read?: boolean; ageMs?: number } = {}) {
    await ctx.trx
      .insertInto('notifications')
      .values({
        tenant_id: to.tenantId,
        user_id: to.userId,
        title,
        message: 'm',
        type,
        read: more.read ?? false,
        created_at: new Date(Date.now() - (more.ageMs ?? 0)),
      })
      .execute();
  }

  const titles = async (): Promise<string[]> =>
    (await repo.getUrgentUnread(own.tenantId, own.userId, ctx.trx)).map((n) => n.title);

  beforeEach(async () => {
    own = await addTenant();
  });

  it('returns unread urgent types, newest first, and leaves out news and read ones', async () => {
    await notify(own, 'older', 'warning', { ageMs: 1000 });
    await notify(own, 'newer', 'volunteer_approval');
    await notify(own, 'news', 'info');
    await notify(own, 'task', 'task');
    await notify(own, 'read', 'warning', { read: true });
    expect(await titles()).toEqual(['newer', 'older']);
  });

  it('leaves out one older than 7 days', async () => {
    await notify(own, 'inside', 'warning', { ageMs: 7 * DAY_MS - 60_000 });
    await notify(own, 'outside', 'warning', { ageMs: 7 * DAY_MS + 60_000 });
    expect(await titles()).toEqual(['inside']);
  });

  it('never returns those of a colleague or of another workspace', async () => {
    await notify(await addUser(own.tenantId), 'colleague', 'warning');
    await notify(await addTenant(), 'other workspace', 'warning');
    expect(await titles()).toEqual([]);
  });
});
