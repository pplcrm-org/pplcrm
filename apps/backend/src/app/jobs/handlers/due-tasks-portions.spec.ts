import { sql } from 'kysely';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { useTestTransaction } from '../../lib/test-utils/db-test-isolation';
import { NotificationsRepo } from '../../modules/notifications/repositories/notifications.repo';
import { checkDueTasks } from './notifications.handlers';

/** The number of due tasks that the daily job reads at a time, over all workspaces. */
const PAGE_SIZE = 500;

const rand = (): string => String(Math.floor(Math.random() * 900_000_000) + 100_000_000);

describe('the tasks-due email when more tasks are due than the job reads at a time', () => {
  const ctx = useTestTransaction();

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('counts every task once, also those with the same due time', async () => {
    const tenantId = rand();
    const userId = rand();
    const total = PAGE_SIZE + 3;
    // Untyped like the sibling specs: the fixtures set only the columns that the test is about.
    const trx: any = ctx.trx;
    await trx.insertInto('tenants').values({ id: tenantId, name: 'Many due' }).execute();
    await trx
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `many-${userId}@example.com`,
        password: 'x',
        first_name: 'Sam',
        verified: true,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await sql`
      INSERT INTO tasks (tenant_id, name, status, assigned_to, due_at, createdby_id, updatedby_id)
      SELECT ${tenantId}, 'Task ' || g, 'todo', ${userId},
        CASE WHEN g <= ${total - 1}::int THEN timestamptz '2001-01-01' ELSE timestamptz '2001-01-02' END,
        ${userId}, ${userId}
      FROM generate_series(1, ${total}::int) g`.execute(ctx.trx);
    vi.spyOn(NotificationsRepo.prototype, 'pushNotification').mockResolvedValue(undefined as never);
    const send = vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined as never);

    await checkDueTasks(ctx.trx);

    const subjects = send.mock.calls
      .filter(([mail]) => mail.to === `many-${userId}@example.com`)
      .map(([mail]) => mail.subject);
    expect(subjects).toEqual([`You have ${total} tasks due or overdue`]);
  });
});
