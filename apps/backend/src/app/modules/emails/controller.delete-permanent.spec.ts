import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EmailsController } from './controller';
import { EmailRepo } from './repositories/email.repo';
import { BaseRepository } from '../../lib/base.repo';
import { StorageService } from '../../lib/storage.service';

// REVIEW12, F3:INB-2: the server deleted any email that was already in Trash, so a second Delete, sent
// before the browser knew about the first, removed an Inbox email for good without asking.
describe('Deleting one Inbox email twice in a row', () => {
  const controller = new EmailsController();
  const db = (BaseRepository as any)._db;
  const rand = () => String(Math.floor(Math.random() * 100000000) + 10000000);
  const INBOX = '11';
  const TRASH = '5';
  let tenantId: string;
  let userId: string;
  let emailId: string;

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    const campaignId = rand();
    vi.spyOn(StorageService.prototype, 'delete').mockResolvedValue(undefined);
    const by = { createdby_id: userId, updatedby_id: userId };
    await db.insertInto('tenants').values({ id: tenantId, name: 'T' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `user-${userId}@example.com`,
        password: 'password',
        first_name: 'Test',
        last_name: 'User',
        verified: true,
        ...by,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ id: campaignId, tenant_id: tenantId, admin_id: userId, name: 'C', ...by })
      .execute();
    const row = await db
      .insertInto('emails')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        folder_id: INBOX,
        from_email: 'supporter@example.org',
        to_email: 'office@example.org',
        subject: 'Hello',
        preview: 'p',
        is_favourite: false,
        status: 'open',
        ...by,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    emailId = String(row.id);
    await db
      .insertInto('email_comments')
      .values({ tenant_id: tenantId, email_id: emailId, author_id: userId, comment: 'Called her back', ...by })
      .execute();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const t of ['email_comments', 'email_trash', 'emails', 'campaigns']) {
      await db.deleteFrom(t).where('tenant_id', '=', tenantId).execute();
    }
    // The activity entry of a delete is written after the answer, so one can still arrive here.
    await vi.waitFor(async () => {
      await db.deleteFrom('user_activity').where('tenant_id', '=', tenantId).execute();
      await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    }, 5000);
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  const pressDelete = (permanent?: boolean) =>
    controller.deleteMany(tenantId, [emailId], userId, 'admin', permanent === undefined ? undefined : { permanent });
  const state = async () => {
    const email = await db
      .selectFrom('emails')
      .select('folder_id')
      .where('tenant_id', '=', tenantId)
      .where('id', '=', emailId)
      .executeTakeFirst();
    const comments = await db
      .selectFrom('email_comments')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .where('email_id', '=', emailId)
      .execute();
    return { folder: email ? String(email.folder_id) : 'row deleted', comments: comments.length };
  };

  it('control: one press moves it to Trash and keeps its comment', async () => {
    await pressDelete();
    expect(await state()).toEqual({ folder: TRASH, comments: 1 });
  });

  it('two presses, second after the first finished: it is still in Trash', async () => {
    await pressDelete();
    await pressDelete();
    expect(await state()).toEqual({ folder: TRASH, comments: 1 });
  });

  it('two presses sent at the same moment: it is still in Trash', async () => {
    await Promise.all([pressDelete(), pressDelete()]);
    expect(await state()).toEqual({ folder: TRASH, comments: 1 });
  });

  it('a request without the permanent flag leaves an email that is in Trash alone', async () => {
    await pressDelete();
    await pressDelete(false);
    expect(await state()).toEqual({ folder: TRASH, comments: 1 });
  });

  it('a permanent delete removes an email that is in Trash', async () => {
    await pressDelete();
    await pressDelete(true);
    expect(await state()).toEqual({ folder: 'row deleted', comments: 0 });
  });

  it('a permanent delete only moves an email that is no longer in Trash, for example one a colleague restored', async () => {
    await pressDelete(true);
    expect(await state()).toEqual({ folder: TRASH, comments: 1 });
  });

  // REVIEW12, S4:INBOX-1: nothing recorded which provider message was deleted, so a sync brought it back.
  describe('which provider messages are remembered as deleted for good', () => {
    const dateSent = new Date('2026-12-20T15:04:05Z');

    /** Gives the email a provider id and headers, as if a mailbox sync had stored it. */
    async function markSynced(providerMessageId: string | null): Promise<void> {
      await db
        .updateTable('emails')
        .set({ provider_message_id: providerMessageId, date_sent: dateSent })
        .where('id', '=', emailId)
        .execute();
      await db
        .insertInto('email_headers')
        .values({
          tenant_id: tenantId,
          email_id: emailId,
          raw_headers: 'Message-ID: <hello@example.org>\r\n',
          date_sent: dateSent,
          createdby_id: userId,
          updatedby_id: userId,
        })
        .execute();
    }
    const remembered = () =>
      db
        .selectFrom('deleted_provider_messages')
        .select(['provider_message_id', 'internet_message_id', 'date_sent'])
        .where('tenant_id', '=', tenantId)
        .execute();
    const HELLO = { provider_message_id: 'ms:HELLO', internet_message_id: '<hello@example.org>', date_sent: dateSent };

    it('a synced email that is deleted for good is remembered, and one in Trash is not', async () => {
      await markSynced('ms:HELLO');
      await pressDelete();
      expect(await remembered()).toEqual([]);

      await pressDelete(true);
      expect(await remembered()).toEqual([HELLO]);
    });

    it('Empty Trash remembers the synced emails it deletes', async () => {
      await markSynced('ms:HELLO');
      await pressDelete();

      expect(await new EmailRepo().emptyTrash(tenantId)).toBe(1);

      expect(await state()).toEqual({ folder: 'row deleted', comments: 0 });
      expect(await remembered()).toEqual([HELLO]);
    });

    it('an email that no mailbox holds is deleted without being remembered', async () => {
      await markSynced(null);
      await pressDelete();
      await pressDelete(true);

      expect((await state()).folder).toBe('row deleted');
      expect(await remembered()).toEqual([]);
    });
  });
});
