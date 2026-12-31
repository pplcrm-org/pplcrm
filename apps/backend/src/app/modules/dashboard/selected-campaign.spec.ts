import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { hashToken } from '../../lib/token-hash';
import { CampaignsRouter } from '../campaigns/trpc.router';
import { EmailsRouter } from '../emails/trpc.router';
import { computeDashboardSnapshot } from './dashboard-stats.service';
import { DashboardRouter } from './trpc.router';

/**
 * A04-5, A04-6, A04-10. The dashboard of an Admin and the pages its numbers open. The Help Center says: "Click a
 * count to open the corresponding records". The inbox shows the selected campaign.
 */
const db = BaseRepository.dbInstance;
const rand = (): string => String(Math.floor(Math.random() * 100_000_000) + 10_000_000);
type Context = Parameters<typeof DashboardRouter.createCaller>[0];

const INBOX = '11';
const SENT = '3';
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

describe('the dashboard of an Admin with more than one campaign', () => {
  let tenantId: string;
  let adminId: string;
  let admin: Context;
  let editor: Context;
  let office: string;
  let election: string;
  const by = () => ({ tenant_id: tenantId, createdby_id: adminId, updatedby_id: adminId });

  async function seedUser(role: string, campaign_id: string | null): Promise<{ id: string; ctx: Context }> {
    const id = rand();
    const token = `dash-${rand()}`;
    await db
      .insertInto('authusers')
      .values({
        id,
        tenant_id: tenantId,
        email: `dash-${id}@example.com`,
        password: 'password',
        first_name: role,
        last_name: 'Caller',
        verified: true,
        role,
        campaign_id,
        createdby_id: id,
        updatedby_id: id,
      })
      .execute();
    await db
      .insertInto('sessions')
      .values({
        session_id: hashToken(token),
        user_id: id,
        tenant_id: tenantId,
        ip_address: '127.0.0.1',
        status: 'active',
        expires_at: new Date(Date.now() + HOUR_MS),
      })
      .execute();
    const ctx = {
      auth: { tenant_id: tenantId, user_id: id, session_id: token },
      res: { status: () => undefined },
    } as unknown as Context;
    return { id, ctx };
  }

  async function seedCampaign(name: string, kind: 'office' | 'election'): Promise<string> {
    const row = await db
      .insertInto('campaigns')
      .values({ ...by(), admin_id: adminId, name, kind })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  }

  async function seedEmail(campaign_id: string, folder_id: string, created_at: Date): Promise<string> {
    const row = await db
      .insertInto('emails')
      .values({
        ...by(),
        campaign_id,
        folder_id,
        from_email: folder_id === INBOX ? 'ana@example.org' : 'us@example.org',
        to_email: folder_id === INBOX ? 'us@example.org' : 'ana@example.org',
        subject: 'Hello',
        status: 'open',
        is_favourite: false,
        created_at,
        updated_at: created_at,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  }

  async function seedNewsletter(campaign_id: string, name: string, status: string, updated_at: Date): Promise<string> {
    const send_date = status === 'scheduled' ? new Date(Date.now() + DAY_MS) : null;
    const row = await db
      .insertInto('newsletters')
      .values({ ...by(), campaign_id, name, subject: 'S', status, updated_at, send_date })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  }

  async function seedDeliveredSigns(campaign_id: string, count: number): Promise<void> {
    for (let i = 0; i < count; i++) {
      const household = await db
        .insertInto('households')
        .values({ ...by(), campaign_id })
        .returning('id')
        .executeTakeFirstOrThrow();
      await db
        .insertInto('delivery_requests')
        .values({ ...by(), campaign_id, household_id: String(household.id), status: 'delivered' })
        .execute();
    }
  }

  beforeEach(async () => {
    tenantId = rand();
    await db
      .insertInto('tenants')
      .values({ id: tenantId, name: 'Dashboard', subscription_plan: 'movement', campaign_addon_status: 'active' })
      .execute();
    ({ id: adminId, ctx: admin } = await seedUser('admin', null));
    await db
      .insertInto('profiles')
      .values({ ...by(), auth_id: adminId, preferences: JSON.stringify({}) })
      .execute();
    office = await seedCampaign('The office', 'office');
    election = await seedCampaign('The election', 'election');
    editor = (await seedUser('user', office)).ctx;
    await CampaignsRouter.createCaller(admin).setActiveCampaign(office);
  });

  afterEach(async () => {
    await db.updateTable('authusers').set({ campaign_id: null }).where('tenant_id', '=', tenantId).execute();
    for (const table of [
      'background_jobs',
      'user_activity',
      'email_recipients',
      'emails',
      'newsletters',
      'delivery_requests',
      'households',
      'dashboard_stats_snapshots',
      'profiles',
      'sessions',
      'campaigns',
      'authusers',
    ] as const) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  /** The number on the dashboard, and the number of rows on the page that the number links to. */
  async function countAndRows(ctx: Context): Promise<{ dashboard: number; inbox: number }> {
    const stats = await DashboardRouter.createCaller(ctx).getStats({ campaignId: office });
    const emails = await EmailsRouter.createCaller(ctx as never).getEmails({ campaignId: office, folderId: INBOX });
    return { dashboard: stats.unassignedCount, inbox: emails.filter((row) => row.assigned_to == null).length };
  }

  it('an email of the selected campaign is counted and is in the inbox', async () => {
    await seedEmail(office, INBOX, new Date());
    expect(await countAndRows(admin)).toEqual({ dashboard: 1, inbox: 1 });
  });

  it('an Editor of the office is not counted the mail of the election', async () => {
    await seedEmail(election, INBOX, new Date());
    expect(await countAndRows(editor)).toEqual({ dashboard: 0, inbox: 0 });
  });

  it('counts as many unassigned emails as the inbox that the count opens', async () => {
    await seedEmail(office, INBOX, new Date());
    await seedEmail(election, INBOX, new Date());
    await seedEmail(election, INBOX, new Date());
    const { dashboard, inbox } = await countAndRows(admin);
    expect(dashboard).toBe(inbox);
  });

  it('counts for the selected campaign what its pages list, and keeps the open count of the statistics for all', async () => {
    await seedEmail(office, INBOX, new Date(Date.now() - 30 * DAY_MS));
    await seedEmail(election, INBOX, new Date(Date.now() - 30 * DAY_MS));
    await seedEmail(election, INBOX, new Date(Date.now() - 30 * DAY_MS));
    await db.updateTable('emails').set({ assigned_to: adminId }).where('tenant_id', '=', tenantId).execute();
    await seedNewsletter(election, 'Vote today', 'draft', new Date());
    await seedDeliveredSigns(election, 2);
    await seedDeliveredSigns(office, 1);

    const caller = DashboardRouter.createCaller(admin);
    const stats = await caller.getStats({ campaignId: office });
    const mine = stats.userLive.find((user) => user.user_id === adminId);
    expect(stats.totalOpenCount).toBe(1);
    expect(stats.statisticsOpenCount).toBe(3);
    expect(mine).toMatchObject({ openCount: 3, emailSlaBreaches: 1 });
    expect(stats.draftNewsletter).toBeNull();
    expect(stats.field.signsDelivered7d).toBe(1);
    expect((await caller.getBreachedEmails({ page: 1, limit: 25, campaignId: office })).totalCount).toBe(1);

    const other = await caller.getStats({ campaignId: election });
    expect(other.totalOpenCount).toBe(2);
    expect(other.draftNewsletter?.name).toBe('Vote today');
    expect(other.field.signsDelivered7d).toBe(2);
  });

  it('refuses an Editor who asks for the counts of another campaign', async () => {
    const caller = DashboardRouter.createCaller(editor);
    await expect(caller.getStats({ campaignId: election })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(caller.getBreachedEmails({ page: 1, limit: 25, campaignId: election })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('shows an Editor only the numbers of their campaign when none is named', async () => {
    await seedEmail(office, INBOX, new Date());
    await seedEmail(election, INBOX, new Date());
    const stats = await DashboardRouter.createCaller(editor).getStats();
    expect([stats.totalOpenCount, stats.statisticsOpenCount]).toEqual([1, 1]);
  });

  it('offers the latest draft of the office while the election has only a scheduled newsletter', async () => {
    const draft = await seedNewsletter(office, 'June update', 'draft', new Date(Date.now() - DAY_MS));
    await seedNewsletter(election, 'Vote today', 'scheduled', new Date());
    expect((await DashboardRouter.createCaller(admin).getStats({ campaignId: office })).draftNewsletter?.id).toBe(
      draft,
    );
  });

  it('offers no draft of an archived campaign, also while that campaign is selected', async () => {
    await seedNewsletter(election, 'Vote today', 'draft', new Date());
    await CampaignsRouter.createCaller(admin as never).archive(election);
    const stats = await DashboardRouter.createCaller(admin).getStats({ campaignId: election });
    expect(stats.draftNewsletter).toBeNull();
  });

  it('does not offer to send the newsletter of a campaign that was just archived', async () => {
    const draft = await seedNewsletter(office, 'June update', 'draft', new Date(Date.now() - DAY_MS));
    await seedNewsletter(election, 'Vote today', 'scheduled', new Date(Date.now() - DAY_MS));
    await CampaignsRouter.createCaller(admin as never).archive(election);
    // Without a campaign, as a browser tab of the previous build asks.
    const stats = await DashboardRouter.createCaller(admin).getStats();
    expect(stats.draftNewsletter).toMatchObject({ id: draft, name: 'June update' });
  });

  describe('an email to the office that waits for its first response', () => {
    async function writeToAna(campaign_id: string): Promise<void> {
      const id = await seedEmail(campaign_id, SENT, new Date(Date.now() - 29 * DAY_MS));
      await db
        .insertInto('email_recipients')
        .values({ ...by(), email_id: id, kind: 'to', name: null, email: 'ana@example.org', pos: 0 })
        .execute();
    }
    const responses = async (): Promise<number> =>
      (await computeDashboardSnapshot(db, tenantId)).windows.d90.responseCount;
    const overdue = async (): Promise<string[]> =>
      (
        await DashboardRouter.createCaller(editor).getBreachedEmails({ page: 1, limit: 25, campaignId: office })
      ).items.map((e) => e.id);

    it('is overdue until the office writes to its sender', async () => {
      const waiting = await seedEmail(office, INBOX, new Date(Date.now() - 30 * DAY_MS));
      expect(await overdue()).toEqual([waiting]);
      await writeToAna(office);
      expect(await overdue()).toEqual([]);
      expect(await responses()).toBe(1);
    });

    it('stays overdue when only the election campaign wrote to its sender', async () => {
      const waiting = await seedEmail(office, INBOX, new Date(Date.now() - 30 * DAY_MS));
      await writeToAna(election);
      expect(await overdue()).toEqual([waiting]);
      expect(await responses()).toBe(0);
    });
  });
});
