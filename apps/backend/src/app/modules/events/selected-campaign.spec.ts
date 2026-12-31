import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { hashToken } from '../../lib/token-hash';
import { CampaignsRouter } from '../campaigns/trpc.router';
import { EventsRouter } from './trpc.router';

/**
 * A04-4. The Events page sends the selected campaign with its request ("the events pages show the
 * active context's events", events-frontend-service.ts). The server must answer with that campaign's
 * events, as it does for newsletters, forms and lists.
 */
const db = BaseRepository.dbInstance;
const rand = (): string => String(Math.floor(Math.random() * 100_000_000) + 10_000_000);
type Context = Parameters<typeof EventsRouter.createCaller>[0];
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

describe('the Events page of an Admin who selected a campaign', () => {
  let tenantId: string;
  let adminId: string;
  let admin: Context;
  let editor: Context;
  let office: string;
  let election: string;
  const by = () => ({ tenant_id: tenantId, createdby_id: adminId, updatedby_id: adminId });

  async function seedUser(role: string, campaign_id: string | null): Promise<{ id: string; ctx: Context }> {
    const id = rand();
    const token = `events-${rand()}`;
    await db
      .insertInto('authusers')
      .values({
        id,
        tenant_id: tenantId,
        email: `events-${id}@example.com`,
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

  const names = async (ctx: Context, options: object): Promise<string[]> =>
    (await EventsRouter.createCaller(ctx).getAll(options)).rows.map((row) => String(row.name));

  beforeAll(async () => {
    tenantId = rand();
    await db
      .insertInto('tenants')
      .values({ id: tenantId, name: 'Events', subscription_plan: 'movement', campaign_addon_status: 'active' })
      .execute();
    ({ id: adminId, ctx: admin } = await seedUser('admin', null));
    await db
      .insertInto('profiles')
      .values({ ...by(), auth_id: adminId, preferences: JSON.stringify({}) })
      .execute();
    office = await seedCampaign('The office', 'office');
    election = await seedCampaign('The election', 'election');
    editor = (await seedUser('user', election)).ctx;
    await CampaignsRouter.createCaller(admin).setActiveCampaign(election);
    for (const [name, campaign_id] of [
      ['Town hall', office],
      ['Rally', election],
    ] as const) {
      await EventsRouter.createCaller(admin).add({
        name,
        slug: `events-${rand()}`,
        campaign_id,
        start_time: new Date(Date.now() + DAY_MS),
        end_time: new Date(Date.now() + DAY_MS + HOUR_MS),
      });
    }
  });

  afterAll(async () => {
    await db.updateTable('authusers').set({ campaign_id: null }).where('tenant_id', '=', tenantId).execute();
    for (const table of [
      'background_jobs',
      'user_activity',
      'events',
      'profiles',
      'sessions',
      'campaigns',
      'authusers',
    ] as const) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('an Editor of the election sees the events of the election only', async () => {
    expect(await names(editor, { campaignId: election })).toEqual(['Rally']);
  });

  it('shows an Admin the events of the selected campaign only', async () => {
    expect(await names(admin, { campaignId: election })).toEqual(['Rally']);
    expect((await EventsRouter.createCaller(admin).getAll({ campaignId: election })).count).toBe(1);
  });

  it('gives an Admin who names no campaign every event, each with its campaign', async () => {
    const { rows } = await EventsRouter.createCaller(admin).getAll({});
    expect(rows.map((row) => [row.name, String(row.campaign_id)]).sort()).toEqual([
      ['Rally', election],
      ['Town hall', office],
    ]);
  });

  it('gives an Editor who names no campaign only the events of their own', async () => {
    expect(await names(editor, {})).toEqual(['Rally']);
  });
});
