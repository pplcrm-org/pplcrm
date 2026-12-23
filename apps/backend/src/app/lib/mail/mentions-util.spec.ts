import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NotificationsRepo } from '../../modules/notifications/repositories/notifications.repo';
import { useTestTransaction } from '../test-utils/db-test-isolation';
import { processMentions } from './mentions-util';
import { TransactionalEmailService } from './transactional-mail.service';
import { TransactionalSendBlockedError } from './transactional-send-guard';

const rand = () => String(Math.floor(Math.random() * 100000000) + 1000000);

/**
 * Delivering @mention notifications used to run every recipient under one try/catch around the
 * whole loop. The first failure — a mail provider fault, or the anti-abuse gate refusing to send
 * for this workspace — therefore abandoned everyone mentioned after that person in the same
 * comment, and logged one line about it.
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

  /** Addresses the run tried to email, in call order. */
  const attempted = (spy: { mock: { calls: Array<[{ to: string }]> } }): string[] =>
    spy.mock.calls.map((call) => call[0].to);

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

  it('notifies everyone mentioned even when the gate refuses the first message it tries', async () => {
    const sendMail = vi
      .spyOn(TransactionalEmailService.prototype, 'sendMail')
      .mockRejectedValue(new TransactionalSendBlockedError('Tenant is suspended — transactional mail withheld.'));

    await run();

    expect(attempted(sendMail).sort()).toEqual([`alice-${aliceId}@example.com`, `bob-${bobId}@example.com`].sort());
  });

  it('carries on to the next recipient after an ordinary delivery failure', async () => {
    const sendMail = vi
      .spyOn(TransactionalEmailService.prototype, 'sendMail')
      .mockRejectedValue(new Error('Postmark 503'));

    await run();

    expect(attempted(sendMail)).toHaveLength(2);
  });

  it('attributes each message to the workspace so a bounce can be traced back to it', async () => {
    const sendMail = vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined);

    await run();

    expect(sendMail.mock.calls.every((call) => call[0].tenant_id === tenantId)).toBe(true);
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
      const sendMail = vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined);
      await processMentions(ctx.trx, tenantId, comment, 'https://app.example/tasks/1', authorId);
      return attempted(sendMail)
        .map((to) => nameOf.get(to) ?? to)
        .sort();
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
    const sendMail = vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined);

    await run();

    expect(attempted(sendMail)).not.toContain(`gone-${goneId}@example.com`);
  });

  it('never notifies a deactivated user, whose access was revoked', async () => {
    await ctx.trx
      .updateTable('authusers')
      .set({ deactivated_at: new Date() })
      .where('tenant_id', '=', tenantId)
      .where('id', '=', aliceId)
      .execute();
    const sendMail = vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined);
    const push = vi.mocked(NotificationsRepo.prototype.pushNotification);

    await run();

    expect(attempted(sendMail)).toEqual([`bob-${bobId}@example.com`]);
    expect(push.mock.calls.map((call) => call[0].user_id)).toEqual([bobId]);
  });
});
