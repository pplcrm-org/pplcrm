import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BadRequestError, ConflictError } from '../../errors/app-errors';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { useTestTransaction } from '../../lib/test-utils/db-test-isolation';
import { NewslettersController } from '../../modules/newsletters/controller';
import { handleProcessScheduledNewsletters } from './newsletter.handlers';

// The cron re-queues itself through scheduleNextRun, which opens its own transaction; that cannot
// run inside this test's transaction. The rescheduling is not what this spec is about.
vi.mock('../../lib/jobs/reschedule', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/jobs/reschedule')>();
  return { ...actual, scheduleNextRun: vi.fn().mockResolvedValue(undefined) };
});

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 1000000);

/**
 * When a scheduled newsletter cannot be sent, it goes back to drafts and someone is told.
 *
 * The notice used to go to the newsletter's last editor whoever they were. A deactivated or deleted
 * editor was emailed workspace news they can no longer act on, and no active user learned the
 * newsletter did not go out. The bell entry also had no link. Now the last editor is told if they
 * are still a live member; otherwise the workspace's owner is.
 */
describe('scheduled newsletter "not sent" notice', () => {
  const ctx = useTestTransaction();
  let tenantId: string;
  let ownerId: string;
  let editorId: string;
  let newsletterId: string;
  let enqueueMail: ReturnType<typeof vi.spyOn<TransactionalEmailService, 'enqueueMail'>>;

  const addUser = async (id: string, role: string, firstName: string): Promise<void> => {
    await ctx.trx
      .insertInto('authusers')
      .values({
        id,
        tenant_id: tenantId,
        email: `${firstName.toLowerCase()}-${id}@example.com`,
        password: 'password',
        first_name: firstName,
        last_name: 'Tester',
        role,
        verified: true,
        createdby_id: id,
        updatedby_id: id,
      })
      .execute();
  };

  /** Bell entries written for this test's workspace. */
  const notices = () =>
    ctx.trx
      .selectFrom('notifications')
      .select(['user_id', 'link', 'title'])
      .where('tenant_id', '=', tenantId)
      .execute();

  /** Addresses the notice email went to, for this test's workspace only. */
  const emailedTo = (): string[] =>
    enqueueMail.mock.calls.filter((call) => call[0].tenant_id === tenantId).map((call) => call[0].to);

  beforeEach(async () => {
    tenantId = rand();
    ownerId = rand();
    editorId = rand();
    newsletterId = rand();
    const campaignId = rand();

    await ctx.trx.insertInto('tenants').values({ id: tenantId, name: 'Scheduled Notice Tenant' }).execute();
    await addUser(ownerId, 'owner', 'Olive');
    await addUser(editorId, 'user', 'Eddie');
    await ctx.trx
      .insertInto('campaigns')
      .values({
        id: campaignId,
        tenant_id: tenantId,
        admin_id: ownerId,
        name: 'Office',
        kind: 'office',
        createdby_id: ownerId,
        updatedby_id: ownerId,
      })
      .execute();
    await ctx.trx
      .insertInto('newsletters')
      .values({
        id: newsletterId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        name: 'Spring update',
        subject: 'Hello',
        html_content: '<p>Hi</p>',
        status: 'scheduled',
        send_date: new Date(Date.now() - 60_000),
        createdby_id: ownerId,
        updatedby_id: editorId,
      })
      .execute();

    // The cron reads every workspace. Anything that is not this test's newsletter is reported as
    // already claimed, which the cron skips without writing; this test's newsletter is refused.
    vi.spyOn(NewslettersController.prototype, 'sendNewsletter').mockImplementation(async (_tenant, id) => {
      if (id !== newsletterId) throw new ConflictError('not this test');
      throw new BadRequestError('The sender address is not verified.');
    });
    enqueueMail = vi.spyOn(TransactionalEmailService.prototype, 'enqueueMail').mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('tells the last editor, and the bell entry opens the draft', async () => {
    await handleProcessScheduledNewsletters(ctx.trx);

    expect(await notices()).toEqual([
      { user_id: editorId, link: `/newsletters/${newsletterId}/edit`, title: 'Scheduled newsletter not sent' },
    ]);
    expect(emailedTo()).toEqual([`eddie-${editorId}@example.com`]);
  });

  it.each([['deactivated_at'], ['deleted_at']] as const)(
    'tells the workspace owner instead when the last editor has %s set',
    async (column) => {
      await ctx.trx
        .updateTable('authusers')
        .set({ [column]: new Date() })
        .where('tenant_id', '=', tenantId)
        .where('id', '=', editorId)
        .execute();

      await handleProcessScheduledNewsletters(ctx.trx);

      expect((await notices()).map((n) => n.user_id)).toEqual([ownerId]);
      expect(emailedTo()).toEqual([`olive-${ownerId}@example.com`]);
    },
  );

  describe('when the planned time is long past', () => {
    const SIX_HOURS_MS = 6 * 60 * 60_000;
    const NOW = new Date('2026-06-01T12:00:00.000Z');

    const planFor = (lateMs: number): Promise<unknown> =>
      ctx.trx
        .updateTable('newsletters')
        .set({ send_date: new Date(NOW.getTime() - lateMs) })
        .where('tenant_id', '=', tenantId)
        .where('id', '=', newsletterId)
        .execute();
    const newsletter = () =>
      ctx.trx
        .selectFrom('newsletters')
        .select(['status', 'send_date'])
        .where('tenant_id', '=', tenantId)
        .where('id', '=', newsletterId)
        .executeTakeFirstOrThrow();
    const sendsStarted = (): number =>
      vi.mocked(NewslettersController.prototype.sendNewsletter).mock.calls.filter(([, id]) => id === newsletterId)
        .length;

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'], now: NOW });
      vi.mocked(NewslettersController.prototype.sendNewsletter).mockImplementation(async (_tenant, id) => {
        if (id !== newsletterId) throw new ConflictError('not this test');
        return undefined as never;
      });
    });
    afterEach(() => vi.useRealTimers());

    it('still starts the send exactly six hours late', async () => {
      await planFor(SIX_HOURS_MS);
      await handleProcessScheduledNewsletters(ctx.trx);
      expect(sendsStarted()).toBe(1);
      expect(await notices()).toEqual([]);
    });

    it('does not start it later than that: it is a draft again and the person who scheduled it is told', async () => {
      await planFor(SIX_HOURS_MS + 1);
      await handleProcessScheduledNewsletters(ctx.trx);

      expect(sendsStarted()).toBe(0);
      expect(await newsletter()).toEqual({ status: 'draft', send_date: null });
      expect((await notices()).map((n) => n.user_id)).toEqual([editorId]);
      expect(emailedTo()).toEqual([`eddie-${editorId}@example.com`]);
      const mail = enqueueMail.mock.calls.find((call) => call[0].tenant_id === tenantId)?.[0];
      expect(mail?.text).toContain('within 6 hours of that time');
    });
  });

  describe('when starting the send fails for a reason that is not a refusal', () => {
    const newsletter = () =>
      ctx.trx
        .selectFrom('newsletters')
        .select(['status', 'send_date'])
        .where('tenant_id', '=', tenantId)
        .where('id', '=', newsletterId)
        .executeTakeFirstOrThrow();

    beforeEach(() => {
      vi.spyOn(NewslettersController.prototype, 'sendNewsletter').mockImplementation(async (_tenant, id) => {
        if (id !== newsletterId) throw new ConflictError('not this test');
        throw new Error('timeout exceeded when trying to connect');
      });
    });

    it('stays scheduled for the next run, and tells nobody', async () => {
      await handleProcessScheduledNewsletters(ctx.trx);

      expect((await newsletter()).status).toBe('scheduled');
      expect(await notices()).toEqual([]);
    });

    it('goes back to draft an hour after its send time, without showing the internal error', async () => {
      await ctx.trx
        .updateTable('newsletters')
        .set({ send_date: new Date(Date.now() - 61 * 60_000) })
        .where('tenant_id', '=', tenantId)
        .where('id', '=', newsletterId)
        .execute();

      await handleProcessScheduledNewsletters(ctx.trx);

      expect(await newsletter()).toMatchObject({ status: 'draft', send_date: null });
      const mail = enqueueMail.mock.calls.find((call) => call[0].tenant_id === tenantId)?.[0];
      expect(mail?.text).toContain('Something went wrong on our side');
      expect(mail?.text).not.toContain('timeout exceeded');
    });
  });
});
