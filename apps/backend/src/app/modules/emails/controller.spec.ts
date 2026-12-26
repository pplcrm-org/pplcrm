import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EmailsController } from './controller';
import { BadRequestError, InternalError, NotFoundError } from '../../errors/app-errors';
import { BaseRepository } from '../../lib/base.repo';
import { EmailTrashRepo } from './repositories/email-trash.repo';
import { EmailIngesterService } from './services/email-ingester.service';

describe('EmailsController Comments', () => {
  let controller: EmailsController;

  beforeEach(() => {
    controller = new EmailsController();
    vi.restoreAllMocks();
    stubCommentTransaction();
  });

  /**
   * addComment writes the comment and its `process_mentions` outbox job in one transaction.
   * These are unit tests with fake non-numeric ids, so run the callback against a fake trx whose
   * only job is to answer the campaign lookup and absorb the background_jobs insert.
   */
  function stubCommentTransaction(): void {
    const trx: any = {
      insertInto: vi.fn(() => trx),
      values: vi.fn(() => trx),
      selectFrom: vi.fn(() => trx),
      select: vi.fn(() => trx),
      where: vi.fn(() => trx),
      executeTakeFirst: vi.fn().mockResolvedValue({ campaign_id: '1' }),
      execute: vi.fn().mockResolvedValue([]),
    };
    vi.spyOn((controller as any).commentsRepo, 'transaction').mockReturnValue({
      execute: (cb: (t: unknown) => Promise<unknown>) => cb(trx),
    } as any);
  }

  it('should throw BadRequestError if comment is empty or whitespace', async () => {
    await expect(controller.addComment('tenant-1', 'email-1', 'author-1', '')).rejects.toThrow(BadRequestError);
    await expect(controller.addComment('tenant-1', 'email-1', 'author-1', '   ')).rejects.toThrow(BadRequestError);
  });

  it('should call commentsRepo.add with the correct parameters', async () => {
    const mockCommentRow = {
      id: 'comment-123',
      tenant_id: 'tenant-1',
      email_id: 'email-1',
      author_id: 'author-1',
      comment: 'This is a test comment',
      createdby_id: 'author-1',
      updatedby_id: 'author-1',
    };

    const addSpy = vi.spyOn((controller as any).commentsRepo, 'add').mockResolvedValue(mockCommentRow);

    // role 'owner' short-circuits the campaign-scope check (these fake ids aren't real DB rows)
    const result = await controller.addComment('tenant-1', 'email-1', 'author-1', 'This is a test comment', 'owner');

    expect(addSpy).toHaveBeenCalledWith(
      {
        row: {
          tenant_id: 'tenant-1',
          email_id: 'email-1',
          author_id: 'author-1',
          comment: 'This is a test comment',
          createdby_id: 'author-1',
          updatedby_id: 'author-1',
        },
      },
      expect.anything(), // the transaction the comment and its mention job share
    );
    expect(result).toEqual(mockCommentRow);
  });

  it('should throw InternalError if commentsRepo.add returns null or undefined', async () => {
    vi.spyOn((controller as any).commentsRepo, 'add').mockResolvedValue(undefined);

    await expect(controller.addComment('tenant-1', 'email-1', 'author-1', 'Some comment', 'owner')).rejects.toThrow(
      InternalError,
    );
  });
});

describe('EmailsController Integration', () => {
  const controller = new EmailsController();
  const db = (BaseRepository as any)._db;
  const rand = () => String(Math.floor(Math.random() * 100000000) + 10000000);
  let tenantId: string;
  let userId: string;
  let campaignId: string;
  let emailId: string;

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    campaignId = rand();
    emailId = rand();

    // 1. Tenant
    await db
      .insertInto('tenants')
      .values({
        id: tenantId,
        name: 'Test Tenant',
      })
      .execute();

    // 2. User
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `test-${userId}@example.com`,
        password: 'password',
        first_name: 'Test',
        last_name: 'User',
        verified: true,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();

    // 3. Campaign (emails are campaign-scoped, §15)
    await db
      .insertInto('campaigns')
      .values({
        id: campaignId,
        tenant_id: tenantId,
        admin_id: userId,
        name: 'Test Campaign',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();

    // 4. Email (folders are code-defined; folder_id is guarded by a CHECK constraint)
    await db
      .insertInto('emails')
      .values({
        id: emailId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        folder_id: '11',
        from_email: 'sender@example.com',
        to_email: 'recipient@example.com',
        subject: 'Test Email',
        preview: 'Preview',
        is_favourite: false,
        status: 'open',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('email_comments').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('email_drafts').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('email_bodies').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('email_read_states').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('email_trash').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('email_headers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('emails').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('user_activity').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('notifications').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('profiles').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  async function seedAssignee(preferences?: object): Promise<string> {
    const assigneeId = rand();
    await db
      .insertInto('authusers')
      .values({
        id: assigneeId,
        tenant_id: tenantId,
        email: `assignee-${assigneeId}@example.com`,
        password: 'password',
        first_name: 'Vol',
        last_name: 'Unteer',
        verified: true,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    if (preferences) {
      await db
        .insertInto('profiles')
        .values({
          id: rand(),
          tenant_id: tenantId,
          auth_id: assigneeId,
          preferences: JSON.stringify(preferences),
          createdby_id: userId,
          updatedby_id: userId,
        })
        .execute();
    }
    return assigneeId;
  }

  it('refuses to assign an email to a Viewer', async () => {
    const assigneeId = await seedAssignee();
    await db.updateTable('authusers').set({ role: 'viewer' }).where('id', '=', assigneeId).execute();
    await expect(controller.assignEmail(tenantId, emailId, assigneeId, userId)).rejects.toThrow(/Viewers/);
    const row = await db.selectFrom('emails').select('assigned_to').where('id', '=', emailId).executeTakeFirst();
    expect(row?.assigned_to).not.toBe(assigneeId);
  });

  it('assigning an email notifies the assignee in-app and by email', async () => {
    const assigneeId = await seedAssignee();
    const sendSpy = vi.spyOn((controller as any).mailService, 'sendMail').mockResolvedValue(undefined);

    // The client-supplied name is ignored: the activity log reads the assignee's own user row.
    await controller.assignEmail(tenantId, emailId, assigneeId, userId, 'Spoofed <b>Name</b>');

    await vi.waitFor(async () => {
      const logged = await activitiesFor(emailId);
      expect(logged.map((a) => a.metadata)).toEqual([{ assigned_to_id: assigneeId, assigned_to_name: 'Vol Unteer' }]);
    });

    const bell = await db
      .selectFrom('notifications')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('user_id', '=', assigneeId)
      .execute();
    expect(bell).toHaveLength(1);
    expect(bell[0]?.message).toContain('Test Email');
    expect(bell[0]?.link).toBe(`/inbox?email=${emailId}`);

    expect(sendSpy).toHaveBeenCalledTimes(1);
    const mail = sendSpy.mock.calls[0][0] as { to: string; subject: string };
    expect(mail.to).toBe(`assignee-${assigneeId}@example.com`);
    expect(mail.subject).toContain('Test Email');
    sendSpy.mockRestore();
  });

  it('assigns several emails at once and tells the assignee once', async () => {
    const assigneeId = await seedAssignee();
    const already = await seedEmail('11');
    const other = await seedEmail('11');
    await db.updateTable('emails').set({ assigned_to: assigneeId }).where('id', '=', already).execute();
    const sendSpy = vi.spyOn((controller as any).mailService, 'sendMail').mockResolvedValue(undefined);

    const changed = await controller.assignMany(tenantId, [emailId, already, other], assigneeId, userId, 'owner');

    // The one that was already theirs is not announced again.
    expect([...changed].sort()).toEqual([emailId, other].sort());
    const rows = await db.selectFrom('emails').select('assigned_to').where('tenant_id', '=', tenantId).execute();
    expect(rows.map((r: { assigned_to: string }) => String(r.assigned_to))).toEqual(Array(3).fill(assigneeId));
    const bell = await db.selectFrom('notifications').selectAll().where('user_id', '=', assigneeId).execute();
    expect(bell).toHaveLength(1);
    expect(bell[0]).toMatchObject({ message: 'You have been assigned 2 emails', link: '/inbox' });
    expect(sendSpy).toHaveBeenCalledTimes(1);
    await vi.waitFor(async () => {
      expect(await activitiesFor(other)).toEqual([
        { activity: 'assign', metadata: { assigned_to_id: assigneeId, assigned_to_name: 'Vol Unteer' } },
      ]);
    });
    expect(await activitiesFor(already)).toEqual([]);
  });

  it('names the email when only one of the group changed owner, and stays silent when none did', async () => {
    const assigneeId = await seedAssignee();
    vi.spyOn((controller as any).mailService, 'sendMail').mockResolvedValue(undefined);
    const bells = () => db.selectFrom('notifications').selectAll().where('user_id', '=', assigneeId).execute();

    await controller.assignMany(tenantId, [emailId], assigneeId, userId, 'owner');
    expect((await bells())[0]?.link).toBe(`/inbox?email=${emailId}`);

    expect(await controller.assignMany(tenantId, [emailId], assigneeId, userId, 'owner')).toEqual([]);
    expect(await bells()).toHaveLength(1);
  });

  it('refuses to assign several emails to a Viewer, and changes none of them', async () => {
    const assigneeId = await seedAssignee();
    await db.updateTable('authusers').set({ role: 'viewer' }).where('id', '=', assigneeId).execute();
    const other = await seedEmail('11');
    await expect(controller.assignMany(tenantId, [emailId, other], assigneeId, userId, 'owner')).rejects.toThrow(
      /Viewers/,
    );
    const rows = await db.selectFrom('emails').select('assigned_to').where('tenant_id', '=', tenantId).execute();
    expect(rows.every((r: { assigned_to: string | null }) => r.assigned_to === null)).toBe(true);
  });

  it('closes several emails at once and answers with those that were open', async () => {
    const closed = await seedEmail('11');
    const noStatus = await seedEmail('11');
    await db.updateTable('emails').set({ status: 'closed' }).where('id', '=', closed).execute();
    await db.updateTable('emails').set({ status: null }).where('id', '=', noStatus).execute();

    const changed = await controller.setStatusMany(tenantId, [emailId, closed, noStatus], 'closed', userId, 'owner');

    expect([...changed].sort()).toEqual([emailId, noStatus].sort());
    const rows = await db.selectFrom('emails').select('status').where('tenant_id', '=', tenantId).execute();
    expect(rows.map((r: { status: string }) => r.status)).toEqual(['closed', 'closed', 'closed']);
    await vi.waitFor(async () => {
      expect(await activitiesFor(emailId)).toEqual([{ activity: 'close', metadata: { status: 'closed' } }]);
    });
    expect(await activitiesFor(closed)).toEqual([]);
  });

  it('stays silent on self-assignment and honors turned-off preferences', async () => {
    const sendSpy = vi.spyOn((controller as any).mailService, 'sendMail').mockResolvedValue(undefined);

    // Self-assignment: no bell, no email.
    await controller.assignEmail(tenantId, emailId, userId, userId, 'Test User');
    const selfBell = await db
      .selectFrom('notifications')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('user_id', '=', userId)
      .execute();
    expect(selfBell).toHaveLength(0);
    expect(sendSpy).not.toHaveBeenCalled();

    // Email preference off, in-app on: bell only.
    const assigneeId = await seedAssignee({ notifications: { email_assigned: false } });
    await controller.assignEmail(tenantId, emailId, assigneeId, userId, 'Vol Unteer');
    const bell = await db
      .selectFrom('notifications')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('user_id', '=', assigneeId)
      .execute();
    expect(bell).toHaveLength(1);
    expect(sendSpy).not.toHaveBeenCalled();
    sendSpy.mockRestore();
  });

  it('remembers an always-show-images sender per user, as the lower-cased From address of the email', async () => {
    await db.updateTable('emails').set({ from_email: ' Sender@Example.com ' }).where('id', '=', emailId).execute();
    const otherUserId = await seedAssignee();

    const saved = await controller.setAlwaysShowImages(tenantId, userId, 'owner', emailId, true);
    expect(saved).toEqual({ sender_email: 'sender@example.com', show: true });
    // Asking twice is not an error and does not add a second row.
    await controller.setAlwaysShowImages(tenantId, userId, 'owner', emailId, true);

    expect(await controller.getImageSenders(tenantId, userId)).toEqual(['sender@example.com']);
    expect(await controller.getImageSenders(tenantId, otherUserId)).toEqual([]);
    expect(await controller.getImageSenders(rand(), userId)).toEqual([]);

    await controller.setAlwaysShowImages(tenantId, userId, 'owner', emailId, false);
    expect(await controller.getImageSenders(tenantId, userId)).toEqual([]);
  });

  it('refuses to remember a sender for an email of another workspace, or one with no sender', async () => {
    await expect(controller.setAlwaysShowImages(rand(), userId, 'owner', emailId, true)).rejects.toThrow();
    await db.updateTable('emails').set({ from_email: null }).where('id', '=', emailId).execute();
    await expect(controller.setAlwaysShowImages(tenantId, userId, 'owner', emailId, true)).rejects.toThrow(
      BadRequestError,
    );
    expect(await controller.getImageSenders(tenantId, userId)).toEqual([]);
  });

  it('returns inline images with a signed address', async () => {
    await db
      .insertInto('email_bodies')
      .values({
        tenant_id: tenantId,
        email_id: emailId,
        body_html: `<img src="http://localhost:3000/api/emails/${emailId}/attachments/cid/logo">`,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    const body = await controller.getEmailBody(tenantId, emailId, userId, 'owner');
    expect(body.body_html).toMatch(new RegExp(`/api/emails/${emailId}/attachments/cid/logo\\?st=[^"]+"`));
  });

  it('should successfully toggle email read status', async () => {
    // 1. Read count by folder before setting read status (should be 1 because ers row doesn't exist, and is_read coalesces to false, i.e., unread)
    const countsBefore = await controller.getRepo().getEmailCountsByFolder(userId, tenantId, campaignId);
    expect(countsBefore['11']).toBe(1);

    // 2. Set read status to true (read)
    const resRead = await controller.setEmailReadStatus(tenantId, userId, emailId, true);
    expect(resRead).toEqual({ success: true, email_id: emailId, is_read: true });

    // 3. Unread count in Inbox should now be 0
    const countsAfterRead = await controller.getRepo().getEmailCountsByFolder(userId, tenantId, campaignId);
    expect(countsAfterRead['11']).toBe(0);

    // 4. Get emails by folder and verify is_read is true
    const emailsAfterRead = await controller
      .getRepo()
      .getByFolderWithAttachmentFlag(userId, tenantId, campaignId, '11');
    expect(emailsAfterRead[0].is_read).toBe(true);

    // 5. Set read status to false (unread)
    const resUnread = await controller.setEmailReadStatus(tenantId, userId, emailId, false);
    expect(resUnread).toEqual({ success: true, email_id: emailId, is_read: false });

    // 6. Unread count in Inbox should be back to 1
    const countsAfterUnread = await controller.getRepo().getEmailCountsByFolder(userId, tenantId, campaignId);
    expect(countsAfterUnread['11']).toBe(1);

    // 7. Get emails by folder and verify is_read is false
    const emailsAfterUnread = await controller
      .getRepo()
      .getByFolderWithAttachmentFlag(userId, tenantId, campaignId, '11');
    expect(emailsAfterUnread[0].is_read).toBe(false);
  });

  it('should support limit and offset parameters when fetching emails by folder', async () => {
    // Insert 3 additional emails under this tenant
    const emailIds = [rand(), rand(), rand()];
    for (const eid of emailIds) {
      await db
        .insertInto('emails')
        .values({
          id: eid,
          tenant_id: tenantId,
          campaign_id: campaignId,
          folder_id: '11',
          from_email: 'extra@example.com',
          to_email: 'recipient@example.com',
          subject: 'Extra Email',
          preview: 'Preview',
          is_favourite: false,
          status: 'open',
          createdby_id: userId,
          updatedby_id: userId,
        })
        .execute();
    }

    // Total emails in inbox should be 4 (1 seeded in beforeEach + 3 extra)
    const allEmails = await controller.getEmails(userId, tenantId, campaignId, '11');
    expect(allEmails.length).toBe(4);

    // Test Limit: should return only 2 emails
    const limitEmails = await controller.getEmails(userId, tenantId, campaignId, '11', 2);
    expect(limitEmails.length).toBe(2);

    // Test Limit and Offset: should skip the first 2 and return the remaining 2
    const pagedEmails = await controller.getEmails(userId, tenantId, campaignId, '11', 2, 2);
    expect(pagedEmails.length).toBe(2);

    // The items returned by pagination should be disjoint from the first page
    const firstPageIds = limitEmails.map((e: any) => e.id);
    const secondPageIds = pagedEmails.map((e: any) => e.id);
    for (const id of secondPageIds) {
      expect(firstPageIds).not.toContain(id);
    }
  });

  it('pages stably when emails share the same date_sent (id tiebreaker)', async () => {
    // Five more emails all carrying an IDENTICAL date_sent — exactly what a bulk sync produces.
    // The sort key alone is then ambiguous: without a unique tiebreaker Postgres may order ties
    // differently per query, so limit/offset pages can repeat or skip rows.
    //
    // date_sent is set on BOTH the email row and its header, which is what the ingester now does:
    // the column is denormalized onto `emails` so the inbox can sort on one indexed column
    // (see the 2026-07-26 sort-indexes migration).
    const sameInstant = new Date('2026-07-01T12:00:00.000Z');
    const tiedIds: string[] = [];
    for (let i = 0; i < 5; i++) {
      const eid = rand();
      tiedIds.push(eid);
      await db
        .insertInto('emails')
        .values({
          id: eid,
          tenant_id: tenantId,
          campaign_id: campaignId,
          folder_id: '11',
          from_email: 'bulk@example.com',
          to_email: 'recipient@example.com',
          subject: `Bulk Email ${i}`,
          preview: 'Preview',
          is_favourite: false,
          status: 'open',
          date_sent: sameInstant,
          createdby_id: userId,
          updatedby_id: userId,
        })
        .execute();
      await db
        .insertInto('email_headers')
        .values({
          id: rand(),
          tenant_id: tenantId,
          email_id: eid,
          date_sent: sameInstant,
          createdby_id: userId,
          updatedby_id: userId,
        })
        .execute();
    }

    // Page through two at a time; the concatenated pages must reconstruct the
    // whole folder with no repeats and no gaps.
    const pageSize = 2;
    const collected: string[] = [];
    for (let offset = 0; offset < 20; offset += pageSize) {
      const page = await controller.getEmails(userId, tenantId, campaignId, '11', pageSize, offset);
      collected.push(...page.map((e: any) => String(e.id)));
      if (page.length < pageSize) break;
    }

    expect(collected.length).toBe(6); // 5 tied + the seeded email
    expect(new Set(collected).size).toBe(6); // no duplicates across pages

    // Ties on date_sent resolve by id desc — a total, stable order.
    const tiedInResult = collected.filter((id) => tiedIds.includes(id));
    expect(tiedInResult).toEqual([...tiedIds].sort((a, b) => Number(b) - Number(a)));
  });

  it('should correctly move to trash, delete email_trash records via deleteByEmailIds on restore, and allow deleteMany to delete by primary key', async () => {
    // 1. Move the email to trash.
    const deleted = await controller.deleteMany(tenantId as any, [emailId]);
    expect(deleted).toBe(true);

    // Verify it is in trash folder
    const emailInDb = await controller.getRepo().getOneBy('id', { tenant_id: tenantId as any, value: emailId });
    expect(emailInDb?.folder_id).toBe('5'); // TRASH folder is '5'

    // Verify exactly one row in email_trash
    const trashRepo = new EmailTrashRepo();
    const trashRows = await trashRepo.getAll({ tenant_id: tenantId as any });
    expect(trashRows.length).toBe(1);
    expect(trashRows[0].email_id).toBe(emailId);
    expect(trashRows[0].from_folder_id).toBe('11'); // Original folder

    const _trashRowId = trashRows[0].id; // The primary key (id) of the email_trash record

    // 2. Restore from trash using restoreFromTrash.
    // This internally calls emailTrashRepo.deleteByEmailIds passing emailIds as IDs.
    const restoredCount = await controller.restoreFromTrash(tenantId, [emailId]);
    expect(restoredCount).toBe(1);

    // Verify email is back to original folder '11'
    const restoredEmail = await controller.getRepo().getOneBy('id', { tenant_id: tenantId as any, value: emailId });
    expect(restoredEmail?.folder_id).toBe('11');

    // Verify the email_trash row is deleted
    const trashRowsAfterRestore = await trashRepo.getAll({ tenant_id: tenantId as any });
    expect(trashRowsAfterRestore.length).toBe(0);

    // 3. Test deleteMany now correctly deletes by its own primary key `id` rather than `email_id`.
    // Let's add a record directly to email_trash
    await trashRepo.addFromEmails({
      tenant_id: tenantId,
      emailIds: [emailId],
      folder_id: '5',
    });

    const trashRowsForDeleteMany = await trashRepo.getAll({ tenant_id: tenantId as any });
    expect(trashRowsForDeleteMany.length).toBe(1);
    const primaryKeyId = trashRowsForDeleteMany[0].id;

    // Call deleteMany with an emailId (which was the bug - it shouldn't delete anything since primaryKeyId !== emailId)
    const deletedByWrongId = await trashRepo.deleteMany({ tenant_id: tenantId as any, ids: [emailId as any] });
    expect(deletedByWrongId).toBe(false);

    // The record should still exist!
    const trashRowsAfterWrongId = await trashRepo.getAll({ tenant_id: tenantId as any });
    expect(trashRowsAfterWrongId.length).toBe(1);

    // Call deleteMany with the actual primary key id of the email_trash row
    const deletedByPrimaryKey = await trashRepo.deleteMany({ tenant_id: tenantId as any, ids: [primaryKeyId as any] });
    expect(deletedByPrimaryKey).toBe(true);

    // Now it should be empty!
    const trashRowsAfterPrimaryKey = await trashRepo.getAll({ tenant_id: tenantId as any });
    expect(trashRowsAfterPrimaryKey.length).toBe(0);
  });

  /** Activity rows for one email, oldest first. */
  async function activitiesFor(id: string): Promise<{ activity: string; metadata: unknown }[]> {
    return db
      .selectFrom('user_activity')
      .select(['activity', 'metadata'])
      .where('tenant_id', '=', tenantId)
      .where('entity', '=', 'email')
      .where('entity_id', '=', id)
      .orderBy('id')
      .execute();
  }

  async function seedEmail(folder_id: string, date_sent: Date = new Date()): Promise<string> {
    const id = rand();
    await db
      .insertInto('emails')
      .values({
        id,
        tenant_id: tenantId,
        campaign_id: campaignId,
        folder_id,
        from_email: 'other@example.com',
        to_email: 'recipient@example.com',
        subject: 'Another',
        preview: 'Preview',
        is_favourite: false,
        status: 'open',
        date_sent,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    return id;
  }

  const folderOf = async (id: string): Promise<string | undefined> =>
    (await db.selectFrom('emails').select('folder_id').where('id', '=', id).executeTakeFirst())?.folder_id;
  const trashRowsOf = async (id: string): Promise<unknown[]> =>
    db.selectFrom('email_trash').selectAll().where('tenant_id', '=', tenantId).where('email_id', '=', id).execute();

  it('moving to Trash records where the email came from, so restore puts it back', async () => {
    await controller.moveToFolder(tenantId, emailId, '4', userId, 'owner'); // Spam
    await controller.moveToFolder(tenantId, emailId, '5', userId, 'owner'); // Trash
    expect(await trashRowsOf(emailId)).toHaveLength(1);

    expect(await controller.restoreFromTrash(tenantId, [emailId], userId, 'owner')).toBe(1);
    expect(await folderOf(emailId)).toBe('4');
    expect(await trashRowsOf(emailId)).toHaveLength(0);
  });

  it('moving out of Trash clears the old provenance, so a later trash and restore returns to the right folder', async () => {
    await controller.deleteMany(tenantId as any, [emailId], userId, 'owner'); // Inbox -> Trash
    await controller.moveToFolder(tenantId, emailId, '4', userId, 'owner'); // Trash -> Spam
    expect(await trashRowsOf(emailId)).toHaveLength(0);

    const deletedAt = await db.selectFrom('emails').select('deleted_at').where('id', '=', emailId).executeTakeFirst();
    expect(deletedAt?.deleted_at).toBeNull();

    await controller.deleteMany(tenantId as any, [emailId], userId, 'owner'); // Spam -> Trash
    await controller.restoreFromTrash(tenantId, [emailId], userId, 'owner');
    expect(await folderOf(emailId)).toBe('4');
  });

  // inbox-edge-5: mail deleted in Gmail or Outlook is synced into Trash without an email_trash row.
  describe('restoring an email that was trashed in the mailbox', () => {
    const fileUnder = (folder_id: string, from_email = 'sender@example.com') =>
      db.updateTable('emails').set({ folder_id, from_email }).where('id', '=', emailId).execute();

    it('puts it in the Inbox and counts it', async () => {
      await fileUnder('5');
      expect(await controller.restoreFromTrash(tenantId, [emailId], userId, 'owner')).toBe(1);
      expect(await folderOf(emailId)).toBe('11');
    });

    it('puts mail sent from the connected mailbox in Sent', async () => {
      await db
        .insertInto('google_oauth_tokens')
        .values({
          tenant_id: tenantId,
          campaign_id: campaignId,
          access_token: 'a',
          refresh_token: 'r',
          expires_at: new Date(),
          google_email: 'Office@example.com',
        })
        .execute();
      try {
        await fileUnder('5', 'office@Example.com');
        expect(await controller.restoreFromTrash(tenantId, [emailId], userId, 'owner')).toBe(1);
        expect(await folderOf(emailId)).toBe('3');
      } finally {
        await db.deleteFrom('google_oauth_tokens').where('tenant_id', '=', tenantId).execute();
      }
    });

    it('does not move an email that is not in Trash', async () => {
      await fileUnder('4');
      expect(await controller.restoreFromTrash(tenantId, [emailId], userId, 'owner')).toBe(0);
      expect(await folderOf(emailId)).toBe('4');
    });
  });

  // inbox-edge-8: Trash used to hide every detached email, also one the user had deleted here.
  describe('Trash and an email that left the mailbox folder', () => {
    const lists = async (folder: string): Promise<boolean> =>
      (await controller.getEmails(userId, tenantId, campaignId, folder)).some((e: any) => String(e.id) === emailId);
    const trashCount = async (): Promise<number> =>
      (await controller.getFoldersWithCounts(userId, tenantId, campaignId)).find((f) => f.id === '5')?.email_count ?? 0;
    const detach = (set: Record<string, unknown> = {}) =>
      db
        .updateTable('emails')
        .set({ detached_at: new Date(), ...set })
        .where('id', '=', emailId)
        .execute();

    it('lists and counts one that was deleted here after it left', async () => {
      await detach({ assigned_to: userId });
      await controller.deleteMany(tenantId as any, [emailId], userId, 'owner');
      expect(await lists('5')).toBe(true);
      expect(await trashCount()).toBe(1);

      // Restoring is a request to see it again, so it returns to the Inbox itself.
      expect(await controller.restoreFromTrash(tenantId, [emailId], userId, 'owner')).toBe(1);
      expect(await lists('11')).toBe(true);
    });

    it('lists and counts one that left the mailbox after it was deleted here', async () => {
      await controller.deleteMany(tenantId as any, [emailId], userId, 'owner');
      await db.updateTable('emails').set({ provider_message_id: 'ms:GONE' }).where('id', '=', emailId).execute();
      await new EmailIngesterService(db, 'ms').detachMessage(tenantId, campaignId, 'GONE');
      expect(await lists('5')).toBe(true);
      expect(await trashCount()).toBe(1);

      // Moving it out of Trash must not hide it either.
      await controller.moveToFolder(tenantId, emailId, '11', userId, 'owner');
      expect(await lists('11')).toBe(true);
    });

    it('still hides one the mailbox trashed and then dropped', async () => {
      await detach({ folder_id: '5' });
      expect(await lists('5')).toBe(false);
      expect(await trashCount()).toBe(0);
    });
  });

  it('reports a missing email for setStatus and setFavourite, and logs nothing for it', async () => {
    const missing = rand();
    await expect(controller.setStatus(tenantId, missing, 'closed', userId)).rejects.toThrow(NotFoundError);
    await expect(controller.setFavourite(tenantId, missing, true, userId, 'owner')).rejects.toThrow(NotFoundError);
    expect(await activitiesFor(missing)).toEqual([]);
  });

  it('does not answer an email body request with a draft that shares the id', async () => {
    await db
      .insertInto('email_drafts')
      .values({
        id: emailId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        user_id: userId,
        to_list: JSON.stringify([]),
        subject: 'My draft',
        body_html: '<p>draft</p>',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await expect(controller.getEmailBody(tenantId, emailId, userId, 'owner')).rejects.toThrow(NotFoundError);
  });

  it('saves a draft that has recipients, and reads the lists back as arrays', async () => {
    const saved = await controller.saveDraft(tenantId, campaignId, userId, {
      to_list: ['a@example.com', 'b@example.com'],
      cc_list: ['c@example.com'],
      subject: 'With recipients',
    });
    const draft = await db
      .selectFrom('email_drafts')
      .select(['to_list', 'cc_list', 'bcc_list'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', String(saved.id))
      .executeTakeFirstOrThrow();
    expect(draft).toEqual({ to_list: ['a@example.com', 'b@example.com'], cc_list: ['c@example.com'], bcc_list: [] });
    await db.deleteFrom('email_drafts').where('tenant_id', '=', tenantId).where('id', '=', String(saved.id)).execute();
  });

  it('applies a mixed trash and permanent delete as one transaction', async () => {
    const trashed = await seedEmail('5');
    vi.spyOn(controller.getRepo(), 'deleteMany').mockRejectedValueOnce(new Error('boom'));

    await expect(
      controller.deleteMany(tenantId as any, [emailId, trashed], userId, 'owner', { permanent: true }),
    ).rejects.toThrow('boom');

    // The Inbox email was not left in Trash by the half that ran first.
    expect(await folderOf(emailId)).toBe('11');
    expect(await trashRowsOf(emailId)).toHaveLength(0);
    expect(await folderOf(trashed)).toBe('5');
  });

  it('logs activity for delete, restore, favourite and comment', async () => {
    await controller.setFavourite(tenantId, emailId, true, userId, 'owner');
    await controller.addComment(tenantId, emailId, userId, 'Looks good', 'owner');
    await controller.deleteMany(tenantId as any, [emailId], userId, 'owner');
    await controller.restoreFromTrash(tenantId, [emailId], userId, 'owner');
    const trashed = await seedEmail('5');
    await controller.deleteMany(tenantId as any, [trashed], userId, 'owner', { permanent: true });

    await vi.waitFor(async () => {
      const logged = await activitiesFor(emailId);
      expect(logged).toHaveLength(4);
      expect(logged).toEqual(
        expect.arrayContaining([
          { activity: 'update', metadata: { is_favourite: true } },
          { activity: 'update', metadata: expect.objectContaining({ action: 'comment' }) },
          { activity: 'delete', metadata: { folder_id: '5' } },
          { activity: 'update', metadata: { action: 'restore' } },
        ]),
      );
      expect(await activitiesFor(trashed)).toEqual([{ activity: 'delete', metadata: { permanent: true } }]);
    });
  });

  it('links a mention notice to the inbox conversation', async () => {
    await controller.addComment(tenantId, emailId, userId, 'Hi @someone', 'owner');
    const job = await db
      .selectFrom('background_jobs')
      .select('payload')
      .where('tenant_id', '=', tenantId)
      .executeTakeFirst();
    const payload = typeof job?.payload === 'string' ? JSON.parse(job.payload) : job?.payload;
    expect(payload.commentLink).toMatch(new RegExp(`/inbox\\?email=${emailId}$`));
  });

  it('lists oldest first when asked, as the exact reverse of newest first', async () => {
    await seedEmail('11', new Date('2026-01-01T00:00:00Z'));
    await seedEmail('11', new Date('2026-06-01T00:00:00Z'));
    await seedEmail('11', new Date('2026-06-01T00:00:00Z'));

    const ids = (rows: any[]) => rows.map((e) => String(e.id));
    const newest = ids(await controller.getEmails(userId, tenantId, campaignId, '11', 10, 0));
    const oldest = ids(await controller.getEmails(userId, tenantId, campaignId, '11', 10, 0, 'oldest'));
    expect(newest).toHaveLength(4);
    expect(oldest).toEqual([...newest].reverse());
  });
});
