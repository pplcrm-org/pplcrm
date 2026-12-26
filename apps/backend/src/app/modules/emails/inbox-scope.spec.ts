import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { hashToken } from '../../lib/token-hash';
import { UserActivityRepo } from '../../lib/user-activity.repo';
import { EmailRecipientsRepo } from './repositories/email-recipients.repo';
import { EmailsRouter } from './trpc.router';

/**
 * Whose mail the inbox shows and changes. The caller is an Editor who is limited to the campaign `mine`;
 * `theirs` is another campaign of the same workspace, and `foreign` is another workspace.
 */
const INBOX = '11';
const rand = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);

describe('the inbox', () => {
  // Untyped on purpose: the generated insert types require every column that has a database default.
  const db = BaseRepository.dbInstance as any;
  const TABLES = [
    'background_jobs',
    'user_activity',
    'notifications',
    'email_attachments',
    'email_recipients',
    'email_read_states',
    'email_image_senders',
    'email_trash',
    'email_comments',
    'email_bodies',
    'email_drafts',
    'emails',
    'sessions',
  ];

  interface Workspace {
    tenantId: string;
    ownerId: string;
    campaigns: string[];
  }
  let home: Workspace;
  let away: Workspace;
  let editorId: string;
  let mine: string;
  let theirs: string;
  let foreign: string;
  let sessionToken: string;

  const audit = (w: Workspace) => ({ tenant_id: w.tenantId, createdby_id: w.ownerId, updatedby_id: w.ownerId });

  async function addWorkspace(campaigns: string[]): Promise<Workspace> {
    const w = { tenantId: rand(), ownerId: rand(), campaigns };
    await db.insertInto('tenants').values({ id: w.tenantId, name: 'Inbox', subscription_plan: 'movement' }).execute();
    await addUser(w, w.ownerId, { role: 'owner' });
    for (const id of campaigns) {
      await db
        .insertInto('campaigns')
        .values({ ...audit(w), id, admin_id: w.ownerId, name: `Campaign ${id}` })
        .execute();
    }
    return w;
  }

  const addUser = (w: Workspace, id: string, values: object): Promise<unknown> =>
    db
      .insertInto('authusers')
      .values({
        ...audit(w),
        id,
        email: `inbox-${id}@example.com`,
        password: 'x',
        first_name: 'Sam',
        last_name: 'Staff',
        verified: true,
        ...values,
      })
      .execute();

  /** An email with one attachment and one recipient, both named after the email. */
  async function addEmail(w: Workspace, campaign_id: string, values: object = {}): Promise<string> {
    const id = rand();
    await db
      .insertInto('emails')
      .values({ ...audit(w), id, campaign_id, folder_id: INBOX, from_email: 'a@example.com', subject: id, ...values })
      .execute();
    await db
      .insertInto('email_attachments')
      .values({ ...audit(w), email_id: id, filename: `file-${id}`, content_type: 'text/plain', size_bytes: 1 })
      .execute();
    await db
      .insertInto('email_recipients')
      .values({ ...audit(w), email_id: id, kind: 'to', email: `${id}@example.com`, pos: 0 })
      .execute();
    return id;
  }

  const inbox = () =>
    EmailsRouter.createCaller({
      auth: { tenant_id: home.tenantId, user_id: editorId, session_id: sessionToken },
    } as Parameters<typeof EmailsRouter.createCaller>[0]);
  const emailRow = (id: string): Promise<unknown> =>
    db.selectFrom('emails').selectAll().where('id', '=', id).executeTakeFirst();

  beforeEach(async () => {
    // The inbox does not wait for its activity rows, so one could arrive while the workspace is being deleted.
    vi.spyOn(UserActivityRepo.prototype, 'log').mockResolvedValue(undefined);
    vi.spyOn(UserActivityRepo.prototype, 'addManyChunked').mockResolvedValue(0);
    const [campaign, otherCampaign] = [rand(), rand()];
    home = await addWorkspace([campaign, otherCampaign]);
    away = await addWorkspace([rand()]);
    editorId = rand();
    await addUser(home, editorId, { role: 'user', campaign_id: campaign });
    sessionToken = `inbox-${rand()}`;
    await db
      .insertInto('sessions')
      .values({
        session_id: hashToken(sessionToken),
        user_id: editorId,
        tenant_id: home.tenantId,
        ip_address: '127.0.0.1',
        status: 'active',
        expires_at: new Date(Date.now() + 60 * 60 * 1000),
      })
      .execute();
    mine = await addEmail(home, campaign, { assigned_to: editorId });
    theirs = await addEmail(home, otherCampaign, { assigned_to: editorId });
    foreign = await addEmail(away, away.campaigns[0] as string);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const { tenantId } of [home, away]) {
      for (const table of [...TABLES, 'campaigns', 'authusers']) {
        // An editor's account names the campaign, and a campaign names its owner.
        if (table === 'campaigns')
          await db.updateTable('authusers').set({ campaign_id: null }).where('tenant_id', '=', tenantId).execute();
        await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
      }
      await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
    }
  });

  type Inbox = ReturnType<typeof inbox>;
  const BY_ID: [string, (inbox: Inbox, id: string) => Promise<unknown>][] = [
    ['getEmailBody', (i, id) => i.getEmailBody(id)],
    ['getEmailHeader', (i, id) => i.getEmailHeader(id)],
    ['getEmailWithHeaders', (i, id) => i.getEmailWithHeaders(id)],
    ['getActivities', (i, id) => i.getActivities(id)],
    ['getAllAttachments', (i, id) => i.getAllAttachments({ email_id: id })],
    ['getAttachmentsByEmailId', (i, id) => i.getAttachmentsByEmailId(id)],
    ['hasAttachment', (i, id) => i.hasAttachment(id)],
    ['hasAttachmentByEmailIds', (i, id) => i.hasAttachmentByEmailIds([id])],
    ['addComment', (i, id) => i.addComment({ id, comment: 'Hello' })],
    ['assign', (i, id) => i.assign({ id, user_id: null })],
    ['assignMany', (i, id) => i.assignMany({ ids: [id], user_id: null })],
    ['setAlwaysShowImages', (i, id) => i.setAlwaysShowImages({ id, show: true })],
    ['setFavourite', (i, id) => i.setFavourite({ id, favourite: true })],
    ['setStatus', (i, id) => i.setStatus({ id, status: 'closed' })],
    ['setStatusMany', (i, id) => i.setStatusMany({ ids: [id], status: 'closed' })],
    ['setEmailReadStatus', (i, id) => i.setEmailReadStatus({ id, isRead: true })],
    ['moveToFolder', (i, id) => i.moveToFolder({ id, folderId: '4' })],
    ['delete', (i, id) => i.delete(id)],
    ['deleteMany', (i, id) => i.deleteMany([id])],
    ['restoreFromTrash', (i, id) => i.restoreFromTrash([id])],
  ];

  it.each(BY_ID)(
    '%s works for the own campaign and is refused for an email of another campaign',
    async (_name, call) => {
      const before = await emailRow(theirs);
      await expect(call(inbox(), theirs)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(await emailRow(theirs)).toEqual(before);

      const result = await call(inbox(), mine).then(
        () => 'allowed',
        (err: { code?: string }) => err.code,
      );
      expect(result).not.toBe('FORBIDDEN');
    },
  );

  it('shows the attachments of one email, and leaves out pictures inside its text unless asked', async () => {
    await db
      .insertInto('email_attachments')
      .values({
        ...audit(home),
        email_id: mine,
        filename: 'logo',
        content_type: 'image/png',
        size_bytes: 1,
        is_inline: true,
        pos: 1,
      })
      .execute();
    const names = (rows: { filename?: string }[]): unknown[] => rows.map((r) => r.filename);
    expect(names(await inbox().getAllAttachments({ email_id: mine }))).toEqual([`file-${mine}`]);
    expect(names(await inbox().getAllAttachments({ email_id: mine, options: { includeInline: true } }))).toEqual([
      `file-${mine}`,
      'logo',
    ]);
  });

  it('says which emails have an attachment, and never those of another workspace', async () => {
    const plain = await addEmail(home, home.campaigns[0] as string);
    await db.deleteFrom('email_attachments').where('email_id', '=', plain).execute();

    expect(await inbox().hasAttachment(mine)).toBe(true);
    expect(await inbox().hasAttachment(plain)).toBe(false);
    expect(await inbox().hasAttachment(foreign)).toBe(false);
    const flags = await inbox().hasAttachmentByEmailIds([mine, plain, foreign]);
    expect(flags.map((f) => String(f.email_id))).toEqual([mine]);
    expect(await inbox().hasAttachmentByEmailIds([])).toEqual([]);
  });

  it('reads the recipients of one email, and none for an email of another workspace', async () => {
    const recipients = new EmailRecipientsRepo();
    const addresses = async (id: string): Promise<(string | null)[]> =>
      (await recipients.getByEmailId(home.tenantId, id)).map((r) => r.email);
    expect(await addresses(mine)).toEqual([`${mine}@example.com`]);
    expect(await addresses(foreign)).toEqual([]);
  });

  it("the badge counts the user's own open emails in the Inbox of the campaign", async () => {
    const campaign = home.campaigns[0] as string;
    await addEmail(home, campaign, { assigned_to: editorId, status: 'closed' });
    await addEmail(home, campaign, { assigned_to: editorId, folder_id: '4' });
    await addEmail(home, campaign, { assigned_to: home.ownerId });
    await addEmail(home, campaign);
    expect(await inbox().countAssignedOpen({ campaignId: campaign })).toBe(1);
  });

  it("the Drafts folder holds the user's own drafts of the campaign, newest first, a page at a time", async () => {
    const campaign = home.campaigns[0] as string;
    const draft = (subject: string, values: object = {}): Promise<unknown> =>
      db
        .insertInto('email_drafts')
        .values({
          ...audit(home),
          campaign_id: campaign,
          user_id: editorId,
          subject,
          to_list: JSON.stringify([]),
          ...values,
        })
        .execute();
    await draft('First', { updated_at: new Date('2026-06-01T10:00:00Z') });
    await draft('Second', { updated_at: new Date('2026-06-02T10:00:00Z') });
    await draft('Third', { updated_at: new Date('2026-06-03T10:00:00Z') });
    await draft("A colleague's", { user_id: home.ownerId });
    await draft('Another campaign', { campaign_id: home.campaigns[1] });

    const drafts = async (page: { limit?: number; offset?: number } = {}): Promise<unknown[]> => {
      const rows = await inbox().getEmails({ campaignId: campaign, folderId: '7', ...page });
      return (rows as { subject: string | null }[]).map((r) => r.subject);
    };
    expect(await drafts()).toEqual(['Third', 'Second', 'First']);
    expect(await drafts({ limit: 1, offset: 1 })).toEqual(['Second']);
  });
});
