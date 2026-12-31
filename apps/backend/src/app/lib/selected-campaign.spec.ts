import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { CampaignsRouter } from '../modules/campaigns/trpc.router';
import { CanvassingRouter } from '../modules/canvassing/trpc.router';
import { DeliveriesRouter } from '../modules/deliveries/trpc.router';
import { HouseholdsRouter } from '../modules/households/trpc.router';
import { NewslettersRouter } from '../modules/newsletters/trpc.router';
import { PersonsRouter } from '../modules/persons/trpc.router';
import { WebFormsRouter } from '../modules/web-forms/trpc.router';
import { BaseRepository } from './base.repo';
import { signUploadHandle } from './signed-download';
import { StorageService } from './storage.service';
import { hashToken } from './token-hash';

/**
 * What an Admin creates or counts while an election campaign is selected belongs to that campaign
 * (Campaigns §15).
 *
 * The server limits an Editor to one campaign, so an Editor's records are filed correctly without a
 * campaign in the request. An Admin is not limited: the browser must name the campaign, and a request
 * without one is filed under the office. These tests cover the requests whose input had no place for
 * the campaign. (S1:SCOPE-1, F2:OPS-5, S1:SCOPE-2, C1:FIELD-10, C1:FIELD-12, S1:SCOPE-3, S1:SCOPE-6)
 */
const db = BaseRepository.dbInstance;
const rand = (): string => String(Math.floor(Math.random() * 100_000_000) + 10_000_000);

type Context = Parameters<typeof WebFormsRouter.createCaller>[0];
type Side = 'office' | 'election';

const HOUR_MS = 60 * 60 * 1000;
const SEED_TIMEOUT_MS = 60_000;

let tenantId: string;
let adminId: string;
let admin: Context;
let editor: Context;
let office: string;
let election: string;

const audit = () => ({ tenant_id: tenantId, createdby_id: adminId, updatedby_id: adminId });

async function seedUser(role: string, assigned: string | null): Promise<{ id: string; ctx: Context }> {
  const id = rand();
  const token = `selected-${rand()}`;
  await db
    .insertInto('authusers')
    .values({
      id,
      tenant_id: tenantId,
      email: `selected-${id}@example.com`,
      password: 'password',
      first_name: role,
      last_name: 'Caller',
      verified: true,
      role,
      campaign_id: assigned,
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
  // Only the parts of the request context these procedures read.
  const ctx = {
    auth: { tenant_id: tenantId, user_id: id, session_id: token },
    res: { status: () => undefined },
  } as unknown as Context;
  return { id, ctx };
}

async function seedCampaign(name: string, kind: Side): Promise<string> {
  const row = await db
    .insertInto('campaigns')
    .values({ ...audit(), admin_id: adminId, name, kind })
    .returning('id')
    .executeTakeFirstOrThrow();
  return String(row.id);
}

async function seed(): Promise<void> {
  tenantId = rand();
  await db
    .insertInto('tenants')
    .values({ id: tenantId, name: 'Selected campaign', subscription_plan: 'movement', campaign_addon_status: 'active' })
    .execute();
  const adminUser = await seedUser('admin', null);
  adminId = adminUser.id;
  admin = adminUser.ctx;
  await db.updateTable('tenants').set({ admin_id: adminId }).where('id', '=', tenantId).execute();
  await db
    .insertInto('profiles')
    .values({ ...audit(), auth_id: adminId, preferences: JSON.stringify({}) })
    .execute();
  office = await seedCampaign('The office', 'office');
  election = await seedCampaign('The election', 'election');
  // Sign-up stores the office here, and nothing changes it later.
  await db
    .insertInto('settings')
    .values({ ...audit(), key: 'current_campaign', value: JSON.stringify({ id: office }) })
    .execute();
  editor = (await seedUser('user', election)).ctx;
  await CampaignsRouter.createCaller(admin).setActiveCampaign(election);
}

/** One approved yard-sign request at a located address, in the given campaign. */
async function seedReadyRequest(campaign_id: string): Promise<void> {
  const home = await db
    .insertInto('households')
    .values({
      ...audit(),
      street_num: '1',
      street1: `Street ${rand()}`,
      city: 'Testville',
      lat: 43.65,
      lng: -79.38,
      geocoding_status: 'success',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await db
    .insertInto('delivery_requests')
    .values({ ...audit(), campaign_id, household_id: String(home.id), status: 'approved' })
    .execute();
}

async function clearTable(
  table:
    | 'background_jobs'
    | 'user_activity'
    | 'delivery_requests'
    | 'turf_households'
    | 'turfs'
    | 'households'
    | 'data_imports'
    | 'files'
    | 'web_forms'
    | 'newsletters'
    | 'lists'
    | 'settings'
    | 'profiles'
    | 'sessions'
    | 'campaigns'
    | 'authusers',
): Promise<void> {
  await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
}

async function clearDeliveries(): Promise<void> {
  for (const table of ['delivery_requests', 'turf_households', 'turfs', 'households'] as const) await clearTable(table);
}

async function purge(): Promise<void> {
  await db.updateTable('authusers').set({ campaign_id: null }).where('tenant_id', '=', tenantId).execute();
  await db.updateTable('tenants').set({ admin_id: null }).where('id', '=', tenantId).execute();
  await clearDeliveries();
  for (const table of [
    'background_jobs',
    'user_activity',
    'data_imports',
    'files',
    'web_forms',
    'newsletters',
    'lists',
    'settings',
    'profiles',
    'sessions',
    'campaigns',
    'authusers',
  ] as const) {
    await clearTable(table);
  }
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
}

describe('what an Admin does while an election campaign is selected', () => {
  beforeAll(seed, SEED_TIMEOUT_MS);
  afterAll(purge, SEED_TIMEOUT_MS);
  afterEach(() => vi.restoreAllMocks());

  it('control: the election campaign is the one selected', async () => {
    const context = await CampaignsRouter.createCaller(admin).getContext();
    expect(String(context.active_campaign_id)).toBe(election);
  });

  describe('donation pages and forms', () => {
    afterEach(() => clearTable('web_forms'));

    async function addPage(ctx: Context, campaign_id?: string): Promise<string> {
      const page = { name: `Give ${rand()}`, form_type: 'donation' as const, campaign_id };
      await WebFormsRouter.createCaller(ctx).add(page);
      const row = await db
        .selectFrom('web_forms')
        .select('campaign_id')
        .where('tenant_id', '=', tenantId)
        .where('name', '=', page.name)
        .executeTakeFirstOrThrow();
      return String(row.campaign_id);
    }

    it('control: files the page of an Editor under their campaign, and a page that names none under the office', async () => {
      expect(await addPage(editor)).toBe(election);
      expect(await addPage(admin)).toBe(office);
    });

    it('files a new donation page under the selected campaign', async () => {
      expect(await addPage(admin, election)).toBe(election);
    });

    it('refuses a donation page for a campaign the Editor does not work in', async () => {
      await expect(addPage(editor, office)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });

    it('lists only the forms of the campaign that is asked for, and every form when none is named', async () => {
      const create = (name: string, campaign_id: string) =>
        WebFormsRouter.createCaller(admin).create({ name, type: 'signup', campaign_id });
      await create('Office form', office);
      await create('Election form', election);

      const names = async (ctx: Context, campaignId?: string) =>
        (await WebFormsRouter.createCaller(ctx).list(campaignId ? { campaignId } : undefined))
          .map((f) => f.name)
          .sort();

      expect(await names(admin)).toEqual(['Election form', 'Office form']);
      expect(await names(editor)).toEqual(['Election form']);
      expect(await names(admin, election)).toEqual(['Election form']);
      expect(await names(admin, office)).toEqual(['Office form']);
    });
  });

  // The server stored whatever campaign the request named, also an archived one, which is read-only.
  describe('newsletters', () => {
    afterEach(() => clearTable('newsletters'));
    const create = (ctx: Context, campaign_id?: string) =>
      NewslettersRouter.createCaller(ctx).create({ name: 'News', subject: 'Hello', campaign_id });
    const stored = async () =>
      (await db.selectFrom('newsletters').select('campaign_id').where('tenant_id', '=', tenantId).execute()).map(
        (row) => String(row.campaign_id),
      );

    it("files a newsletter under the campaign that is named, or under the caller's own", async () => {
      await create(admin, election);
      expect(await stored()).toEqual([election]);
      await create(editor);
      expect(await stored()).toEqual([election, election]);
    });

    it('files a newsletter that names no campaign under the office', async () => {
      await create(admin);
      expect(await stored()).toEqual([office]);
    });

    it('refuses a campaign that is archived, or that this workspace does not have', async () => {
      const archived = await seedCampaign('Finished newsletters', 'election');
      await CampaignsRouter.createCaller(admin).archive(archived);
      await expect(create(admin, archived)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      await expect(create(admin, '999999999999')).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(await stored()).toEqual([]);
    });
  });

  describe('delivery outings', () => {
    afterEach(clearDeliveries);
    const cut = (campaign_id?: string) => ({ mode: 'delivery' as const, doors_per_turf: 5, campaign_id });

    it('control: an Editor of the campaign cuts its ready request without naming the campaign', async () => {
      await seedReadyRequest(election);
      expect(await DeliveriesRouter.createCaller(editor).getReadyCount()).toBe(1);
      expect((await CanvassingRouter.createCaller(editor).cutTurfs(cut())).created).toBe(1);
    });

    it('previews and cuts the ready requests of the selected campaign, and stores the turf there', async () => {
      await seedReadyRequest(election);
      const canvassing = CanvassingRouter.createCaller(admin);

      expect((await canvassing.previewCut(cut(election))).doors).toBe(1);
      expect((await canvassing.cutTurfs(cut(election))).created).toBe(1);

      const turfs = await db.selectFrom('turfs').select('campaign_id').where('tenant_id', '=', tenantId).execute();
      expect(turfs.map((t) => String(t.campaign_id))).toEqual([election]);
      // The preview counts what the campaign's own turfs already hold.
      expect((await canvassing.previewCut(cut(election))).doors).toBe(0);
    });

    it('counts and lists the requests of the campaign that is asked for', async () => {
      await seedReadyRequest(election);
      await seedReadyRequest(office);
      await seedReadyRequest(office);
      const deliveries = DeliveriesRouter.createCaller(admin);

      expect(await deliveries.getReadyCount()).toBe(3);
      expect(await deliveries.getReadyCount({ campaignId: election })).toBe(1);
      expect(await deliveries.getRequestCounts({ campaignId: election })).toMatchObject({ approved: 1 });
      expect((await deliveries.getAllRequests({ campaignId: election })).count).toBe(1);
      expect((await deliveries.getAllRequests({ campaignId: office })).rows).toHaveLength(2);
      await expect(DeliveriesRouter.createCaller(editor).getReadyCount({ campaignId: office })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
    });
  });

  describe('door-knocking turfs', () => {
    afterEach(async () => {
      await clearDeliveries();
      await clearTable('lists');
    });

    it('cuts doors for the selected campaign even when an office turf already covers them', async () => {
      await seedReadyRequest(office); // Only its located household matters here.
      const canvassing = CanvassingRouter.createCaller(admin);
      const cut = (campaign_id: string) => ({ doors_per_turf: 5, campaign_id });
      expect((await canvassing.cutTurfs(cut(office))).created).toBe(1);

      expect(await canvassing.previewCut(cut(election))).toMatchObject({ doors: 1, already_in_turf: 0 });
      expect((await canvassing.cutTurfs(cut(election))).created).toBe(1);
      const turfs = await db.selectFrom('turfs').select('campaign_id').where('tenant_id', '=', tenantId).execute();
      expect(turfs.map((t) => String(t.campaign_id)).sort()).toEqual([office, election].sort());
    });

    it('says that an archived campaign is read-only instead of previewing a cut it would refuse', async () => {
      const archived = await seedCampaign('Finished', 'election');
      await CampaignsRouter.createCaller(admin).archive(archived);
      await expect(
        CanvassingRouter.createCaller(admin).previewCut({ doors_per_turf: 5, campaign_id: archived }),
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    });

    it('makes a separate preset list for each campaign and reuses only its own', async () => {
      const canvassing = CanvassingRouter.createCaller(admin);
      const preset = 'supporters' as const;
      const forOffice = await canvassing.ensureUniverseList({ preset, campaign_id: office });
      const first = await canvassing.ensureUniverseList({ preset, campaign_id: election });
      const second = await canvassing.ensureUniverseList({ preset, campaign_id: election });

      expect(forOffice.reused).toBe(false);
      expect(first.reused).toBe(false);
      expect(first.list_id).not.toBe(forOffice.list_id);
      expect(second).toEqual({ ...first, reused: true });
      const list = await db
        .selectFrom('lists')
        .select('campaign_id')
        .where('tenant_id', '=', tenantId)
        .where('id', '=', first.list_id)
        .executeTakeFirstOrThrow();
      expect(String(list.campaign_id)).toBe(election);
    });
  });

  describe('imports', () => {
    const upload = (campaign_id?: string) => {
      vi.spyOn(StorageService.prototype, 'getSizeBytes').mockResolvedValue(100);
      return { upload_handle: signUploadHandle(`imports/source/${tenantId}/${rand()}.csv`, tenantId), campaign_id };
    };
    /** The campaign the background job will file the imported records under. */
    async function jobCampaign(importId: unknown): Promise<unknown> {
      const jobs = await db.selectFrom('background_jobs').select('payload').where('tenant_id', '=', tenantId).execute();
      const payloads = jobs.map((job) => job.payload as unknown as { import_id?: unknown; campaign_id?: unknown });
      return payloads.find((payload) => String(payload.import_id) === String(importId))?.campaign_id;
    }

    const importPeople = async (ctx: Context, campaign_id?: string) => {
      const input = { ...upload(campaign_id), mapping: { '0': 'email' as const }, list_name: `Imported ${rand()}` };
      return jobCampaign((await PersonsRouter.createCaller(ctx).import(input)).import_id);
    };
    const importHouseholds = async (ctx: Context, campaign_id?: string) => {
      const input = { ...upload(campaign_id), mapping: { '0': 'street1' as const } };
      return jobCampaign((await HouseholdsRouter.createCaller(ctx).import(input)).import_id);
    };

    it('control: an import by an Editor is for the campaign they work in', async () => {
      expect(await importPeople(editor)).toBe(election);
    });

    it('runs an import of people for the selected campaign', async () => {
      expect(await importPeople(admin, election)).toBe(election);
    });

    it('runs an import of households for the selected campaign', async () => {
      expect(await importHouseholds(admin, election)).toBe(election);
    });

    it('refuses a campaign that is archived, or that this workspace does not have', async () => {
      const archived = await seedCampaign('Finished too', 'election');
      await CampaignsRouter.createCaller(admin).archive(archived);
      const unknown = '999999999999';
      for (const run of [importPeople, importHouseholds]) {
        await expect(run(admin, archived)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
        await expect(run(admin, unknown)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      }
    });
  });
});
