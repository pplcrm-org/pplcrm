import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import { DEMO_EXCLUDED_FEATURES, GATED_FEATURES, type GatedFeature } from '@common';
import { BaseRepository } from './base.repo';
import { ForbiddenError } from '../errors/app-errors';
import { publicProcedure, router } from '../../trpc';
import { assertInboxAccess, assertPlanFeature, inboxAccessGate, planFeatureGate } from './plan-gate';

/**
 * The plan gate is the contract behind GATED_FEATURES: below-minimum plans cannot mutate
 * through a gated module. Since 2026-08-10, demo mode is the one deliberate exception —
 * a workspace whose seeded demo data is still in place gates as the top self-serve tier so
 * the test drive covers every feature. Outward-facing actions stay blocked elsewhere (demo
 * guard, transactional send guard, drip worker), so these tests only concern entitlement.
 */
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

type Db = {
  insertInto: (t: string) => { values: (v: unknown) => { execute: () => Promise<void> } };
  updateTable: (t: string) => {
    set: (r: unknown) => { where: (a: string, b: string, c: unknown) => { execute: () => Promise<void> } };
  };
  deleteFrom: (t: string) => { where: (a: string, b: string, c: unknown) => { execute: () => Promise<void> } };
};

describe('assertPlanFeature / assertInboxAccess demo-mode gating', () => {
  const db = (BaseRepository as never as { _db: never })._db as never as Db;
  let tenantId: string;

  beforeEach(async () => {
    tenantId = rand();
    await db
      .insertInto('tenants')
      .values({ id: tenantId, name: 'Plan gate spec', subscription_plan: 'free' })
      .execute();
  });

  afterEach(async () => {
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  const setTenant = async (row: Record<string, unknown>): Promise<void> => {
    await db.updateTable('tenants').set(row).where('id', '=', tenantId).execute();
  };

  it('refuses gated features to a free workspace that is not in demo mode', async () => {
    await expect(assertPlanFeature(BaseRepository.dbInstance, tenantId, 'forms')).rejects.toThrow(ForbiddenError);
    await expect(assertPlanFeature(BaseRepository.dbInstance, tenantId, 'canvassing')).rejects.toThrow(
      /Campaign add-on/,
    );
    await expect(assertInboxAccess(BaseRepository.dbInstance, tenantId)).rejects.toThrow(/Movement/);
  });

  it('lets a demo workspace through every gated feature except the demo-excluded ones', async () => {
    await setTenant({ demo_mode_at: new Date() });
    for (const feature of Object.keys(GATED_FEATURES) as GatedFeature[]) {
      if (DEMO_EXCLUDED_FEATURES.has(feature)) continue;
      await expect(assertPlanFeature(BaseRepository.dbInstance, tenantId, feature)).resolves.toBeUndefined();
    }
    await expect(assertInboxAccess(BaseRepository.dbInstance, tenantId)).resolves.toBeUndefined();
  });

  // The scriptable API stays on the STORED plan during the demo: data loaded through a key
  // outlives the demo exit, so elevating it let an unpaid workspace bulk-load a list and keep
  // it on Free (REVIEW7 C2).
  it('keeps the API gated on the stored plan even in demo mode', async () => {
    await setTenant({ demo_mode_at: new Date() });
    await expect(assertPlanFeature(BaseRepository.dbInstance, tenantId, 'api')).rejects.toThrow(ForbiddenError);
  });

  it('opens canvassing with the Campaign add-on on either paid plan, and only while it is on', async () => {
    const canvass = (): Promise<void> => assertPlanFeature(BaseRepository.dbInstance, tenantId, 'canvassing');
    await setTenant({ subscription_plan: 'movement' });
    await expect(canvass()).rejects.toThrow(/Campaign add-on/);
    for (const subscription_plan of ['grassroots', 'movement']) {
      await setTenant({ subscription_plan, campaign_addon_status: 'active' });
      await expect(canvass()).resolves.toBeUndefined();
    }
    await setTenant({ campaign_addon_status: 'past_due' });
    await expect(canvass()).resolves.toBeUndefined();
    await setTenant({ campaign_addon_status: 'canceled' });
    await expect(canvass()).rejects.toThrow(/Campaign add-on/);
    await setTenant({ subscription_plan: 'free', campaign_addon_status: 'active' });
    await expect(canvass()).rejects.toThrow(/Campaign add-on/);
  });

  it('opens boundary maps with Movement or with the Campaign add-on, and names both when it refuses', async () => {
    const maps = (): Promise<void> => assertPlanFeature(BaseRepository.dbInstance, tenantId, 'boundaryMaps');
    const refused = /need the Movement plan or the Campaign add-on/;
    await expect(maps()).rejects.toThrow(refused);
    await setTenant({ subscription_plan: 'grassroots' });
    await expect(maps()).rejects.toThrow(refused);
    await setTenant({ campaign_addon_status: 'active' });
    await expect(maps()).resolves.toBeUndefined();
    await setTenant({ campaign_addon_status: 'canceled' });
    await expect(maps()).rejects.toThrow(refused);
    await setTenant({ subscription_plan: 'movement' });
    await expect(maps()).resolves.toBeUndefined();
  });

  it('re-locks gated features the moment demo mode ends', async () => {
    await setTenant({ demo_mode_at: new Date() });
    await expect(assertPlanFeature(BaseRepository.dbInstance, tenantId, 'deliveries')).resolves.toBeUndefined();

    await setTenant({ demo_mode_at: null });
    await expect(assertPlanFeature(BaseRepository.dbInstance, tenantId, 'deliveries')).rejects.toThrow(ForbiddenError);
  });
});

/** The two gates as a request meets them. Reading what was made on a paid plan stays possible, except for the inbox. */
describe('the plan gate on a request', () => {
  const tenantId = rand();
  const caller = () => {
    const forms = publicProcedure.use(planFeatureGate('forms'));
    const inbox = publicProcedure.use(inboxAccessGate());
    return router({
      readForms: forms.query(() => 'read'),
      saveForm: forms.mutation(() => 'saved'),
      readInbox: inbox.query(() => 'read'),
      sendMail: inbox.mutation(() => 'sent'),
    }).createCaller({ auth: { tenant_id: tenantId } } as never);
  };
  const setPlan = (subscription_plan: string) =>
    BaseRepository.dbInstance.updateTable('tenants').set({ subscription_plan }).where('id', '=', tenantId).execute();

  beforeAll(async () => {
    await BaseRepository.dbInstance
      .insertInto('tenants')
      .values({ id: tenantId, name: 'Plan gate request', subscription_plan: 'free' })
      .execute();
  });
  afterAll(async () => {
    await BaseRepository.dbInstance.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('on Free: refuses changes, leaves reads open, and closes the inbox for both', async () => {
    await setPlan('free');
    const free = caller();
    await expect(free.saveForm()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await free.readForms()).toBe('read');
    await expect(free.readInbox()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(free.sendMail()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('on Grassroots: allows forms, and closes the inbox for reading and sending', async () => {
    await setPlan('grassroots');
    const grassroots = caller();
    expect(await grassroots.saveForm()).toBe('saved');
    await expect(grassroots.readInbox()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(grassroots.sendMail()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('on the plan that includes them: lets everything through', async () => {
    await setPlan('movement');
    const paid = caller();
    expect([await paid.saveForm(), await paid.readForms(), await paid.readInbox(), await paid.sendMail()]).toEqual([
      'saved',
      'read',
      'read',
      'sent',
    ]);
  });
});
