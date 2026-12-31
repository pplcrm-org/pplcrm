import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { ALL_FOLDERS } from '../../../../../libs/common/src/lib/emails';
import { env } from '../../env';
import { EmailsController } from '../modules/emails/controller';
import { GoogleSyncRouter } from '../modules/google-sync/trpc.router';
import { ImportsRouter } from '../modules/imports/trpc.router';
import { MsSyncRouter } from '../modules/ms-sync/trpc.router';
import { PersonsService } from '../modules/persons/services/persons.service';
import { ZapierRouter } from '../modules/zapier/zapier.trpc.router';
import { BaseRepository } from './base.repo';
import { processMentions } from './mail/mentions-util';
import { TransactionalEmailService } from './mail/transactional-mail.service';
import { StorageService } from './storage.service';
import { hashToken } from './token-hash';

/**
 * Campaign limits in contact imports, notices, Zapier and mailbox settings. The same three campaigns
 * as campaign-restriction.spec.ts: an Admin works in all of them, an Editor only in campaign X.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test-only: plain inserts of fixture rows
const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

interface Caller {
  id: string;
  session: string;
}

let tenantId: string;
let admin: Caller;
let editor: Caller;
let colleague: Caller;
let campaignX: string;
let campaignY: string;
let listInY: string;
let importId: string;

const ctx = (c: Caller) =>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the context fields these procedures read
  ({ auth: { tenant_id: tenantId, user_id: c.id, session_id: c.session } }) as any;
const FORBIDDEN = { code: 'FORBIDDEN' };

async function insert(table: string, values: Record<string, unknown>): Promise<string> {
  const row = await db
    .insertInto(table)
    .values({ tenant_id: tenantId, ...values })
    .returning('id')
    .executeTakeFirstOrThrow();
  return String(row.id);
}

async function seedCaller(firstName: string, role: string, campaign: string | null): Promise<Caller> {
  const id = rand();
  const session = `areas-${id}`;
  await insert('authusers', {
    id,
    email: `areas-${id}@example.com`,
    password: 'password',
    first_name: firstName,
    last_name: 'Caller',
    verified: true,
    role,
    campaign_id: campaign,
    createdby_id: id,
    updatedby_id: id,
  });
  await insert('sessions', {
    id: rand(),
    session_id: hashToken(session),
    user_id: id,
    ip_address: '127.0.0.1',
    status: 'active',
    expires_at: new Date(Date.now() + 60 * 60 * 1000),
  });
  return { id, session };
}

const noticesFor = async (c: Caller): Promise<number> =>
  (
    await db
      .selectFrom('notifications')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .where('user_id', '=', c.id)
      .execute()
  ).length;

beforeAll(async () => {
  vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined);
  tenantId = rand();
  await db
    .insertInto('tenants')
    .values({ id: tenantId, name: 'Campaign areas', subscription_plan: 'movement', campaign_addon_status: 'active' })
    .execute();
  admin = await seedCaller('Ada', 'admin', null);
  const audit = { createdby_id: admin.id, updatedby_id: admin.id };
  const campaign = (name: string, kind: string) => insert('campaigns', { ...audit, admin_id: admin.id, name, kind });
  await campaign('Office', 'office');
  campaignX = await campaign('X', 'election');
  campaignY = await campaign('Y', 'election');
  editor = await seedCaller('Xavier', 'user', campaignX);
  colleague = await seedCaller('Yara', 'user', campaignY);

  listInY = await insert('lists', {
    ...audit,
    campaign_id: campaignY,
    name: 'Door team',
    object: 'people',
    is_dynamic: false,
  });
  importId = await insert('data_imports', { ...audit, file_name: 'people.csv', source: 'persons' });
  const household = await insert('households', audit);
  for (const [n, campaigns] of [[campaignX], [campaignX, campaignY], [campaignY]].entries()) {
    const email = `imported-${n}@example.com`;
    const person = await insert('persons', { ...audit, household_id: household, email, file_id: importId });
    for (const campaign_id of campaigns)
      await insert('campaign_subscriptions', { ...audit, campaign_id, person_id: person, email });
  }
}, 60_000);

afterAll(async () => {
  vi.restoreAllMocks();
  await db.updateTable('authusers').set({ campaign_id: null }).where('tenant_id', '=', tenantId).execute();
  for (const table of [
    'background_jobs',
    'user_activity',
    'notifications',
    'google_oauth_tokens',
    'emails',
    'campaign_subscriptions',
    'map_peoples_tags',
    'map_lists_persons',
    'lists',
    'tags',
    'persons',
    'households',
    'data_imports',
    'sessions',
    'campaigns',
    'authusers',
  ]) {
    await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
  }
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
}, 60_000);

describe('contact imports', () => {
  async function importInto(listName: string, by: Caller, email: string): Promise<void> {
    const audit = { createdby_id: by.id, updatedby_id: by.id };
    const id = await insert('data_imports', { ...audit, file_name: 'a.csv', source: 'persons', status: 'processing' });
    await new PersonsService().processImportRows(
      id,
      tenantId,
      by.id,
      campaignX,
      [],
      0,
      [{ first_name: 'New', email }],
      {
        listName,
      },
    );
  }
  const listsNamed = (name: string) =>
    db
      .selectFrom('lists')
      .select(['id', 'campaign_id'])
      .where('tenant_id', '=', tenantId)
      .where('name', '=', name)
      .execute();
  const membersOf = async (list: string): Promise<number> =>
    (
      await db
        .selectFrom('map_lists_persons')
        .select('person_id')
        .where('tenant_id', '=', tenantId)
        .where('list_id', '=', list)
        .execute()
    ).length;

  it("an Editor who names another campaign's list gets a list of their own instead", async () => {
    await importInto('Door team', editor, 'editor-import@example.com');
    expect(await membersOf(listInY)).toBe(0);
    const own = (await listsNamed('Door team')).find(
      (l: { campaign_id: unknown }) => String(l.campaign_id) === campaignX,
    );
    expect(await membersOf(String(own?.id))).toBe(1);
    await db.deleteFrom('map_lists_persons').where('tenant_id', '=', tenantId).where('list_id', '=', own.id).execute();
    await db.deleteFrom('lists').where('tenant_id', '=', tenantId).where('id', '=', own.id).execute();
  });

  it("an Admin may still add people to any campaign's list", async () => {
    await importInto('Door team', admin, 'admin-import@example.com');
    expect(await membersOf(listInY)).toBe(1);
    expect(await listsNamed('Door team')).toHaveLength(1);
  });

  it('the import history counts records of other campaigns for an Admin only', async () => {
    const row = async (c: Caller) =>
      (await ImportsRouter.createCaller(ctx(c)).getAll()).find((item) => String(item.id) === importId);
    expect(await row(admin)).toMatchObject({ campaignSubscriptionCount: 4, hasOtherCampaignRecords: false });
    expect(await row(editor)).toMatchObject({ campaignSubscriptionCount: 2, hasOtherCampaignRecords: true });
  });

  it("a colleague's import can be deleted or downloaded only by its owner, an Admin or an Owner", async () => {
    const id = await insert('data_imports', {
      createdby_id: editor.id,
      updatedby_id: editor.id,
      file_name: 'mine.csv',
      source: 'persons',
      status: 'completed',
      source_file_key: 'imports/source/test.csv',
    });
    const api = (c: Caller) => ImportsRouter.createCaller(ctx(c));
    const row = async (c: Caller) => (await api(c).getAll()).find((item) => String(item.id) === id);

    expect(await row(colleague)).toMatchObject({ ownedByOther: true, canDownloadSource: false });
    expect(await row(editor)).toMatchObject({ ownedByOther: false, canDownloadSource: true });
    expect(await row(admin)).toMatchObject({ ownedByOther: false, canDownloadSource: true });

    await expect(api(colleague).delete({ id })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await row(editor)).toBeDefined();

    vi.spyOn(StorageService.prototype, 'delete').mockResolvedValue(undefined);
    await api(editor).delete({ id });
    expect(await row(editor)).toBeUndefined();
  });
});

describe('notices', () => {
  it('a mention in a comment on mail reaches only people who can open its campaign', async () => {
    const [before, other] = [await noticesFor(editor), await noticesFor(colleague)];
    await processMentions(db, tenantId, 'Hi @xavier and @yara', 'https://app.example.com/inbox', admin.id, campaignX);
    expect(await noticesFor(editor)).toBe(before + 1);
    expect(await noticesFor(colleague)).toBe(other);
  });

  it('a mention on a shared record still reaches everyone', async () => {
    const other = await noticesFor(colleague);
    await processMentions(db, tenantId, 'Hi @yara', 'https://app.example.com/people/1', admin.id);
    expect(await noticesFor(colleague)).toBe(other + 1);
  });

  it('mail cannot be assigned to someone who cannot open its campaign, or who was deactivated', async () => {
    const audit = { createdby_id: admin.id, updatedby_id: admin.id };
    const email = await insert('emails', {
      ...audit,
      campaign_id: campaignX,
      folder_id: ALL_FOLDERS.SENT,
      from_email: 'writer@example.com',
      to_email: 'campaign@example.com',
      subject: 'Private to X',
    });
    const [own, other] = [await noticesFor(editor), await noticesFor(colleague)];
    const assign = (to: Caller) => new EmailsController().assignEmail(tenantId, email, to.id, admin.id, null, 'admin');
    const ownerOf = async () =>
      (await db.selectFrom('emails').select('assigned_to').where('id', '=', email).executeTakeFirst())?.assigned_to;

    await expect(assign(colleague)).rejects.toThrow(/can't open the campaign/);
    expect(await ownerOf()).toBeNull();
    expect(await noticesFor(colleague)).toBe(other);

    await assign(editor);
    expect(String(await ownerOf())).toBe(editor.id);
    expect(await noticesFor(editor)).toBe(own + 1);

    await db.updateTable('authusers').set({ deactivated_at: new Date() }).where('id', '=', editor.id).execute();
    try {
      await expect(assign(editor)).rejects.toThrow(/no longer an active member/);
    } finally {
      await db.updateTable('authusers').set({ deactivated_at: null }).where('id', '=', editor.id).execute();
    }
  });
});

describe('mailbox settings and Zapier webhooks', () => {
  it.each([
    ['Google', GoogleSyncRouter],
    ['Microsoft', MsSyncRouter],
  ] as const)(
    'an Editor cannot connect, disconnect or reset the %s mailbox of their campaign',
    async (_name, router) => {
      const caller = router.createCaller(ctx(editor));
      await expect(caller.getAuthUrl({ campaignId: campaignX })).rejects.toMatchObject(FORBIDDEN);
      await expect(caller.disconnect({ campaignId: campaignX })).rejects.toMatchObject(FORBIDDEN);
      await expect(caller.resetSync({ campaignId: campaignX })).rejects.toMatchObject(FORBIDDEN);
    },
  );

  it('an Editor sees the connection of their own campaign and of no other', async () => {
    const { googleClientId, googleClientSecret } = env;
    Object.assign(env, { googleClientId: 'id', googleClientSecret: 'secret' });
    const token = { access_token: 'a', refresh_token: 'r', expires_at: new Date(), google_email: 'x@example.com' };
    await insert('google_oauth_tokens', { ...token, campaign_id: campaignX, user_id: admin.id });
    const caller = GoogleSyncRouter.createCaller(ctx(editor));
    expect(JSON.stringify(await caller.getConnectionStatus({ campaignId: campaignX }))).toContain('x@example.com');
    await expect(caller.getConnectionStatus({ campaignId: campaignY })).rejects.toMatchObject(FORBIDDEN);
    Object.assign(env, { googleClientId, googleClientSecret });
  });

  it('an Editor cannot read or change the webhooks that receive contact data', async () => {
    const zapier = ZapierRouter.createCaller(ctx(editor));
    await expect(zapier.getSubscriptions()).rejects.toMatchObject(FORBIDDEN);
    const hook = { event_type: 'person.created', webhook_url: 'https://hooks.example.com/1' };
    await expect(Promise.resolve(zapier.subscribe(hook as never))).rejects.toMatchObject(FORBIDDEN);
  });
});
