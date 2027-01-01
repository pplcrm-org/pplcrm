import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

vi.mock('../../../env', async (importOriginal) => {
  const actual = (await importOriginal()) as any;
  return {
    env: {
      ...actual.env,
      stripeSecretKey: 'sk_test_not_a_real_key',
      stripePlanGrassrootsPriceId: 'price_grassroots',
      stripePlanMovementPriceId: 'price_movement',
      stripePlanGrassrootsAnnualPriceId: 'price_grassroots_annual',
      stripePlanMovementAnnualPriceId: 'price_movement_annual',
      stripeCustomDomainPriceId: 'price_domain',
      stripeCustomDomainAnnualPriceId: 'price_domain_annual',
      publicBaseDomain: 'pplforms.test',
    },
  };
});

const stripe = vi.hoisted(() => ({
  retrieve: vi.fn(),
  update: vi.fn(),
  cancel: vi.fn(),
  list: vi.fn(),
  checkout: vi.fn(),
}));
vi.mock('stripe', () => ({
  default: class MockStripe {
    static errors = { StripeError: Error, StripeConnectionError: Error };
    subscriptions = stripe;
    checkout = { sessions: { create: stripe.checkout } };
    customers = { create: vi.fn() };
  },
}));

const cloudflare = vi.hoisted(() => ({
  configured: true,
  create: vi.fn(),
  get: vi.fn(),
  find: vi.fn(),
  remove: vi.fn(),
}));
vi.mock('../../lib/cloudflare-custom-hostnames', () => {
  class DuplicateHostnameError extends Error {}
  return {
    DuplicateHostnameError,
    isCloudflareConfigured: () => cloudflare.configured,
    createCustomHostname: cloudflare.create,
    getCustomHostname: cloudflare.get,
    findCustomHostname: cloudflare.find,
    deleteCustomHostname: cloudflare.remove,
    deleteCustomHostnameQuietly: async (id: string | null) => {
      if (id) await cloudflare.remove(id);
    },
  };
});

import { CUSTOM_DOMAIN_TAKEN_MESSAGE, type IAuthKeyPayload } from '../../../../../../libs/common/src';
import { BadRequestError, ConflictError, PreconditionFailedError } from '../../errors/app-errors';
import { BaseRepository } from '../../lib/base.repo';
import { DuplicateHostnameError } from '../../lib/cloudflare-custom-hostnames';
import { customDomainDns } from '../../lib/custom-domain';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { resolveTenantFromRequest } from '../../lib/public-tenant';
import { BillingController } from '../billing/controller';
import { SettingsController } from './controller';

/**
 * The Custom domain add-on: a subscription of its own beside the plan's, which lets a workspace show
 * its public pages at one domain of its own. The domain lasts as long as the add-on does.
 */
const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
const DAY_S = 24 * 60 * 60;
const nowS = (): number => Math.floor(Date.now() / 1000);

interface FakeSubscription {
  id: string;
  status: string;
  metadata: Record<string, string>;
  cancel_at_period_end: boolean;
  items: { data: { id: string; price: { id: string }; quantity: number; current_period_end: number }[] };
}

describe('the Custom domain add-on', () => {
  const billing = new BillingController();
  const settings = new SettingsController();
  const tenants: string[] = [];
  let subs: Map<string, FakeSubscription>;
  let renewsAt: number;
  let dns: MockInstance<(typeof customDomainDns)['cnameTargets']>;

  interface Workspace {
    tenantId: string;
    auth: IAuthKeyPayload;
    customer: string;
    planSub: string;
    addonSub: string;
  }

  const put = (id: string, price: string, extra: Partial<FakeSubscription> = {}): FakeSubscription => {
    const sub = {
      id,
      status: 'active',
      metadata: {},
      cancel_at_period_end: false,
      items: { data: [{ id: `si_${price}`, price: { id: price }, quantity: 1, current_period_end: renewsAt }] },
      ...extra,
    };
    subs.set(id, sub);
    return sub;
  };
  const row = (w: Workspace) =>
    db.selectFrom('tenants').selectAll().where('id', '=', w.tenantId).executeTakeFirstOrThrow();
  const setRow = (w: Workspace, change: object) =>
    db.updateTable('tenants').set(change).where('id', '=', w.tenantId).execute();
  const event = (type: string, object: object) => ({ id: `evt_${rand()}`, type, created: nowS(), data: { object } });
  const notify = (w: Workspace, id: string, type = 'customer.subscription.updated') =>
    billing.processWebhookEvent(event(type, { ...subs.get(id), customer: w.customer }) as never);
  const host = (): string => `www.church-${rand()}.org`;
  const pending = (id: string, hostname: string) => ({ id, hostname, active: false, problem: null });
  const addressOf = (w: Workspace): string => `riverside-${w.tenantId}.pplforms.test`;
  /** The DNS record of `name` is a CNAME to the workspace's address. */
  const pointAt = (name: string, w: Workspace): void => {
    dns.mockImplementation((asked: string) => Promise.resolve(asked === name ? [addressOf(w)] : []));
  };
  /** Connect `name`, add its record and let Cloudflare serve it. */
  async function goLive(w: Workspace, name: string): Promise<void> {
    await settings.connectCustomDomain(w.auth, name);
    pointAt(name, w);
    cloudflare.get.mockResolvedValue({ id: 'x', hostname: name, active: true, problem: null });
    expect((await settings.getCustomDomain(w.auth)).domain?.status).toBe('active');
  }

  async function seed(plan: 'free' | 'grassroots' | 'movement' = 'grassroots'): Promise<Workspace> {
    const tenantId = rand();
    const userId = rand();
    const w: Workspace = {
      tenantId,
      customer: `cus_${tenantId}`,
      planSub: `sub_plan_${tenantId}`,
      addonSub: `sub_domain_${tenantId}`,
      auth: { tenant_id: tenantId, user_id: userId, name: 'Olive Owner', session_id: 'domain-spec', role: 'owner' },
    };
    const paid = plan !== 'free';
    if (paid) put(w.planSub, `price_${plan}`);
    await db
      .insertInto('tenants')
      .values({
        id: tenantId,
        name: 'Riverside',
        slug: `riverside-${tenantId}`,
        stripe_customer_id: paid ? w.customer : null,
        stripe_subscription_id: paid ? w.planSub : null,
        subscription_plan: plan,
        subscription_status: 'active',
        subscription_quantity: 1,
      })
      .execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `o-${userId}@example.com`,
        password: 'x',
        first_name: 'Olive',
        last_name: 'Owner',
        role: 'owner',
        verified: true,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await setRow(w, { admin_id: userId });
    tenants.push(tenantId);
    return w;
  }

  /** The workspace as it is after paying for the add-on. */
  async function seedWithAddon(plan: 'grassroots' | 'movement' = 'grassroots'): Promise<Workspace> {
    const w = await seed(plan);
    put(w.addonSub, 'price_domain', { metadata: { kind: 'custom_domain_addon', tenantId: w.tenantId } });
    await notify(w, w.addonSub);
    return w;
  }

  beforeEach(() => {
    subs = new Map();
    renewsAt = nowS() + 20 * DAY_S;
    stripe.retrieve.mockReset().mockImplementation((id: string) => {
      const found = subs.get(id);
      return found
        ? Promise.resolve(structuredClone(found))
        : Promise.reject(Object.assign(new Error('No such subscription'), { code: 'resource_missing' }));
    });
    stripe.list.mockReset().mockImplementation(() => Promise.resolve({ data: [...subs.values()].reverse() }));
    stripe.cancel.mockReset().mockImplementation((id: string) => {
      const found = subs.get(id);
      if (found) found.status = 'canceled';
      return Promise.resolve({});
    });
    stripe.update.mockReset().mockImplementation((id: string, change: any) => {
      const found = subs.get(id);
      if (!found) return Promise.reject(new Error('No such subscription'));
      if (change.cancel_at_period_end !== undefined) found.cancel_at_period_end = change.cancel_at_period_end;
      return Promise.resolve(structuredClone(found));
    });
    stripe.checkout.mockReset().mockResolvedValue({ url: 'https://checkout.test/pay' });
    vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue();

    dns = vi.spyOn(customDomainDns, 'cnameTargets').mockResolvedValue([]);
    cloudflare.configured = true;
    cloudflare.create
      .mockReset()
      .mockImplementation((hostname: string) => Promise.resolve(pending(`ch_${rand()}`, hostname)));
    cloudflare.get.mockReset().mockImplementation((id: string) => Promise.resolve(pending(id, 'unknown')));
    cloudflare.find.mockReset().mockResolvedValue(null);
    cloudflare.remove.mockReset().mockResolvedValue(undefined);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const tenantId of tenants.splice(0)) {
      await db.updateTable('tenants').set({ admin_id: null }).where('id', '=', tenantId).execute();
      for (const table of ['background_jobs', 'notifications', 'settings', 'user_activity', 'authusers']) {
        await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
      }
      await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
    }
  });

  describe('buying it', () => {
    it.each([
      ['month', 'price_domain', '$10 a month'],
      ['year', 'price_domain_annual', '$100 a year'],
    ] as const)('charges by the %s, as the plan is charged', async (interval, price, label) => {
      const w = await seed();
      await setRow(w, { subscription_interval: interval });
      expect((await settings.getCustomDomain(w.auth)).price).toBe(label);

      expect(await billing.startCustomDomainAddon(w.auth)).toEqual({ url: 'https://checkout.test/pay' });
      const session = stripe.checkout.mock.calls[0]?.[0];
      expect(session).toMatchObject({
        customer: w.customer,
        mode: 'subscription',
        line_items: [{ price, quantity: 1 }],
        metadata: { kind: 'custom_domain_addon', tenantId: w.tenantId },
      });
      // Back to the page that sells it, not to the billing page.
      expect(session.success_url).toContain('/workspace/organization?domain_success=true');
      // Nothing is given before Stripe says it is paid.
      expect(await settings.getCustomDomain(w.auth)).toMatchObject({ canBuy: true, addon: null, domain: null });
    });

    it.each(['grassroots', 'movement'] as const)('is sold on %s, and leaves the plan as it was', async (plan) => {
      const w = await seedWithAddon(plan);
      expect(await row(w)).toMatchObject({
        domain_addon_subscription_id: w.addonSub,
        domain_addon_status: 'active',
        subscription_plan: plan,
        stripe_subscription_id: w.planSub,
      });
      expect(stripe.cancel).not.toHaveBeenCalled();
      expect(await settings.getCustomDomain(w.auth)).toMatchObject({
        addon: { cancelled: false, paymentFailed: false },
        domain: null,
      });
    });

    it('is offered only where Cloudflare is set up, so nobody buys a domain that cannot go live', async () => {
      const w = await seed();
      expect((await settings.getCustomDomain(w.auth)).available).toBe(true);
      cloudflare.configured = false;
      expect((await settings.getCustomDomain(w.auth)).available).toBe(false);
    });

    it('is not sold on the Free plan', async () => {
      const w = await seed('free');
      expect(await settings.getCustomDomain(w.auth)).toMatchObject({ canBuy: false, addon: null });
      await expect(billing.startCustomDomainAddon(w.auth)).rejects.toBeInstanceOf(BadRequestError);
      expect(stripe.checkout).not.toHaveBeenCalled();
    });

    it('is not sold twice', async () => {
      const w = await seedWithAddon();
      await expect(billing.startCustomDomainAddon(w.auth)).rejects.toBeInstanceOf(BadRequestError);
    });

    it('is not sold while the plan’s payment is failing', async () => {
      const w = await seed();
      await setRow(w, { subscription_status: 'past_due' });
      await expect(billing.startCustomDomainAddon(w.auth)).rejects.toBeInstanceOf(PreconditionFailedError);
    });

    it('a second subscription for it, bought in another tab, is cancelled', async () => {
      const w = await seedWithAddon();
      const second = `sub_domain_twice_${w.tenantId}`;
      put(second, 'price_domain', { metadata: { kind: 'custom_domain_addon', tenantId: w.tenantId } });
      await notify(w, second);
      expect(subs.get(second)?.status).toBe('canceled');
      expect(await row(w)).toMatchObject({ domain_addon_subscription_id: w.addonSub });
    });

    it('is found by the sync that runs when the customer returns from paying', async () => {
      const w = await seed();
      put(w.addonSub, 'price_domain', { metadata: { kind: 'custom_domain_addon', tenantId: w.tenantId } });
      await billing.syncSubscriptionFromStripe(w.auth);
      expect(await row(w)).toMatchObject({
        domain_addon_status: 'active',
        // The add-on was not taken for the plan.
        subscription_plan: 'grassroots',
        stripe_subscription_id: w.planSub,
      });
    });
  });

  describe('connecting a domain', () => {
    it('needs the add-on', async () => {
      const w = await seed();
      await expect(settings.connectCustomDomain(w.auth, host())).rejects.toBeInstanceOf(PreconditionFailedError);
      expect(cloudflare.create).not.toHaveBeenCalled();
    });

    it('registers the domain and says which DNS record to add: one that names the workspace', async () => {
      const w = await seedWithAddon();
      const detail = await settings.connectCustomDomain(w.auth, 'give.riverside-example.org');
      expect(cloudflare.create).toHaveBeenCalledWith('give.riverside-example.org');
      expect(detail.domain).toMatchObject({
        host: 'give.riverside-example.org',
        status: 'pending',
        record: { type: 'CNAME', name: 'give', target: addressOf(w) },
      });
      expect(detail.domain?.problem).toContain(addressOf(w));
      expect(await row(w)).toMatchObject({
        custom_domain: 'give.riverside-example.org',
        custom_domain_status: 'pending',
      });
    });

    it('is pending until the record names the workspace and Cloudflare serves it, then live, and stops looking', async () => {
      const w = await seedWithAddon();
      const name = host();
      await settings.connectCustomDomain(w.auth, name);

      // No record yet: Cloudflare is not even asked.
      cloudflare.get.mockClear();
      expect((await settings.getCustomDomain(w.auth)).domain).toMatchObject({ status: 'pending' });
      expect(cloudflare.get).not.toHaveBeenCalled();

      // The record is there, the certificate is not.
      pointAt(name, w);
      expect((await settings.getCustomDomain(w.auth)).domain).toMatchObject({
        status: 'pending',
        problem: 'The record is there. The secure certificate is being issued.',
      });
      cloudflare.get.mockResolvedValue({ id: 'x', hostname: name, active: false, problem: 'Certificate timed out.' });
      expect((await settings.getCustomDomain(w.auth)).domain?.problem).toBe('Certificate timed out.');

      cloudflare.get.mockResolvedValue({ id: 'x', hostname: name, active: true, problem: null });
      expect((await settings.getCustomDomain(w.auth)).domain).toMatchObject({ status: 'active', problem: null });

      cloudflare.get.mockClear();
      dns.mockClear();
      expect((await settings.getCustomDomain(w.auth)).domain?.status).toBe('active');
      expect(cloudflare.get).not.toHaveBeenCalled();
      expect(dns).not.toHaveBeenCalled();
    });

    it('does not go live on a record that names another workspace, or another domain', async () => {
      const w = await seedWithAddon();
      const other = await seedWithAddon();
      const name = host();
      await settings.connectCustomDomain(w.auth, name);
      cloudflare.get.mockResolvedValue({ id: 'x', hostname: name, active: true, problem: null });

      pointAt(name, other);
      expect((await settings.getCustomDomain(w.auth)).domain?.status).toBe('pending');
      dns.mockResolvedValue([`riverside-${w.tenantId}.example.com`, `a.riverside-${w.tenantId}.pplforms.test`]);
      expect((await settings.getCustomDomain(w.auth)).domain?.status).toBe('pending');
    });

    it('goes live on a record that names an address the workspace had before', async () => {
      const w = await seedWithAddon();
      const name = host();
      await settings.connectCustomDomain(w.auth, name);
      const old = `old-${w.tenantId}`;
      await setRow(w, { former_slugs: JSON.stringify([{ slug: old, at: new Date().toISOString() }]) });
      dns.mockResolvedValue([`${old}.pplforms.test`]);
      cloudflare.get.mockResolvedValue({ id: 'x', hostname: name, active: true, problem: null });
      expect((await settings.getCustomDomain(w.auth)).domain?.status).toBe('active');
    });

    it('still shows the record when Cloudflare cannot be asked', async () => {
      const w = await seedWithAddon();
      const name = host();
      await settings.connectCustomDomain(w.auth, name);
      pointAt(name, w);
      cloudflare.get.mockRejectedValue(new Error('timeout'));
      expect((await settings.getCustomDomain(w.auth)).domain).toMatchObject({ status: 'pending', problem: null });
    });

    it('leaves the workspace without a domain when Cloudflare refuses it', async () => {
      const w = await seedWithAddon();
      cloudflare.create.mockRejectedValue(new Error('Cloudflare said no'));
      await expect(settings.connectCustomDomain(w.auth, host())).rejects.toThrow();
      expect(await row(w)).toMatchObject({ custom_domain: null, custom_domain_status: null });
    });

    it('reuses a hostname that Cloudflare already has', async () => {
      const w = await seedWithAddon();
      const name = host();
      cloudflare.create.mockRejectedValue(new DuplicateHostnameError('duplicate'));
      cloudflare.find.mockResolvedValue(pending('ch_left_behind', name));
      await settings.connectCustomDomain(w.auth, name);
      expect(await row(w)).toMatchObject({ custom_domain: name, custom_domain_hostname_id: 'ch_left_behind' });
    });

    it('replaces the domain the workspace had, and stops serving the old one', async () => {
      const w = await seedWithAddon();
      await settings.connectCustomDomain(w.auth, host());
      const old = (await row(w)).custom_domain_hostname_id;
      const next = host();
      await settings.connectCustomDomain(w.auth, next);
      expect(cloudflare.remove).toHaveBeenCalledWith(old);
      expect(await row(w)).toMatchObject({ custom_domain: next });
    });

    it('records the domain without Cloudflare where it is not configured, and never calls it live', async () => {
      cloudflare.configured = false;
      const w = await seedWithAddon();
      const name = host();
      expect((await settings.connectCustomDomain(w.auth, name)).domain).toMatchObject({
        host: name,
        status: 'pending',
      });
      pointAt(name, w);
      expect((await settings.getCustomDomain(w.auth)).domain?.status).toBe('pending');
      expect(cloudflare.create).not.toHaveBeenCalled();
    });

    describe('a domain that another workspace has recorded', () => {
      it('is refused when it is live there', async () => {
        const first = await seedWithAddon();
        const second = await seedWithAddon();
        const name = host();
        await goLive(first, name);

        const refusal = settings.connectCustomDomain(second.auth, name);
        await expect(refusal).rejects.toBeInstanceOf(ConflictError);
        await expect(refusal).rejects.toThrow(CUSTOM_DOMAIN_TAKEN_MESSAGE);
        expect(await row(first)).toMatchObject({ custom_domain: name, custom_domain_status: 'active' });
        expect(await row(second)).toMatchObject({ custom_domain: null });
      });

      it('is taken over when it never went live there, so nobody holds a domain they do not control', async () => {
        const squatter = await seedWithAddon();
        const owner = await seedWithAddon();
        const name = host();
        await settings.connectCustomDomain(squatter.auth, name);
        const hostnameId = (await row(squatter)).custom_domain_hostname_id;
        cloudflare.create.mockRejectedValue(new DuplicateHostnameError('duplicate'));
        cloudflare.find.mockResolvedValue(pending(hostnameId, name));

        await settings.connectCustomDomain(owner.auth, name);
        expect(await row(squatter)).toMatchObject({ custom_domain: null, custom_domain_status: null });
        expect(await row(owner)).toMatchObject({ custom_domain: name, custom_domain_hostname_id: hostnameId });
        // The hostname at Cloudflare moved with the domain.
        expect(cloudflare.remove).not.toHaveBeenCalled();
      });

      it('moves when its record now names the workspace that asks: the domain’s owner decided', async () => {
        const before = await seedWithAddon();
        const after = await seedWithAddon();
        const name = host();
        await goLive(before, name);
        cloudflare.create.mockRejectedValue(new DuplicateHostnameError('duplicate'));
        cloudflare.find.mockResolvedValue({ id: 'ch_same', hostname: name, active: true, problem: null });

        pointAt(name, after);
        expect((await settings.connectCustomDomain(after.auth, name)).domain).toMatchObject({ status: 'active' });
        expect(await row(before)).toMatchObject({ custom_domain: null });
        expect(await row(after)).toMatchObject({ custom_domain: name, custom_domain_status: 'active' });
      });

      it('is refused when it has just gone live there', async () => {
        const first = await seedWithAddon();
        const second = await seedWithAddon();
        const name = host();
        await settings.connectCustomDomain(first.auth, name);
        pointAt(name, first);
        cloudflare.get.mockResolvedValue({ id: 'x', hostname: name, active: true, problem: null });
        await expect(settings.connectCustomDomain(second.auth, name)).rejects.toBeInstanceOf(ConflictError);
        expect(await row(first)).toMatchObject({ custom_domain: name, custom_domain_status: 'active' });
      });

      it('is refused when its record names them and Cloudflare cannot say whether it is live', async () => {
        const first = await seedWithAddon();
        const second = await seedWithAddon();
        const name = host();
        await settings.connectCustomDomain(first.auth, name);
        pointAt(name, first);
        cloudflare.get.mockRejectedValue(new Error('timeout'));
        await expect(settings.connectCustomDomain(second.auth, name)).rejects.toBeInstanceOf(ConflictError);
        expect(await row(first)).toMatchObject({ custom_domain: name });
      });
    });

    it('disconnects: the domain is forgotten and no longer served, and the add-on stays', async () => {
      const w = await seedWithAddon();
      await settings.connectCustomDomain(w.auth, host());
      const hostnameId = (await row(w)).custom_domain_hostname_id;
      expect(await settings.disconnectCustomDomain(w.auth)).toMatchObject({
        addon: { cancelled: false },
        domain: null,
      });
      expect(cloudflare.remove).toHaveBeenCalledWith(hostnameId);
      expect(await row(w)).toMatchObject({ custom_domain: null, domain_addon_status: 'active' });
    });
  });

  describe('a visitor on the domain', () => {
    const request = (query: Record<string, string>, hostname = 'api.pplcrm.test') => ({ query, hostname }) as never;

    it('reaches the workspace the domain is live for', async () => {
      const w = await seedWithAddon();
      const name = host();
      await goLive(w, name);
      expect(await resolveTenantFromRequest(request({ h: name }))).toEqual({
        id: w.tenantId,
        slug: `riverside-${w.tenantId}`,
      });
      expect(await resolveTenantFromRequest(request({ h: name.toUpperCase() }))).toMatchObject({ id: w.tenantId });
    });

    it('reaches nothing while the domain is only recorded, so a recorded domain proves nothing', async () => {
      const w = await seedWithAddon();
      const name = host();
      await settings.connectCustomDomain(w.auth, name);
      expect(await resolveTenantFromRequest(request({ h: name }))).toBeNull();
    });

    it('reaches nothing on a domain that no workspace connected, whatever else the address says', async () => {
      const w = await seedWithAddon();
      expect(await resolveTenantFromRequest(request({ h: host() }))).toBeNull();
      expect(await resolveTenantFromRequest(request({ h: host(), t: `riverside-${w.tenantId}` }))).toBeNull();
    });

    it('reaches nothing there once the domain is disconnected', async () => {
      const w = await seedWithAddon();
      const name = host();
      await goLive(w, name);
      await settings.disconnectCustomDomain(w.auth);
      expect(await resolveTenantFromRequest(request({ h: name }))).toBeNull();
    });
  });

  describe('ending it', () => {
    it('runs to the end of the period that is paid for, and can be kept before then', async () => {
      const w = await seedWithAddon();
      const name = host();
      await settings.connectCustomDomain(w.auth, name);

      const { endsAt } = await billing.cancelCustomDomainAddon(w.auth);
      expect(endsAt).toBe(new Date(renewsAt * 1000).toISOString());
      expect(subs.get(w.addonSub)?.cancel_at_period_end).toBe(true);
      expect(await settings.getCustomDomain(w.auth)).toMatchObject({
        addon: { cancelled: true, endsAt },
        domain: { host: name },
      });

      await billing.resumeCustomDomainAddon(w.auth);
      expect(subs.get(w.addonSub)?.cancel_at_period_end).toBe(false);
      expect((await settings.getCustomDomain(w.auth)).addon).toMatchObject({ cancelled: false });
    });

    it('cannot be ended or kept by a workspace that does not have it', async () => {
      const w = await seed();
      await expect(billing.cancelCustomDomainAddon(w.auth)).rejects.toBeInstanceOf(BadRequestError);
      await expect(billing.resumeCustomDomainAddon(w.auth)).rejects.toBeInstanceOf(BadRequestError);
    });

    it('disconnects the domain when the period is over', async () => {
      const w = await seedWithAddon();
      await settings.connectCustomDomain(w.auth, host());
      const hostnameId = (await row(w)).custom_domain_hostname_id;

      const sub = subs.get(w.addonSub);
      if (sub) sub.status = 'canceled';
      await notify(w, w.addonSub, 'customer.subscription.deleted');

      expect(await row(w)).toMatchObject({
        domain_addon_subscription_id: null,
        domain_addon_status: null,
        custom_domain: null,
        custom_domain_status: null,
        // The plan goes on.
        subscription_plan: 'grassroots',
      });
      expect(cloudflare.remove).toHaveBeenCalledWith(hostnameId);
    });

    it('keeps the domain while a payment for it is being retried', async () => {
      const w = await seedWithAddon();
      const name = host();
      await settings.connectCustomDomain(w.auth, name);
      const sub = subs.get(w.addonSub);
      if (sub) sub.status = 'past_due';
      await notify(w, w.addonSub);
      expect(await settings.getCustomDomain(w.auth)).toMatchObject({
        addon: { paymentFailed: true },
        domain: { host: name },
      });
    });

    it('ends with the plan: a workspace that moves to Free loses the add-on and the domain', async () => {
      const w = await seedWithAddon();
      await settings.connectCustomDomain(w.auth, host());
      const plan = subs.get(w.planSub);
      if (plan) plan.status = 'canceled';
      await notify(w, w.planSub, 'customer.subscription.deleted');

      expect(await row(w)).toMatchObject({
        subscription_plan: 'free',
        domain_addon_subscription_id: null,
        custom_domain: null,
      });
      expect(subs.get(w.addonSub)?.status).toBe('canceled');
    });
  });
});
