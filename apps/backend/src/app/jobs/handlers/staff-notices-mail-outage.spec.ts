import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { useTestTransaction } from '../../lib/test-utils/db-test-isolation';
import { NotificationsRepo } from '../../modules/notifications/repositories/notifications.repo';
import { handleNotifyDonorPledgeCancelled } from './donor-portal.handlers';
import { handleProcessMentions } from './notifications.handlers';

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

/**
 * A notice to several staff members while the mail provider does not answer: everyone's email must
 * stay queued, so that it is sent later, and a second try of the job must not repeat a notice.
 */
describe('staff notices while the mail provider does not answer', () => {
  const ctx = useTestTransaction();
  let tenantId: string;
  let authorId: string;
  let staffIds: string[];

  beforeEach(async () => {
    vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockRejectedValue(new Error('Postmark 503'));
    tenantId = rand();
    authorId = rand();
    staffIds = [rand(), rand()];
    await ctx.trx.insertInto('tenants').values({ id: tenantId, name: 'Outage' }).execute();
    for (const [index, id] of [authorId, ...staffIds].entries()) {
      await ctx.trx
        .insertInto('authusers')
        .values({
          id,
          tenant_id: tenantId,
          email: `staff-${id}@example.com`,
          password: 'password',
          first_name: ['Author', 'Alice', 'Bob'][index] ?? 'Staff',
          role: id === authorId ? 'user' : 'admin',
          verified: true,
          createdby_id: id,
          updatedby_id: id,
        })
        .execute();
    }
  });
  afterEach(() => vi.restoreAllMocks());

  const mention = (): Promise<void> =>
    handleProcessMentions(
      {
        type: 'process_mentions',
        tenant_id: tenantId,
        commentText: 'Hi @alice and @bob',
        commentLink: 'https://app.example.com/tasks/1',
        authorId,
      },
      ctx.trx,
    );

  const cancelledPledge = async (): Promise<void> => {
    const campaign = await ctx.trx
      .insertInto('campaigns')
      .values({
        tenant_id: tenantId,
        admin_id: authorId,
        name: 'Office',
        createdby_id: authorId,
        updatedby_id: authorId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const pledge = await ctx.trx
      .insertInto('donation_pledges')
      .values({
        tenant_id: tenantId,
        campaign_id: campaign.id,
        first_name: 'Dana',
        last_name: 'Donor',
        stripe_subscription_id: `sub_mock_${rand()}`,
        monthly_amount: 2500,
        status: 'cancelled',
        cancelled_at: new Date(),
        createdby_id: authorId,
        updatedby_id: authorId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await handleNotifyDonorPledgeCancelled(
      { type: 'notify-donor-pledge-cancelled', tenant_id: tenantId, pledge_id: String(pledge.id), source: 'portal' },
      ctx.trx,
    );
  };

  it.each([
    ['a mention in a comment', mention],
    ['a cancelled monthly gift', cancelledPledge],
  ])('keeps the email of every recipient queued: %s', async (_what, notify) => {
    await notify();

    const jobs = await ctx.trx
      .selectFrom('background_jobs')
      .select(['payload', 'status'])
      .where('tenant_id', '=', tenantId)
      .execute();
    expect(jobs.map((job) => job.status)).toEqual(['pending', 'pending']);
    for (const id of staffIds) expect(JSON.stringify(jobs)).toContain(`staff-${id}@example.com`);
    const bells = await ctx.trx
      .selectFrom('notifications')
      .select('user_id')
      .where('tenant_id', '=', tenantId)
      .execute();
    expect(bells.map((bell) => String(bell.user_id)).sort()).toEqual([...staffIds].sort());
  });

  it.each([
    ['a mention in a comment', mention],
    ['a cancelled monthly gift', cancelledPledge],
  ])('fails when a notice cannot be stored, so that the job is tried again: %s', async (_what, notify) => {
    vi.spyOn(NotificationsRepo.prototype, 'pushNotification').mockRejectedValue(new Error('connection lost'));
    await expect(notify()).rejects.toThrow('connection lost');
  });
});
