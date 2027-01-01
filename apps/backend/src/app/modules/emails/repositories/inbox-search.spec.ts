import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ALL_FOLDERS } from '../../../../../../../libs/common/src/lib/emails';
import { BaseRepository } from '../../../lib/base.repo';
import { EmailDraftsRepo } from './email-drafts.repo';
import { EmailRepo } from './email.repo';

describe('inbox search', () => {
  const db = BaseRepository.dbInstance;
  const repo = new EmailRepo();
  const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
  const { INBOX, SENT } = ALL_FOLDERS;
  const workspaces: string[] = [];

  async function workspace() {
    const [tenantId, userId, campaignId, householdId] = [rand(), rand(), rand(), rand()];
    workspaces.push(tenantId);
    const by = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
    await db.insertInto('tenants').values({ id: tenantId, name: 'T' }).execute();
    await db
      .insertInto('authusers')
      .values({
        ...by,
        id: userId,
        email: `user-${userId}@example.com`,
        password: 'password',
        first_name: 'Test',
        last_name: 'User',
        role: 'owner',
        verified: true,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ ...by, id: campaignId, admin_id: userId, name: 'C' })
      .execute();
    await db
      .insertInto('households')
      .values({ ...by, id: householdId, campaign_id: campaignId })
      .execute();

    return {
      tenantId,
      userId,
      campaignId,
      addEmail: (subject: string | null, from: string, extra: Record<string, unknown> = {}) =>
        db
          .insertInto('emails')
          .values({ ...by, campaign_id: campaignId, folder_id: INBOX, from_email: from, subject, ...extra })
          .execute(),
      addPerson: (first_name: string, last_name: string, email: string, email2: string | null = null) =>
        db
          .insertInto('persons')
          .values({
            ...by,
            id: rand(),
            campaign_id: campaignId,
            household_id: householdId,
            first_name,
            last_name,
            email,
            email2,
          })
          .execute(),
      find: async (text: string, folder: string = INBOX, limit = 50, offset = 0) =>
        (await repo.getByFolderWithAttachmentFlag(userId, tenantId, campaignId, folder, limit, offset, 'newest', text))
          .map((row) => row.subject)
          .sort(),
    };
  }
  let ws: Awaited<ReturnType<typeof workspace>>;

  beforeEach(async () => {
    ws = await workspace();
  });
  afterEach(async () => {
    for (const tenantId of workspaces.splice(0)) {
      for (const table of ['email_drafts', 'emails', 'persons', 'households', 'campaigns', 'authusers'] as const) {
        await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
      }
      await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
    }
  });

  it('finds part of the subject or of the address, in any letter case', async () => {
    await ws.addEmail('Budget meeting', 'a@example.com');
    await ws.addEmail('Lawn sign', 'treasurer-budget@example.com');
    await ws.addEmail('Other', 'b@example.com');
    await ws.addEmail(null, 'c@example.com');
    expect(await ws.find('BUDGET')).toEqual(['Budget meeting', 'Lawn sign']);
    expect(await ws.find('')).toHaveLength(4);
  });

  it('finds the name from the From header, and the full name of a sender in People by either address', async () => {
    await ws.addEmail('header', 'js@example.com', { from_name: 'Jane Smith' });
    await ws.addEmail('primary', 'p@example.com');
    await ws.addEmail('second', 's2@example.com');
    await ws.addPerson('Jane', 'Smith', 'p@example.com');
    await ws.addPerson('Jane', 'Smithers', 's1@example.com', 's2@example.com');
    expect(await ws.find('jane smith')).toEqual(['header', 'primary', 'second']);
  });

  it('takes % and _ as typed, and * as any text', async () => {
    await ws.addEmail('50% off', 'a@example.com');
    await ws.addEmail('50 people', 'b@example.com');
    expect(await ws.find('50%')).toEqual(['50% off']);
    expect(await ws.find('50_')).toEqual([]);
    expect(await ws.find('50*people')).toEqual(['50 people']);
  });

  it('stays in the open folder, and reads the To line only of mail the workspace sent', async () => {
    await ws.addEmail('received', 'a@example.com', { to_email: 'office@example.com' });
    await ws.addEmail('sent', 'me@example.com', { folder_id: SENT, to_email: 'office@example.com' });
    expect(await ws.find('office')).toEqual([]);
    expect(await ws.find('office', SENT)).toEqual(['sent']);
  });

  it('pages through the matches only', async () => {
    for (let i = 0; i < 5; i++) {
      await ws.addEmail(`match ${i}`, 'a@example.com', { date_sent: new Date(Date.UTC(2026, 10, 1, 0, i * 2)) });
      await ws.addEmail(`no ${i}`, 'a@example.com', { date_sent: new Date(Date.UTC(2026, 10, 1, 0, i * 2 + 1)) });
    }
    expect(await ws.find('match', INBOX, 3, 0)).toEqual(['match 2', 'match 3', 'match 4']);
    expect(await ws.find('match', INBOX, 3, 3)).toEqual(['match 0', 'match 1']);
  });

  it('never finds the mail of another workspace', async () => {
    const other = await workspace();
    await other.addEmail('Budget', 'a@example.com');
    expect(await ws.find('budget')).toEqual([]);
    expect(await other.find('budget')).toEqual(['Budget']);
  });

  it('searches the subject and the recipients of drafts', async () => {
    const drafts = new EmailDraftsRepo();
    const save = (subject: string, to_list: string[]) =>
      drafts.saveDraft(ws.tenantId, ws.campaignId, ws.userId, { subject, to_list });
    await save('Budget', ['a@example.com']);
    await save('Hello', ['b@example.com', 'jane@example.com']);
    const find = async (text: string) =>
      (await drafts.listByUser(ws.tenantId, ws.campaignId, ws.userId, 50, 0, text)).map((d) => d.subject);
    expect(await find('budget')).toEqual(['Budget']);
    expect(await find('JANE')).toEqual(['Hello']);
    expect(await find('nobody')).toEqual([]);
  });
});
