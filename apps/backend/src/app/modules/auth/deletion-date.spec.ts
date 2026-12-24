import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { hashPassword } from '../../lib/password-hash';
import { hashToken } from '../../lib/token-hash';
import { AuthRouter } from './trpc.router';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test-only: plain inserts of fixture rows
const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
const PASSWORD = 'Correct-Horse-Battery-42!';

describe('the deletion time printed in the "scheduled for deletion" emails', () => {
  let tenantId: string;
  let userId: string;
  let processZone: string | undefined;

  beforeEach(async () => {
    processZone = process.env['TZ'];
    process.env['TZ'] = 'UTC'; // as in production (apps/backend/Dockerfile)
    // 22:00 on 23 December 2026 in Toronto.
    vi.useFakeTimers({ now: new Date('2026-12-24T03:00:00Z'), toFake: ['Date'] });
    tenantId = rand();
    userId = rand();
    await db.insertInto('tenants').values({ id: tenantId, name: 'Deletion', approval_status: 'approved' }).execute();
    await db
      .insertInto('settings')
      .values({ tenant_id: tenantId, key: 'organization.timezone', value: JSON.stringify('America/Toronto') })
      .execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `deletion-${userId}@example.com`,
        password: await hashPassword(PASSWORD),
        first_name: 'Owner',
        verified: true,
        role: 'owner',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await db
      .insertInto('sessions')
      .values({
        session_id: hashToken(`deletion-${tenantId}`),
        user_id: userId,
        tenant_id: tenantId,
        ip_address: '127.0.0.1',
        status: 'active',
        expires_at: new Date(Date.now() + 3_600_000),
      })
      .execute();
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    if (processZone === undefined) delete process.env['TZ'];
    else process.env['TZ'] = processZone;
    for (const table of ['background_jobs', 'user_activity', 'sessions', 'settings', 'authusers']) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  type Caller = ReturnType<typeof AuthRouter.createCaller>;

  const mailText = async (schedule: (caller: Caller) => Promise<unknown>): Promise<string> => {
    const enqueue = vi.spyOn(TransactionalEmailService.prototype, 'enqueueMail').mockResolvedValue(undefined);
    await schedule(
      AuthRouter.createCaller({
        auth: { tenant_id: tenantId, user_id: userId, session_id: `deletion-${tenantId}`, role: 'owner' },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the context fields this procedure reads
      } as any),
    );
    const mail = enqueue.mock.calls[0]?.[0];
    return `${mail?.text}\n${String(mail?.html)}`;
  };

  it('gives the time at which the workspace is removed on its own clock, with the zone named', async () => {
    const mail = await mailText((caller) =>
      caller.scheduleTenantDeletion({ reauth: { method: 'password', password: PASSWORD } }),
    );
    expect(mail.split('Fri, Jan 22, 2027, 10:00 PM EST')).toHaveLength(3);
  });

  it("gives the day on which a user's account is removed as the workspace counts days, with the month as a word", async () => {
    await db
      .insertInto('authusers')
      .values({
        tenant_id: tenantId,
        email: `second-${userId}@example.com`,
        password: 'x',
        first_name: 'Second',
        verified: true,
        role: 'owner',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    const mail = await mailText((caller) => caller.scheduleAccountDeletion());
    expect(mail.split('Fri, Jan 22, 2027')).toHaveLength(3);
  });
});
