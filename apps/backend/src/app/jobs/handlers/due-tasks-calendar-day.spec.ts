import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { useTestTransaction } from '../../lib/test-utils/db-test-isolation';
import { NotificationsRepo } from '../../modules/notifications/repositories/notifications.repo';
import { checkDueTasks } from './notifications.handlers';

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

describe('the tasks-due email lists the tasks whose due day has come in the workspace', () => {
  const ctx = useTestTransaction();
  let tenantId: string;
  let userId: string;
  let processZone: string | undefined;

  beforeEach(async () => {
    // Production sets TZ=UTC (apps/backend/Dockerfile).
    processZone = process.env['TZ'];
    process.env['TZ'] = 'UTC';
    tenantId = rand();
    userId = rand();
    await ctx.trx.insertInto('tenants').values({ id: tenantId, name: 'Due' }).execute();
    await ctx.trx
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `due-${userId}@example.com`,
        password: 'password',
        first_name: 'Staff',
        verified: true,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    if (processZone === undefined) delete process.env['TZ'];
    else process.env['TZ'] = processZone;
  });

  const setZone = async (zone: string): Promise<void> => {
    await ctx.trx
      .insertInto('settings')
      .values({
        tenant_id: tenantId,
        key: 'organization.timezone',
        value: JSON.stringify(zone),
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
  };

  const mailsAt = async (now: string, dueAt: string): Promise<number> => {
    vi.useFakeTimers({ now: new Date(now), toFake: ['Date'] });
    await ctx.trx
      .insertInto('tasks')
      .values({
        tenant_id: tenantId,
        name: 'Call the venue',
        status: 'todo',
        assigned_to: userId,
        due_at: new Date(dueAt),
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    vi.spyOn(NotificationsRepo.prototype, 'pushNotification').mockResolvedValue(undefined as never);
    const send = vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined as never);
    await checkDueTasks(ctx.trx);
    return send.mock.calls.filter(([mail]) => mail.to === `due-${userId}@example.com`).length;
  };

  it('lists a task on its due day', async () => {
    expect(await mailsAt('2026-12-23T08:00:00Z', '2026-12-23T00:00:00Z')).toBe(1);
  });

  it('lists a task stored at another hour of its due day', async () => {
    expect(await mailsAt('2026-12-23T08:00:00Z', '2026-12-23T12:00:00Z')).toBe(1);
  });

  it('leaves out a task due tomorrow in the evening in Toronto, when the UTC day has already changed', async () => {
    expect(await mailsAt('2026-12-24T00:30:00Z', '2026-12-24T00:00:00Z')).toBe(0);
  });

  it('lists a task in a workspace in Auckland, where its due day has begun before the UTC day', async () => {
    await setZone('Pacific/Auckland');
    expect(await mailsAt('2026-12-22T19:00:00Z', '2026-12-23T00:00:00Z')).toBe(1);
  });
});
