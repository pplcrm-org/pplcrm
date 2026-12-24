import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NotificationsRepo } from '../../modules/notifications/repositories/notifications.repo';
import { useTestTransaction } from '../test-utils/db-test-isolation';
import { processMentions } from './mentions-util';
import { TransactionalEmailService } from './transactional-mail.service';

const rand = () => String(Math.floor(Math.random() * 100000000) + 1000000);

/**
 * Each person's email is a queued job of its own, stored in the same transaction as the notices. So a
 * mail provider that does not answer holds up one person's email only, the job tries it again, and
 * nothing is sent or shown twice.
 */
describe('processMentions', () => {
  const ctx = useTestTransaction();
  let tenantId: string;
  let authorId: string;
  let aliceId: string;
  let bobId: string;

  const addUser = async (id: string, firstName: string, email: string, deletedAt: Date | null = null) => {
    await ctx.trx
      .insertInto('authusers')
      .values({
        id,
        tenant_id: tenantId,
        email,
        password: 'password',
        first_name: firstName,
        last_name: 'Tester',
        role: 'user',
        verified: true,
        deleted_at: deletedAt,
        createdby_id: id,
        updatedby_id: id,
      })
      .execute();
  };

  const queuedMails = async (): Promise<{ to: string; tenant_id: string; audience: string }[]> => {
    const jobs = await ctx.trx
      .selectFrom('background_jobs')
      .select('payload')
      .where('tenant_id', '=', tenantId)
      .orderBy('id')
      .execute();
    return jobs.map((job) => (typeof job.payload === 'string' ? JSON.parse(job.payload) : job.payload));
  };

  /** Addresses an email is queued for. */
  const mailedTo = async (): Promise<string[]> => (await queuedMails()).map((mail) => mail.to);

  const run = () =>
    processMentions(
      ctx.trx,
      tenantId,
      'Hey @alice and @bob, please take a look',
      'https://app.example/tasks/1',
      authorId,
    );

  beforeEach(async () => {
    tenantId = rand();
    authorId = rand();
    aliceId = rand();
    bobId = rand();

    await ctx.trx.insertInto('tenants').values({ id: tenantId, name: 'Mentions Tenant' }).execute();
    await addUser(authorId, 'Author', `author-${authorId}@example.com`);
    await addUser(aliceId, 'Alice', `alice-${aliceId}@example.com`);
    await addUser(bobId, 'Bob', `bob-${bobId}@example.com`);

    // In-app notifications write through their own repository on the shared connection, which
    // would escape this test's transaction. They are not what these tests are about.
    vi.spyOn(NotificationsRepo.prototype, 'pushNotification').mockResolvedValue(undefined as never);
  });

  // Without this, vi.spyOn hands back the same spy on the next test and its recorded calls carry
  // over, so a per-recipient assertion silently counts the previous test's messages too.
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('queues one email per person, which is sent and tried again apart from the others', async () => {
    const sendMail = vi
      .spyOn(TransactionalEmailService.prototype, 'sendMail')
      .mockRejectedValue(new Error('Postmark 503'));

    await run();

    expect((await mailedTo()).sort()).toEqual([`alice-${aliceId}@example.com`, `bob-${bobId}@example.com`].sort());
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('attributes each message to the workspace so a bounce can be traced back to it', async () => {
    await run();

    for (const mail of await queuedMails()) expect(mail).toMatchObject({ tenant_id: tenantId, audience: 'staff' });
  });

  it('fails when the database fails, so that the job is tried again', async () => {
    vi.mocked(NotificationsRepo.prototype.pushNotification).mockRejectedValueOnce(new Error('connection lost'));

    await expect(run()).rejects.toThrow('connection lost');
  });

  // Sweep finding mail-jobs-8: only a plain first name followed by a space or a comma was recognised.
  describe('recognises who is mentioned', () => {
    const mentionedIn = async (comment: string, users: Record<string, string>): Promise<string[]> => {
      const nameOf = new Map([[`alice-${aliceId}@example.com`, 'alice']]);
      for (const [emailName, firstName] of Object.entries(users)) {
        const id = rand();
        await addUser(id, firstName, `${emailName}@${id}.example.com`);
        nameOf.set(`${emailName}@${id}.example.com`, emailName);
      }
      await processMentions(ctx.trx, tenantId, comment, 'https://app.example/tasks/1', authorId);
      return (await mailedTo()).map((to) => nameOf.get(to) ?? to).sort();
    };

    it('at the end of a sentence, and with a space or an accent in the name', async () => {
      const users = { m1: 'Mary', m2: 'Mary Ann', j1: 'José' };
      expect(await mentionedIn('Thanks @alice. Also @Mary Ann and @José', users)).toEqual(['alice', 'j1', 'm2']);
    });

    it('by the longest name that fits, not by its first part', async () => {
      const users = { 'sarah.jones': 'Sal', s1: 'Sarah' };
      expect(await mentionedIn('Ask @sarah.jones', users)).toEqual(['sarah.jones']);
    });

    it('not inside a longer word or an email address', async () => {
      expect(await mentionedIn('@alicent wrote to x@alice.com', {})).toEqual([]);
    });
  });

  it('never emails a user whose account was deleted', async () => {
    // Deleted accounts keep their row for foreign-key integrity with their identity scrubbed.
    const goneId = rand();
    await addUser(goneId, 'Alice', `gone-${goneId}@example.com`, new Date());

    await run();

    expect(await mailedTo()).not.toContain(`gone-${goneId}@example.com`);
  });

  it('never notifies a deactivated user, whose access was revoked', async () => {
    await ctx.trx
      .updateTable('authusers')
      .set({ deactivated_at: new Date() })
      .where('tenant_id', '=', tenantId)
      .where('id', '=', aliceId)
      .execute();
    const push = vi.mocked(NotificationsRepo.prototype.pushNotification);

    await run();

    expect(await mailedTo()).toEqual([`bob-${bobId}@example.com`]);
    expect(push.mock.calls.map((call) => call[0].user_id)).toEqual([bobId]);
  });
});
