import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Mock mode unless a test turns it off; the fake client answers the calls a live pledge makes. */
const platform = vi.hoisted(() => ({
  isMockMode: true,
  sessionCreate: vi.fn(),
  sessionRetrieve: vi.fn(),
  setupIntentRetrieve: vi.fn(),
  subscriptionRetrieve: vi.fn(),
  subscriptionUpdate: vi.fn(),
  subscriptionCancel: vi.fn(),
  customerUpdate: vi.fn(),
}));
vi.mock('../../lib/stripe-platform-client', () => ({
  get isMockMode() {
    return platform.isMockMode;
  },
  getStripe: () => ({
    checkout: { sessions: { create: platform.sessionCreate, retrieve: platform.sessionRetrieve } },
    setupIntents: { retrieve: platform.setupIntentRetrieve },
    subscriptions: {
      retrieve: platform.subscriptionRetrieve,
      update: platform.subscriptionUpdate,
      cancel: platform.subscriptionCancel,
    },
    customers: { update: platform.customerUpdate },
  }),
}));

import { sql } from 'kysely';

import { env } from '../../../env';
import { BadRequestError, PreconditionFailedError } from '../../errors/app-errors';
import { EmailOptOutsRepo } from '../../lib/email-opt-outs.repo';
import { BaseRepository } from '../../lib/base.repo';
import { STRIPE_ACCOUNT_ID_KEY } from '../donations/stripe-connect';
import { HouseholdsService } from '../households/services/households.service';
import { WorkflowsController } from '../workflows/controller';
import { DonorPortalController } from './controller';
import type { ResolvedPortalLink } from './repositories/portal-links.repo';

/**
 * Integration spec for the donor portal controller against real Postgres. Every method takes a
 * ResolvedPortalLink ({id, tenant_id, person_id}) — the route resolves the bearer token before
 * calling in, so these tests hand the controller an already-resolved link and assert what it
 * reads and writes. Seeds are the full FK chain (tenant → admin → campaign → households →
 * person) with tenants.admin_id set, because donor-initiated writes are attributed to the
 * workspace admin.
 *
 * Stripe: the client is replaced, and is in mock mode unless a test turns that off, so no Stripe
 * call can happen on any path.
 */

/**
 * An id for a seeded row. All backend specs insert into one database, so the range is as wide as a
 * safe integer allows: out of 100 million, an id was now and then already taken.
 */
const rand = (): string => String(Math.floor(Math.random() * Number.MAX_SAFE_INTEGER) + 1);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = (BaseRepository as any)._db;

interface Seed {
  tenantId: string;
  userId: string;
  campaignId: string;
  placeholderHouseholdId: string;
  householdId: string;
  personId: string;
  personEmail: string;
}

async function createSeed(): Promise<Seed> {
  const tenantId = rand();
  const userId = rand();
  const campaignId = rand();
  const placeholderHouseholdId = rand();
  const householdId = rand();
  const personEmail = `donor-${tenantId}@example.com`;

  await db
    .insertInto('tenants')
    .values({
      id: tenantId,
      name: 'Donor Portal Tenant',
      slug: `test-${tenantId}`,
      // Movement so the yard-sign path is open by default; the plan-skip test downgrades.
      subscription_plan: 'movement',
      campaign_addon_status: 'active',
    })
    .execute();
  await db
    .insertInto('authusers')
    .values({
      id: userId,
      tenant_id: tenantId,
      email: `admin-${userId}@example.com`,
      password: 'password',
      first_name: 'Avery',
      last_name: 'Admin',
      role: 'admin',
      verified: true,
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();
  await db
    .insertInto('campaigns')
    .values({
      id: campaignId,
      tenant_id: tenantId,
      admin_id: userId,
      name: 'Portal Campaign',
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();
  await db
    .insertInto('households')
    .values({
      id: placeholderHouseholdId,
      tenant_id: tenantId,
      campaign_id: campaignId,
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();
  await db
    .insertInto('households')
    .values({
      id: householdId,
      tenant_id: tenantId,
      campaign_id: campaignId,
      street1: '12 Maple St',
      city: 'Testville',
      state: 'ON',
      zip: 'K1A 0A1',
      country: 'Canada',
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();
  await db
    .updateTable('tenants')
    .set({ admin_id: userId, createdby_id: userId, placeholder_household_id: placeholderHouseholdId })
    .where('id', '=', tenantId)
    .execute();
  await db
    .insertInto('settings')
    .values({
      tenant_id: tenantId,
      key: 'current_campaign',
      value: JSON.stringify({ id: Number(campaignId) }),
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();
  const person = await db
    .insertInto('persons')
    .values({
      tenant_id: tenantId,
      campaign_id: campaignId,
      household_id: householdId,
      first_name: 'Dana',
      last_name: 'Donor',
      email: personEmail,
      createdby_id: userId,
      updatedby_id: userId,
    })
    .returning('id')
    .executeTakeFirstOrThrow();

  return {
    tenantId,
    userId,
    campaignId,
    placeholderHouseholdId,
    householdId,
    personId: String(person.id),
    personEmail,
  };
}

async function cleanTenant(tenantId: string): Promise<void> {
  await db
    .updateTable('tenants')
    .set({ admin_id: null, createdby_id: null, placeholder_household_id: null })
    .where('id', '=', tenantId)
    .execute();
  for (const table of [
    'background_jobs',
    'workflow_enrollments',
    'workflow_steps',
    'workflows',
    'user_activity',
    'delivery_requests',
    'campaign_subscriptions',
    'email_suppressions',
    'donation_receipt_items',
    'donation_receipts',
    'donations',
    'donation_pledges',
    'donor_portal_links',
    'persons',
    'households',
    'settings',
    'campaigns',
    'authusers',
  ]) {
    await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
  }
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function parsePayload(payload: unknown): Record<string, any> {
  return typeof payload === 'string' ? JSON.parse(payload) : ((payload ?? {}) as Record<string, unknown>);
}

async function notifyJobsFor(tenantId: string): Promise<Array<Record<string, unknown>>> {
  const rows = await db.selectFrom('background_jobs').selectAll().where('tenant_id', '=', tenantId).execute();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return rows.map((r: any) => parsePayload(r.payload)).filter((p: any) => p.type === 'notify-donor-pledge-cancelled');
}

describe('DonorPortalController (integration)', () => {
  const controller = new DonorPortalController();
  let seed: Seed;
  let link: ResolvedPortalLink;

  const addPledge = async (
    overrides: Record<string, unknown> = {},
  ): Promise<{ id: string; subscriptionId: string }> => {
    const subscriptionId = `sub_mock_${rand()}`;
    const row = await db
      .insertInto('donation_pledges')
      .values({
        tenant_id: seed.tenantId,
        campaign_id: seed.campaignId,
        person_id: seed.personId,
        stripe_subscription_id: subscriptionId,
        stripe_customer_id: `cus_${rand()}`,
        monthly_amount: 2500,
        status: 'active',
        createdby_id: seed.userId,
        updatedby_id: seed.userId,
        ...overrides,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return { id: String(row.id), subscriptionId: String(row.stripe_subscription_id ?? subscriptionId) };
  };

  beforeEach(async () => {
    platform.isMockMode = true;
    seed = await createSeed();
    // The controller only reads tenant_id/person_id off the link (id is telemetry-only),
    // so a fabricated link row id is fine here — the route spec covers token resolution.
    link = { id: '0', tenant_id: seed.tenantId, person_id: seed.personId };
  });

  afterEach(async () => {
    await cleanTenant(seed.tenantId);
  });

  // ── getSummary ──────────────────────────────────────────────────────────────

  it('getSummary shows refunded gifts with their refunded_at and intact ones without', async () => {
    await db
      .insertInto('donations')
      .values({
        tenant_id: seed.tenantId,
        campaign_id: seed.campaignId,
        person_id: seed.personId,
        amount: 5000,
        status: 'succeeded',
      })
      .execute();
    const refundedAt = new Date('2026-03-01T12:00:00Z');
    await db
      .insertInto('donations')
      .values({
        tenant_id: seed.tenantId,
        campaign_id: seed.campaignId,
        person_id: seed.personId,
        amount: 2000,
        currency: 'GBP',
        status: 'refunded',
        refunded_at: refundedAt,
      })
      .execute();

    const summary = await controller.getSummary(link);

    expect(summary.org_name).toBe('Donor Portal Tenant');
    expect(summary.first_name).toBe('Dana');
    expect(summary.donations).toHaveLength(2);
    const refunded = summary.donations.find((d) => d.status === 'refunded');
    const intact = summary.donations.find((d) => d.status === 'succeeded');
    expect(refunded?.refunded_at).toBe(refundedAt.toISOString());
    expect(refunded?.amount_cents).toBe(2000);
    // money2-6: the page formats each gift in the currency it was charged in.
    expect([refunded?.currency, intact?.currency]).toEqual(['GBP', 'CAD']);
    expect(intact?.refunded_at).toBeNull();
    expect(summary.address).toEqual({
      street: '12 Maple St',
      apt: '',
      city: 'Testville',
      state: 'ON',
      zip: 'K1A 0A1',
      country: 'Canada',
    });
    expect(summary.address_shared).toBe(false);
  });

  it('getSummary lists only issued receipts — a cancelled receipt is a staff-ledger fact', async () => {
    const year = new Date().getFullYear();
    const addReceipt = async (serial: number, overrides: Record<string, unknown> = {}): Promise<string> => {
      const row = await db
        .insertInto('donation_receipts')
        .values({
          tenant_id: seed.tenantId,
          kind: 'per_gift',
          regime: 'cra_charity',
          year,
          serial,
          receipt_number: `T-${year}-${String(serial).padStart(5, '0')}`,
          status: 'issued',
          person_id: seed.personId,
          donor_name: 'Dana Donor',
          amount_cents: 5000,
          advantage_cents: 0,
          eligible_cents: 5000,
          issuer_snapshot: JSON.stringify({}),
          createdby_id: seed.userId,
          updatedby_id: seed.userId,
          ...overrides,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      return String(row.id);
    };
    const issuedId = await addReceipt(1);
    await addReceipt(2, { status: 'cancelled', cancelled_reason: 'test cancel', cancelled_at: new Date() });

    const summary = await controller.getSummary(link);

    expect(summary.receipts).toHaveLength(1);
    expect(summary.receipts[0].id).toBe(issuedId);
    expect(summary.receipts[0].pdf_ready).toBe(false); // file_id is null — PDF not rendered yet
  });

  it('getSummary returns the next payment as a plain calendar day', async () => {
    await addPledge({ next_billing_date: '2027-01-15' });
    const summary = await controller.getSummary(link);
    expect(summary.pledges.map((p) => p.next_billing_date)).toEqual(['2027-01-15']);
  });

  it('getSummary computes can_manage_card: true only with a customer id and a real (non-mock) subscription', async () => {
    const manageable = await addPledge({ stripe_subscription_id: `sub_live_${rand()}` });
    const mock = await addPledge(); // sub_mock_ prefix
    const noCustomer = await addPledge({ stripe_subscription_id: `sub_live_${rand()}`, stripe_customer_id: null });

    const summary = await controller.getSummary(link);

    const byId = new Map(summary.pledges.map((p) => [p.id, p]));
    expect(byId.get(manageable.id)?.can_manage_card).toBe(true);
    expect(byId.get(mock.id)?.can_manage_card).toBe(false);
    expect(byId.get(noCustomer.id)?.can_manage_card).toBe(false);
  });

  // ── receiptDownload ─────────────────────────────────────────────────────────

  it("receiptDownload refuses another person's receipt with the uniform null", async () => {
    const other = await db
      .insertInto('persons')
      .values({
        tenant_id: seed.tenantId,
        campaign_id: seed.campaignId,
        household_id: seed.householdId,
        first_name: 'Other',
        createdby_id: seed.userId,
        updatedby_id: seed.userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const receipt = await db
      .insertInto('donation_receipts')
      .values({
        tenant_id: seed.tenantId,
        kind: 'per_gift',
        regime: 'cra_charity',
        year: new Date().getFullYear(),
        serial: 7,
        receipt_number: `O-${rand()}`,
        status: 'issued',
        person_id: String(other.id),
        donor_name: 'Other Donor',
        amount_cents: 1000,
        advantage_cents: 0,
        eligible_cents: 1000,
        issuer_snapshot: JSON.stringify({}),
        createdby_id: seed.userId,
        updatedby_id: seed.userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();

    expect(await controller.receiptDownload(link, String(receipt.id))).toBeNull();
  });

  it('receiptDownload answers not_ready for an own issued receipt whose PDF has not rendered', async () => {
    const receipt = await db
      .insertInto('donation_receipts')
      .values({
        tenant_id: seed.tenantId,
        kind: 'per_gift',
        regime: 'cra_charity',
        year: new Date().getFullYear(),
        serial: 8,
        receipt_number: `R-${rand()}`,
        status: 'issued',
        person_id: seed.personId,
        donor_name: 'Dana Donor',
        amount_cents: 1000,
        advantage_cents: 0,
        eligible_cents: 1000,
        issuer_snapshot: JSON.stringify({}),
        createdby_id: seed.userId,
        updatedby_id: seed.userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();

    expect(await controller.receiptDownload(link, String(receipt.id))).toEqual({ status: 'not_ready' });
  });

  // ── cancelPledge ────────────────────────────────────────────────────────────

  it('cancelPledge cancels a mock-mode pledge, stamps cancelled_at, and enqueues exactly one notify job', async () => {
    const pledge = await addPledge();

    const result = await controller.cancelPledge(link, pledge.id);

    expect(result).toEqual({ status: 'cancelled' });
    const row = await db
      .selectFrom('donation_pledges')
      .select(['status', 'cancelled_at'])
      .where('tenant_id', '=', seed.tenantId)
      .where('id', '=', pledge.id)
      .executeTakeFirstOrThrow();
    expect(row.status).toBe('cancelled');
    expect(row.cancelled_at).not.toBeNull();

    const jobs = await notifyJobsFor(seed.tenantId);
    expect(jobs).toHaveLength(1);
    expect(String(jobs[0]['pledge_id'])).toBe(pledge.id);
    expect(jobs[0]['source']).toBe('portal');
  });

  it('cancelPledge is idempotent — a second cancel answers cancelled without a second notify job', async () => {
    const pledge = await addPledge();
    await controller.cancelPledge(link, pledge.id);

    const again = await controller.cancelPledge(link, pledge.id);

    expect(again).toEqual({ status: 'cancelled' });
    expect(await notifyJobsFor(seed.tenantId)).toHaveLength(1);
  });

  it("cancelPledge refuses another person's pledge with the uniform null", async () => {
    const other = await db
      .insertInto('persons')
      .values({
        tenant_id: seed.tenantId,
        campaign_id: seed.campaignId,
        household_id: seed.householdId,
        first_name: 'Other',
        createdby_id: seed.userId,
        updatedby_id: seed.userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const pledge = await addPledge({ person_id: String(other.id) });

    expect(await controller.cancelPledge(link, pledge.id)).toBeNull();
    expect(await notifyJobsFor(seed.tenantId)).toHaveLength(0);
  });

  it('cancelPledge is deliberately ungated by plan — it works on a free-plan workspace', async () => {
    await db.updateTable('tenants').set({ subscription_plan: 'free' }).where('id', '=', seed.tenantId).execute();
    const pledge = await addPledge({ stripe_subscription_id: null, stripe_customer_id: null });

    const result = await controller.cancelPledge(link, pledge.id);

    expect(result).toEqual({ status: 'cancelled' });
    const row = await db
      .selectFrom('donation_pledges')
      .select('status')
      .where('tenant_id', '=', seed.tenantId)
      .where('id', '=', pledge.id)
      .executeTakeFirstOrThrow();
    expect(row.status).toBe('cancelled');
  });

  // ── changePledgeAmount ──────────────────────────────────────────────────────

  it('changePledgeAmount refuses a pledge that is no longer active', async () => {
    const pledge = await addPledge({ status: 'cancelled' });

    await expect(controller.changePledgeAmount(link, pledge.id, 3000)).rejects.toBeInstanceOf(PreconditionFailedError);
  });

  it('changePledgeAmount refuses out-of-bounds amounts before touching anything', async () => {
    const pledge = await addPledge();

    await expect(controller.changePledgeAmount(link, pledge.id, 499)).rejects.toBeInstanceOf(BadRequestError);
    await expect(controller.changePledgeAmount(link, pledge.id, 1_000_001)).rejects.toThrow(
      'Enter an amount between $5.00 and $10,000.00 CAD, such as 50 or 50.00.',
    );
    await expect(controller.changePledgeAmount(link, pledge.id, 2500.5)).rejects.toBeInstanceOf(BadRequestError);

    const row = await db
      .selectFrom('donation_pledges')
      .select('monthly_amount')
      .where('tenant_id', '=', seed.tenantId)
      .where('id', '=', pledge.id)
      .executeTakeFirstOrThrow();
    expect(Number(row.monthly_amount)).toBe(2500);
  });

  it('changePledgeAmount updates monthly_amount on a mock pledge', async () => {
    const pledge = await addPledge();

    const result = await controller.changePledgeAmount(link, pledge.id, 2000);

    expect(result).toEqual({ status: 'ok', monthly_amount_cents: 2000 });
    const row = await db
      .selectFrom('donation_pledges')
      .select('monthly_amount')
      .where('tenant_id', '=', seed.tenantId)
      .where('id', '=', pledge.id)
      .executeTakeFirstOrThrow();
    expect(Number(row.monthly_amount)).toBe(2000);
  });

  it.each([500, 1_000_000])('changePledgeAmount accepts the limit itself: %d cents', async (cents) => {
    await db
      .insertInto('settings')
      .values({ tenant_id: seed.tenantId, key: 'donations.limit', value: JSON.stringify(200_000) })
      .execute();
    const pledge = await addPledge();
    await expect(controller.changePledgeAmount(link, pledge.id, cents)).resolves.toEqual({
      status: 'ok',
      monthly_amount_cents: cents,
    });
  });

  describe('a raised monthly amount and the yearly limit of $1,200', () => {
    beforeEach(async () => {
      await db
        .insertInto('settings')
        .values({ tenant_id: seed.tenantId, key: 'donations.limit', value: JSON.stringify(1200) })
        .execute();
      vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-22T16:00:00Z') });
    });
    afterEach(() => {
      vi.useRealTimers();
    });
    const giveThisYear = (amount: number, campaignId = seed.campaignId) =>
      db
        .insertInto('donations')
        .values({
          tenant_id: seed.tenantId,
          campaign_id: campaignId,
          person_id: seed.personId,
          amount,
          status: 'succeeded',
          created_at: new Date('2026-03-01T16:00:00Z'),
        })
        .execute();

    it('counts the new amount for the payments left this calendar year', async () => {
      await giveThisYear(100_000);
      // The October payment is taken; November and December are left: $1,000 + 2 × $100 = $1,200.
      const pledge = await addPledge({ next_billing_date: new Date('2026-11-05T16:00:00Z') });
      await expect(controller.changePledgeAmount(link, pledge.id, 10_000)).resolves.toMatchObject({ status: 'ok' });
    });

    it('refuses when those payments pass the limit', async () => {
      await giveThisYear(100_001);
      const pledge = await addPledge({ next_billing_date: new Date('2026-11-05T16:00:00Z') });
      await expect(controller.changePledgeAmount(link, pledge.id, 10_000)).rejects.toThrow('contribution limit');
    });

    it('does not count a payment due on 1 January toward this year', async () => {
      await giveThisYear(120_000);
      const pledge = await addPledge({ next_billing_date: '2027-01-01' });
      await expect(controller.changePledgeAmount(link, pledge.id, 10_000)).resolves.toMatchObject({ status: 'ok' });
    });

    it('refuses an amount that passes the limit over the next full year', async () => {
      const pledge = await addPledge({ next_billing_date: new Date('2027-01-05T16:00:00Z') });
      await expect(controller.changePledgeAmount(link, pledge.id, 10_001)).rejects.toThrow('over a full year');
    });

    // S2:MONEY-5. The old payments of the gift being changed are replaced, not added to the new ones.
    it('leaves the payments of the gift being changed out, and counts those of the other monthly gifts', async () => {
      await giveThisYear(100_000);
      const next = { next_billing_date: '2026-11-05' };
      const pledge = await addPledge({ ...next, monthly_amount: 5_000 });
      await addPledge({ ...next, monthly_amount: 3_000 });
      // $1,000 given and 2 × $30 of the other gift leave $140 for November and December.
      await expect(controller.changePledgeAmount(link, pledge.id, 7_001)).rejects.toThrow('contribution limit');
      await expect(controller.changePledgeAmount(link, pledge.id, 7_000)).resolves.toMatchObject({ status: 'ok' });
    });

    // Stripe takes the payment that failed at the old amount, whatever the new amount is.
    it('counts a failed payment of the changed gift that is being tried again, at the old amount', async () => {
      await giveThisYear(100_000);
      const pledge = await addPledge({
        next_billing_date: '2026-11-05',
        monthly_amount: 5_000,
        status: 'past_due',
      });
      // $1,000 given and the failed $50 leave $150 for November and December.
      await expect(controller.changePledgeAmount(link, pledge.id, 7_501)).rejects.toThrow('contribution limit');
      await expect(controller.changePledgeAmount(link, pledge.id, 7_500)).resolves.toMatchObject({ status: 'ok' });
    });

    it('does not count the last payment of the changed gift again before the next day is stored', async () => {
      await giveThisYear(90_000);
      const pledge = await addPledge({ next_billing_date: '2026-10-05' });
      await db
        .insertInto('donations')
        .values({
          tenant_id: seed.tenantId,
          campaign_id: seed.campaignId,
          person_id: seed.personId,
          pledge_id: pledge.id,
          amount: 10_000,
          status: 'succeeded',
          created_at: new Date('2026-10-05T16:00:00Z'),
        })
        .execute();
      // $1,000 given; November and December are left for $100 each.
      await expect(controller.changePledgeAmount(link, pledge.id, 10_000)).resolves.toMatchObject({ status: 'ok' });
    });

    // M1:FIN-05: a workspace accepts gifts in one currency.
    it('refuses a raise of a monthly gift in another currency, and still allows a smaller amount', async () => {
      const pledge = await addPledge({ currency: 'EUR' });
      await expect(controller.changePledgeAmount(link, pledge.id, 3_000)).rejects.toThrow('gifts in CAD');
      await expect(controller.changePledgeAmount(link, pledge.id, 2_000)).resolves.toMatchObject({ status: 'ok' });
    });
  });

  // D3:money-5
  describe('changePledgeAmount while another change of the same gift is on its way to Stripe', () => {
    /** Long enough for a request that does not wait for the other one to finish. */
    const NOT_WAITING_MS = 400;
    let subscriptionId: string;
    let stripeAmount: number;
    let releaseFirst: () => void;
    let firstReachedStripe: Promise<void>;

    /** The first call to Stripe takes effect there at once, and its answer waits for `releaseFirst`. */
    const holdFirstAnswer = (call: typeof platform.subscriptionUpdate, effect: (amount: number) => void): void => {
      let reached = (): void => undefined;
      firstReachedStripe = new Promise((resolve) => (reached = resolve));
      const released = new Promise<void>((resolve) => (releaseFirst = resolve));
      let isFirst = true;
      call.mockReset().mockImplementation(async (_id: string, body: Record<string, unknown>) => {
        const items = body['items'] as Array<{ price_data: { unit_amount: number } }> | undefined;
        effect(items?.[0]?.price_data.unit_amount ?? 0);
        if (isFirst) {
          isFirst = false;
          reached();
          await released;
        }
        return {};
      });
    };
    const livePledge = async (monthly_amount: number): Promise<string> => {
      stripeAmount = monthly_amount;
      return (await addPledge({ stripe_subscription_id: subscriptionId, monthly_amount })).id;
    };
    const stored = (pledgeId: string) =>
      db
        .selectFrom('donation_pledges')
        .select(['monthly_amount', 'status'])
        .where('tenant_id', '=', seed.tenantId)
        .where('id', '=', pledgeId)
        .executeTakeFirstOrThrow();
    /** Starts `second` while `first` waits for Stripe, lets the first finish, and returns the second's result. */
    const overlap = async (first: Promise<unknown>, second: () => Promise<unknown>): Promise<unknown> => {
      await firstReachedStripe;
      const late = second().catch((err: unknown) => err);
      await Promise.race([late, new Promise((resolve) => setTimeout(resolve, NOT_WAITING_MS))]);
      releaseFirst();
      await first;
      return late;
    };

    beforeEach(async () => {
      platform.isMockMode = false;
      subscriptionId = `sub_live_${rand()}`;
      await db
        .insertInto('settings')
        .values({ tenant_id: seed.tenantId, key: STRIPE_ACCOUNT_ID_KEY, value: JSON.stringify('acct_portal_1') })
        .execute();
      platform.subscriptionRetrieve
        .mockReset()
        .mockResolvedValue({ items: { data: [{ id: 'si_1', price: { currency: 'cad', product: 'prod_1' } }] } });
      platform.subscriptionCancel.mockReset().mockResolvedValue({});
      holdFirstAnswer(platform.subscriptionUpdate, (amount) => (stripeAmount = amount));
    });

    it('stores the amount that Stripe charges', async () => {
      const pledgeId = await livePledge(2500);
      const second = await overlap(controller.changePledgeAmount(link, pledgeId, 4000), () =>
        controller.changePledgeAmount(link, pledgeId, 6000),
      );
      expect(second).toEqual({ status: 'ok', monthly_amount_cents: 6000 });
      expect(stripeAmount).toBe(6000);
      expect(await stored(pledgeId)).toEqual({ monthly_amount: 6000, status: 'active' });
    });

    it('does not raise an amount that was lowered in the meantime without checking the limit', async () => {
      const pledgeId = await livePledge(6000);
      const second = await overlap(controller.changePledgeAmount(link, pledgeId, 4000), () =>
        controller.changePledgeAmount(link, pledgeId, 5000),
      );
      expect(second).toBeInstanceOf(PreconditionFailedError);
      expect(stripeAmount).toBe(4000);
      expect(await stored(pledgeId)).toEqual({ monthly_amount: 4000, status: 'active' });
    });

    it('is refused when the gift is cancelled first', async () => {
      holdFirstAnswer(platform.subscriptionCancel, () => undefined);
      platform.subscriptionUpdate.mockReset().mockResolvedValue({});
      const pledgeId = await livePledge(2500);
      const second = await overlap(controller.cancelPledge(link, pledgeId), () =>
        controller.changePledgeAmount(link, pledgeId, 2000),
      );
      expect(second).toBeInstanceOf(PreconditionFailedError);
      expect(platform.subscriptionUpdate).not.toHaveBeenCalled();
      expect(await stored(pledgeId)).toEqual({ monthly_amount: 2500, status: 'cancelled' });
    });

    it('stores nothing when Stripe refuses the change', async () => {
      platform.subscriptionUpdate.mockReset().mockRejectedValue(new Error('stripe down'));
      const pledgeId = await livePledge(2500);
      await expect(controller.changePledgeAmount(link, pledgeId, 2000)).rejects.toThrow('stripe down');
      expect(await stored(pledgeId)).toEqual({ monthly_amount: 2500, status: 'active' });
    });
  });

  it('changePledgeAmount raises a gift only for a donor who lives where the organization accepts gifts', async () => {
    await db
      .insertInto('settings')
      .values(
        [
          ['donations.restrict_residency', true],
          ['donations.allowed_countries', 'CA'],
          ['donations.allowed_regions', 'ON'],
        ].map(([key, value]) => ({ tenant_id: seed.tenantId, key: String(key), value: JSON.stringify(value) })),
      )
      .execute();
    const inOntario = await addPledge({ country: 'CA', state: 'ON' });
    const inQuebec = await addPledge({ country: 'CA', state: 'QC' });

    await expect(controller.changePledgeAmount(link, inOntario.id, 2600)).resolves.toMatchObject({ status: 'ok' });
    await expect(controller.changePledgeAmount(link, inQuebec.id, 2600)).rejects.toThrow(/reside/);
    // A smaller gift needs no new check.
    await expect(controller.changePledgeAmount(link, inQuebec.id, 2400)).resolves.toMatchObject({ status: 'ok' });
  });

  // ── Emails to the donor about a changed monthly gift ────────────────────────

  describe('emails the donor', () => {
    const donorMails = async () => {
      const rows = await db
        .selectFrom('background_jobs')
        .select('payload')
        .where('tenant_id', '=', seed.tenantId)
        .execute();
      return rows
        .map((row: { payload: unknown }) => parsePayload(row.payload))
        .filter((payload: Record<string, unknown>) => payload['type'] === 'send-transactional-email');
    };

    const addSetting = async (key: string, value: string): Promise<void> => {
      await db
        .insertInto('settings')
        .values({ tenant_id: seed.tenantId, key, value: JSON.stringify(value) })
        .execute();
    };

    it('the old and new amount, and who to contact', async () => {
      await addSetting('organization.contact_email', 'office@example.com');
      await addSetting('organization.phone', '555-0100');
      const pledge = await addPledge({ currency: 'CAD' });

      await controller.changePledgeAmount(link, pledge.id, 4000);

      const mails = await donorMails();
      expect(mails).toHaveLength(1);
      expect(mails[0]).toMatchObject({
        to: seed.personEmail,
        audience: 'contact',
        subject: 'Your monthly gift to Donor Portal Tenant was changed',
      });
      expect(mails[0].text).toContain('was changed from CA$25.00 to CA$40.00.');
      expect(mails[0].text).toContain('contact Donor Portal Tenant at office@example.com or 555-0100.');
      // It waits out a sending pause or the hourly cap instead of being dropped.
      expect(new Date(mails[0].retry_blocked_until).getTime()).toBeGreaterThan(Date.now());
    });

    it('nothing when the amount is the same', async () => {
      const pledge = await addPledge();
      await controller.changePledgeAmount(link, pledge.id, 2500);
      expect(await donorMails()).toHaveLength(0);
    });

    it('once when the gift is cancelled, also when two requests arrive together', async () => {
      const pledge = await addPledge();
      await Promise.all([controller.cancelPledge(link, pledge.id), controller.cancelPledge(link, pledge.id)]);

      const mails = await donorMails();
      expect(mails).toHaveLength(1);
      expect(mails[0].subject).toBe('Your monthly gift to Donor Portal Tenant was cancelled');
      expect(mails[0].text).toContain("You won't be charged again.");
      expect(await notifyJobsFor(seed.tenantId)).toHaveLength(1);
    });

    it('with every name escaped', async () => {
      await db.updateTable('tenants').set({ name: '<b>Org</b>' }).where('id', '=', seed.tenantId).execute();
      await db
        .updateTable('persons')
        .set({ first_name: '<img src=x>' })
        .where('tenant_id', '=', seed.tenantId)
        .where('id', '=', seed.personId)
        .execute();
      const pledge = await addPledge();

      await controller.cancelPledge(link, pledge.id);

      const [mail] = await donorMails();
      expect(mail.html).toContain('&lt;b&gt;Org&lt;/b&gt;');
      expect(mail.html).toContain('&lt;img src=x&gt;');
      expect(mail.html).not.toMatch(/<b>|<img/);
    });

    describe('with a live Stripe subscription', () => {
      let pledgeId: string;

      beforeEach(async () => {
        platform.isMockMode = false;
        await addSetting(STRIPE_ACCOUNT_ID_KEY, 'acct_portal_1');
        pledgeId = (await addPledge({ stripe_subscription_id: `sub_live_${rand()}` })).id;
        platform.subscriptionUpdate.mockReset().mockResolvedValue({});
        platform.subscriptionCancel.mockReset().mockResolvedValue({});
        platform.customerUpdate.mockReset().mockResolvedValue({});
        platform.setupIntentRetrieve.mockReset().mockResolvedValue({ payment_method: 'pm_new' });
        platform.sessionRetrieve.mockReset().mockImplementation(() =>
          Promise.resolve({
            mode: 'setup',
            status: 'complete',
            metadata: { tenantId: seed.tenantId, pledgeId },
            setup_intent: 'seti_1',
          }),
        );
      });

      it('once per card change, however often the page is reloaded', async () => {
        await controller.confirmCardUpdate(link, 'cs_card_1');
        await controller.confirmCardUpdate(link, 'cs_card_1');
        const mails = await donorMails();
        expect(mails.map((mail: Record<string, unknown>) => mail['subject'])).toEqual([
          'The card for your monthly gift to Donor Portal Tenant was changed',
        ]);

        await controller.confirmCardUpdate(link, 'cs_card_2');
        expect(await donorMails()).toHaveLength(2);
      });

      it('that a new card does not start the payments of a stopped gift again', async () => {
        await db
          .updateTable('donation_pledges')
          .set({ status: 'unpaid' })
          .where('tenant_id', '=', seed.tenantId)
          .where('id', '=', pledgeId)
          .execute();
        await controller.confirmCardUpdate(link, 'cs_card_1');
        const [mail] = await donorMails();
        const text = String(mail['text']);
        expect(text).not.toMatch(/next payment/i);
        expect(text).toContain("Payments for this gift have stopped, and this change doesn't start them again.");
        expect(text).toContain('cancel this monthly gift');
      });

      it('nothing when Stripe refuses the change', async () => {
        platform.subscriptionUpdate.mockRejectedValue(new Error('card declined'));
        await expect(controller.confirmCardUpdate(link, 'cs_card_1')).rejects.toThrow();

        platform.subscriptionCancel.mockRejectedValue(new Error('stripe down'));
        await expect(controller.cancelPledge(link, pledgeId)).rejects.toThrow(/did not confirm the cancellation/);

        expect(await donorMails()).toHaveLength(0);
        expect(await notifyJobsFor(seed.tenantId)).toHaveLength(0);
        const row = await db
          .selectFrom('donation_pledges')
          .select('status')
          .where('tenant_id', '=', seed.tenantId)
          .where('id', '=', pledgeId)
          .executeTakeFirstOrThrow();
        expect(row.status).toBe('active');
      });
    });
  });

  /** The gift is charged on the organization's own Stripe account, so every request must name it. */
  describe('what a change of a live monthly gift asks of Stripe', () => {
    const onAccount = { stripeAccount: 'acct_portal_1' };
    const feeBefore = env.donationsPlatformFeePercent;
    const setFee = (percent: number): void => {
      (env as { donationsPlatformFeePercent: number }).donationsPlatformFeePercent = percent;
    };
    let pledgeId: string;
    let subscriptionId: string;
    const customerId = 'cus_portal_1';
    const cardPage = (overrides: Record<string, unknown> = {}) => ({
      mode: 'setup',
      status: 'complete',
      metadata: { tenantId: seed.tenantId, pledgeId },
      setup_intent: 'seti_1',
      ...overrides,
    });

    beforeEach(async () => {
      platform.isMockMode = false;
      setFee(1);
      await db
        .insertInto('settings')
        .values({ tenant_id: seed.tenantId, key: STRIPE_ACCOUNT_ID_KEY, value: JSON.stringify('acct_portal_1') })
        .execute();
      subscriptionId = `sub_live_${rand()}`;
      pledgeId = (await addPledge({ stripe_subscription_id: subscriptionId, stripe_customer_id: customerId })).id;
      platform.subscriptionRetrieve
        .mockReset()
        .mockResolvedValue({ items: { data: [{ id: 'si_1', price: { currency: 'gbp', product: 'prod_1' } }] } });
      platform.subscriptionUpdate.mockReset().mockResolvedValue({});
      platform.subscriptionCancel.mockReset().mockResolvedValue({});
      platform.customerUpdate.mockReset().mockResolvedValue({});
      platform.sessionCreate.mockReset().mockResolvedValue({ url: 'https://stripe.example/setup' });
      platform.sessionRetrieve.mockReset().mockImplementation(() => Promise.resolve(cardPage()));
      platform.setupIntentRetrieve.mockReset().mockResolvedValue({ payment_method: 'pm_new' });
    });
    afterEach(() => setFee(feeBefore));

    it('a new amount: the same product and currency, every month, nothing charged today, with our fee', async () => {
      await controller.changePledgeAmount(link, pledgeId, 1999);
      expect(platform.subscriptionUpdate).toHaveBeenCalledExactlyOnceWith(
        subscriptionId,
        {
          items: [
            {
              id: 'si_1',
              price_data: {
                currency: 'gbp',
                product: 'prod_1',
                unit_amount: 1999,
                recurring: { interval: 'month' },
              },
              quantity: 1,
            },
          ],
          proration_behavior: 'none',
          application_fee_percent: 1,
        },
        onAccount,
      );
    });

    it('a cancellation: that subscription, on that account', async () => {
      await controller.cancelPledge(link, pledgeId);
      expect(platform.subscriptionCancel).toHaveBeenCalledExactlyOnceWith(subscriptionId, {}, onAccount);
    });

    it('a card page: for the donor’s own customer, and it charges nothing', async () => {
      expect(await controller.startCardUpdate(link, pledgeId, 'raw-token')).toEqual({
        url: 'https://stripe.example/setup',
      });
      expect(platform.sessionCreate).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          mode: 'setup',
          customer: customerId,
          metadata: expect.objectContaining({ tenantId: seed.tenantId, pledgeId }),
        }),
        onAccount,
      );
      const [params] = platform.sessionCreate.mock.calls[0] ?? [];
      expect(params.success_url).toContain('/raw-token');
      expect(params.success_url).toContain('{CHECKOUT_SESSION_ID}');
    });

    it('a new card: used for this gift and for its later invoices', async () => {
      expect(await controller.confirmCardUpdate(link, 'cs_card_1')).toEqual({ status: 'ok' });
      expect(platform.sessionRetrieve).toHaveBeenCalledExactlyOnceWith('cs_card_1', {}, onAccount);
      expect(platform.subscriptionUpdate).toHaveBeenCalledExactlyOnceWith(
        subscriptionId,
        { default_payment_method: 'pm_new' },
        onAccount,
      );
      expect(platform.customerUpdate).toHaveBeenCalledExactlyOnceWith(
        customerId,
        { invoice_settings: { default_payment_method: 'pm_new' } },
        onAccount,
      );
    });

    describe('the return address of an earlier card page, opened again after a later change', () => {
      /** The first page gave pm_first, the second, later one pm_second. */
      const twoCardPages = (): void => {
        platform.sessionRetrieve.mockImplementation((id: string) =>
          Promise.resolve(
            id === 'cs_card_1'
              ? cardPage({ created: 1_700_000_000, setup_intent: 'seti_first' })
              : cardPage({ created: 1_700_086_400, setup_intent: 'seti_second' }),
          ),
        );
        platform.setupIntentRetrieve.mockImplementation((id: string) =>
          Promise.resolve({ payment_method: id === 'seti_first' ? 'pm_first' : 'pm_second' }),
        );
      };
      const changeTwice = async (): Promise<void> => {
        twoCardPages();
        await controller.confirmCardUpdate(link, 'cs_card_1');
        await controller.confirmCardUpdate(link, 'cs_card_2');
      };
      const cardInUse = () => platform.subscriptionUpdate.mock.lastCall?.[1];
      /** The card page stored as the one confirmed last, with the time Stripe created it. */
      const storedCardPage = async (): Promise<{ id: string | null; created: number | null }> => {
        const row = await db
          .selectFrom('donation_pledges')
          .select(['last_card_session_id', 'last_card_session_created_at'])
          .where('tenant_id', '=', seed.tenantId)
          .where('id', '=', pledgeId)
          .executeTakeFirstOrThrow();
        return {
          id: row.last_card_session_id,
          created: row.last_card_session_created_at ? new Date(row.last_card_session_created_at).getTime() : null,
        };
      };
      /** How many emails about a changed card wait to be sent to the donor. */
      const cardMails = async (): Promise<number> => {
        const rows = await db
          .selectFrom('background_jobs')
          .select('payload')
          .where('tenant_id', '=', seed.tenantId)
          .execute();
        return rows
          .map((row: { payload: unknown }) => parsePayload(row.payload))
          .filter(
            (payload: Record<string, unknown>) =>
              payload['type'] === 'send-transactional-email' &&
              /^The card for your monthly gift/.test(String(payload['subject'])),
          ).length;
      };

      it('control: the later card is in use after both changes', async () => {
        await changeTwice();
        expect(cardInUse()).toEqual({ default_payment_method: 'pm_second' });
        expect(await storedCardPage()).toEqual({ id: 'cs_card_2', created: 1_700_086_400_000 });
      });

      it('keeps the later card', async () => {
        await changeTwice();
        await controller.confirmCardUpdate(link, 'cs_card_1').catch(() => undefined);
        expect(cardInUse()).toEqual({ default_payment_method: 'pm_second' });
      });

      it('asks nothing of Stripe, stores nothing, sends no email, and tells the page so', async () => {
        await changeTwice();
        platform.subscriptionUpdate.mockClear();
        platform.customerUpdate.mockClear();
        const mailsBefore = await cardMails();

        expect(await controller.confirmCardUpdate(link, 'cs_card_1')).toEqual({ status: 'superseded' });

        expect(platform.subscriptionUpdate).not.toHaveBeenCalled();
        expect(platform.customerUpdate).not.toHaveBeenCalled();
        expect(await storedCardPage()).toEqual({ id: 'cs_card_2', created: 1_700_086_400_000 });
        expect(mailsBefore).toBe(2);
        expect(await cardMails()).toBe(2);
      });

      it('the newest page opened again: the same card stays, without an error and without a new request', async () => {
        await changeTwice();
        platform.subscriptionUpdate.mockClear();
        platform.customerUpdate.mockClear();

        expect(await controller.confirmCardUpdate(link, 'cs_card_2')).toEqual({ status: 'ok' });

        expect(platform.subscriptionUpdate).not.toHaveBeenCalled();
        expect(platform.customerUpdate).not.toHaveBeenCalled();
        expect(await storedCardPage()).toEqual({ id: 'cs_card_2', created: 1_700_086_400_000 });
        expect(await cardMails()).toBe(2);
      });

      it('a page that Stripe refused is not stored, so opening it again sets its card', async () => {
        twoCardPages();
        platform.customerUpdate.mockRejectedValueOnce(new Error('stripe down'));
        await expect(controller.confirmCardUpdate(link, 'cs_card_2')).rejects.toThrow('stripe down');
        expect(await storedCardPage()).toEqual({ id: null, created: null });

        expect(await controller.confirmCardUpdate(link, 'cs_card_2')).toEqual({ status: 'ok' });
        expect(platform.customerUpdate).toHaveBeenLastCalledWith(
          customerId,
          { invoice_settings: { default_payment_method: 'pm_second' } },
          onAccount,
        );
        expect(await storedCardPage()).toEqual({ id: 'cs_card_2', created: 1_700_086_400_000 });
      });

      describe('two card pages that Stripe created in the same second', () => {
        const SAME_SECOND = 1_700_000_000;
        const REFUSED =
          'Two card updates for this gift were started at the same moment, so this one was not applied. ' +
          'Choose Update card and add the card again.';
        beforeEach(() => {
          platform.sessionRetrieve.mockImplementation((id: string) =>
            Promise.resolve(
              cardPage({ created: SAME_SECOND, setup_intent: id === 'cs_card_1' ? 'seti_first' : 'seti_second' }),
            ),
          );
          platform.setupIntentRetrieve.mockImplementation((id: string) =>
            Promise.resolve({ payment_method: id === 'seti_first' ? 'pm_first' : 'pm_second' }),
          );
        });

        it('the one confirmed second is refused with a reason, and the first card stays', async () => {
          expect(await controller.confirmCardUpdate(link, 'cs_card_1')).toEqual({ status: 'ok' });
          platform.subscriptionUpdate.mockClear();
          platform.customerUpdate.mockClear();
          const mailsBefore = await cardMails();

          const refusal = await controller.confirmCardUpdate(link, 'cs_card_2').catch((err: unknown) => err);

          expect(refusal).toMatchObject({ message: REFUSED, status: 412 });
          expect(platform.subscriptionUpdate).not.toHaveBeenCalled();
          expect(platform.customerUpdate).not.toHaveBeenCalled();
          expect(await storedCardPage()).toEqual({ id: 'cs_card_1', created: SAME_SECOND * 1000 });
          expect(await cardMails()).toBe(mailsBefore);
        });

        it('control: the one confirmed first, opened again, is still the card in use', async () => {
          await controller.confirmCardUpdate(link, 'cs_card_1');
          await controller.confirmCardUpdate(link, 'cs_card_2').catch(() => undefined);
          expect(await controller.confirmCardUpdate(link, 'cs_card_1')).toEqual({ status: 'ok' });
          expect(cardInUse()).toEqual({ default_payment_method: 'pm_first' });
          expect(platform.subscriptionUpdate).toHaveBeenCalledTimes(1);
        });
      });

      describe('when two confirmations arrive together', () => {
        /** Long enough for a request that does not wait for the other one to finish. */
        const NOT_WAITING_MS = 400;
        let releaseFirst: () => void;
        let firstReachedStripe: Promise<void>;
        /** The cards Stripe was given for the gift, in the order of the requests. */
        const cardsSent = (): unknown[] =>
          platform.subscriptionUpdate.mock.calls.map(
            ([, body]) => (body as { default_payment_method: string }).default_payment_method,
          );
        /** Starts `second` while `first` waits for Stripe, lets the first finish, and returns the second's result. */
        const overlap = async (first: Promise<unknown>, second: () => Promise<unknown>): Promise<unknown> => {
          await firstReachedStripe;
          const late = second().catch((err: unknown) => err);
          await Promise.race([late, new Promise((resolve) => setTimeout(resolve, NOT_WAITING_MS))]);
          releaseFirst();
          expect(await first).toEqual({ status: 'ok' });
          return late;
        };

        beforeEach(() => {
          twoCardPages();
          // The first request to Stripe takes effect there at once, and its answer waits for `releaseFirst`.
          let reached = (): void => undefined;
          firstReachedStripe = new Promise((resolve) => (reached = resolve));
          const released = new Promise<void>((resolve) => (releaseFirst = resolve));
          let isFirst = true;
          platform.subscriptionUpdate.mockReset().mockImplementation(async () => {
            if (isFirst) {
              isFirst = false;
              reached();
              await released;
            }
            return {};
          });
        });

        it('the same page twice: Stripe gets the card once, and the donor one email', async () => {
          const second = await overlap(controller.confirmCardUpdate(link, 'cs_card_2'), () =>
            controller.confirmCardUpdate(link, 'cs_card_2'),
          );
          expect(second).toEqual({ status: 'ok' });
          expect(cardsSent()).toEqual(['pm_second']);
          expect(platform.customerUpdate).toHaveBeenCalledTimes(1);
          expect(await storedCardPage()).toEqual({ id: 'cs_card_2', created: 1_700_086_400_000 });
          expect(await cardMails()).toBe(1);
        });

        it('the later page first, the earlier one while Stripe answers: the earlier one changes nothing', async () => {
          const second = await overlap(controller.confirmCardUpdate(link, 'cs_card_2'), () =>
            controller.confirmCardUpdate(link, 'cs_card_1'),
          );
          expect(second).toEqual({ status: 'superseded' });
          expect(cardsSent()).toEqual(['pm_second']);
          expect(platform.customerUpdate).toHaveBeenCalledTimes(1);
          expect(await storedCardPage()).toEqual({ id: 'cs_card_2', created: 1_700_086_400_000 });
          expect(await cardMails()).toBe(1);
        });

        it('the earlier page first, the later one while Stripe answers: the later card is set last', async () => {
          const second = await overlap(controller.confirmCardUpdate(link, 'cs_card_1'), () =>
            controller.confirmCardUpdate(link, 'cs_card_2'),
          );
          expect(second).toEqual({ status: 'ok' });
          expect(cardsSent()).toEqual(['pm_first', 'pm_second']);
          expect(platform.customerUpdate).toHaveBeenLastCalledWith(
            customerId,
            { invoice_settings: { default_payment_method: 'pm_second' } },
            onAccount,
          );
          expect(await storedCardPage()).toEqual({ id: 'cs_card_2', created: 1_700_086_400_000 });
        });
      });
    });

    describe('a card page that is not a finished one for this gift changes no card', () => {
      afterEach(() => {
        expect(platform.subscriptionUpdate).not.toHaveBeenCalled();
        expect(platform.customerUpdate).not.toHaveBeenCalled();
      });

      it.each([
        ['not finished', () => ({ status: 'open' })],
        ['a payment, not a card change', () => ({ mode: 'subscription' })],
        ['of another workspace', () => ({ metadata: { tenantId: '1', pledgeId } })],
        ['without a gift', () => ({ metadata: { tenantId: seed.tenantId } })],
      ])('%s', async (_name, overrides) => {
        platform.sessionRetrieve.mockResolvedValue(cardPage(overrides()));
        await expect(controller.confirmCardUpdate(link, 'cs_card_1')).rejects.toThrow(/confirm this card update/);
      });

      it('for the gift of another donor', async () => {
        const wes = await db
          .insertInto('persons')
          .values({
            tenant_id: seed.tenantId,
            campaign_id: seed.campaignId,
            household_id: seed.householdId,
            first_name: 'Wes',
            createdby_id: seed.userId,
            updatedby_id: seed.userId,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        const theirs = await addPledge({
          person_id: String(wes.id),
          stripe_subscription_id: `sub_live_${rand()}`,
          stripe_customer_id: 'cus_wes',
        });
        platform.sessionRetrieve.mockResolvedValue(
          cardPage({ metadata: { tenantId: seed.tenantId, pledgeId: theirs.id } }),
        );
        expect(await controller.confirmCardUpdate(link, 'cs_card_1')).toBeNull();
      });
    });

    it('nothing at all once the organization disconnected Stripe, and the donor is told', async () => {
      await db
        .deleteFrom('settings')
        .where('tenant_id', '=', seed.tenantId)
        .where('key', '=', STRIPE_ACCOUNT_ID_KEY)
        .execute();
      await expect(controller.changePledgeAmount(link, pledgeId, 1999)).rejects.toThrow(/not connected/);
      await expect(controller.startCardUpdate(link, pledgeId, 'raw-token')).rejects.toThrow(/not connected/);
      await expect(controller.cancelPledge(link, pledgeId)).rejects.toBeInstanceOf(PreconditionFailedError);
      for (const call of [platform.subscriptionUpdate, platform.sessionCreate, platform.subscriptionCancel]) {
        expect(call).not.toHaveBeenCalled();
      }
      const row = await db
        .selectFrom('donation_pledges')
        .select(['status', 'monthly_amount'])
        .where('tenant_id', '=', seed.tenantId)
        .where('id', '=', pledgeId)
        .executeTakeFirstOrThrow();
      expect(row).toEqual({ status: 'active', monthly_amount: 2500 });
    });
  });

  // ── updateAddress ───────────────────────────────────────────────────────────

  const donorHouseholdId = async (): Promise<string> => {
    const row = await db
      .selectFrom('persons')
      .select('household_id')
      .where('tenant_id', '=', seed.tenantId)
      .where('id', '=', seed.personId)
      .executeTakeFirstOrThrow();
    return String(row.household_id);
  };

  it('updateAddress moves a placeholder-household person onto a NEW real household', async () => {
    await db
      .updateTable('persons')
      .set({ household_id: seed.placeholderHouseholdId })
      .where('tenant_id', '=', seed.tenantId)
      .where('id', '=', seed.personId)
      .execute();

    const result = await controller.updateAddress(link, {
      street: '77 Fresh Ave',
      city: 'Testville',
      state: 'ON',
      zip: 'K2B 1B1',
      country: 'Canada',
    });

    expect(result).toEqual({ status: 'ok' });
    const newHouseholdId = await donorHouseholdId();
    expect(newHouseholdId).not.toBe(seed.placeholderHouseholdId);
    const hh = await db
      .selectFrom('households')
      .select(['street1', 'city'])
      .where('tenant_id', '=', seed.tenantId)
      .where('id', '=', newHouseholdId)
      .executeTakeFirstOrThrow();
    expect(hh.street1).toBe('77 Fresh Ave');
    expect(hh.city).toBe('Testville');
  });

  // Sweep records-2: the donor was moved into the stranger's household on the same street line.
  it('updateAddress gives the donor a new household when only the street line matches an existing one', async () => {
    await db
      .updateTable('persons')
      .set({ household_id: seed.placeholderHouseholdId })
      .where('tenant_id', '=', seed.tenantId)
      .where('id', '=', seed.personId)
      .execute();
    // Stored by the same code path, so the row carries the street fingerprint the old lookup used.
    const stranger = (await new HouseholdsService({
      getCurrentCampaignId: (): Promise<string> => Promise.resolve(seed.campaignId),
    }).addHousehold({ street1: '100 Main St', city: 'Ottawa', state: 'ON', country: 'Canada' }, {
      tenant_id: seed.tenantId,
      user_id: seed.userId,
      session_id: 'test',
    } as never)) as { id: string };

    await controller.updateAddress(link, {
      street: '100 Main St',
      apt: '',
      city: 'Toronto',
      state: 'ON',
      zip: '',
      country: 'Canada',
    });

    const newHouseholdId = await donorHouseholdId();
    expect(newHouseholdId).not.toBe(String(stranger.id));
    const household = await db
      .selectFrom('households')
      .select('city')
      .where('tenant_id', '=', seed.tenantId)
      .where('id', '=', newHouseholdId)
      .executeTakeFirstOrThrow();
    expect(household.city).toBe('Toronto');
  });

  it('updateAddress moves ONLY the donor off a shared household, leaving the housemate untouched', async () => {
    const housemate = await db
      .insertInto('persons')
      .values({
        tenant_id: seed.tenantId,
        campaign_id: seed.campaignId,
        household_id: seed.householdId,
        first_name: 'Housemate',
        createdby_id: seed.userId,
        updatedby_id: seed.userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();

    await controller.updateAddress(link, {
      street: '99 Solo Exit St',
      city: 'Testville',
      state: 'ON',
      zip: 'K3C 2C2',
      country: 'Canada',
    });

    const newHouseholdId = await donorHouseholdId();
    expect(newHouseholdId).not.toBe(seed.householdId);
    const mate = await db
      .selectFrom('persons')
      .select('household_id')
      .where('tenant_id', '=', seed.tenantId)
      .where('id', '=', String(housemate.id))
      .executeTakeFirstOrThrow();
    expect(String(mate.household_id)).toBe(seed.householdId);
    const shared = await db
      .selectFrom('households')
      .select('street1')
      .where('tenant_id', '=', seed.tenantId)
      .where('id', '=', seed.householdId)
      .executeTakeFirstOrThrow();
    expect(shared.street1).toBe('12 Maple St'); // the shared address was never rewritten
  });

  it('updateAddress updates a sole-member household in place and enqueues geocoding', async () => {
    const result = await controller.updateAddress(link, {
      street: '31 Solo Way',
      city: 'Testville',
      state: 'ON',
      zip: 'K4D 3D3',
      country: 'Canada',
    });

    expect(result).toEqual({ status: 'ok' });
    expect(await donorHouseholdId()).toBe(seed.householdId);
    const hh = await db
      .selectFrom('households')
      .select(['street1', 'zip'])
      .where('tenant_id', '=', seed.tenantId)
      .where('id', '=', seed.householdId)
      .executeTakeFirstOrThrow();
    expect(hh.street1).toBe('31 Solo Way');
    expect(hh.zip).toBe('K4D 3D3');

    const jobs = await db.selectFrom('background_jobs').selectAll().where('tenant_id', '=', seed.tenantId).execute();
    const geocode = jobs
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .map((j: any) => parsePayload(j.payload))
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .filter((p: any) => p.type === 'geocode_household' && String(p.household_id) === seed.householdId);
    expect(geocode).toHaveLength(1);
  });

  it('updateAddress is a no-op on an identical payload — the household row is not touched', async () => {
    const before = await db
      .selectFrom('households')
      .select('updated_at')
      .where('tenant_id', '=', seed.tenantId)
      .where('id', '=', seed.householdId)
      .executeTakeFirstOrThrow();

    const result = await controller.updateAddress(link, {
      street: '12 Maple St',
      apt: '',
      city: 'Testville',
      state: 'ON',
      zip: 'K1A 0A1',
      country: 'Canada',
    });

    expect(result).toEqual({ status: 'ok' });
    const after = await db
      .selectFrom('households')
      .select('updated_at')
      .where('tenant_id', '=', seed.tenantId)
      .where('id', '=', seed.householdId)
      .executeTakeFirstOrThrow();
    expect(new Date(after.updated_at).getTime()).toBe(new Date(before.updated_at).getTime());
  });

  // C3:MONEY-2: receipts print the second street line, and the giving page has no field for it.
  it.each([
    ['another address', { street: '31 Solo Way', apt: '2', city: 'Testville', zip: 'K4D 3D3' }],
    ['the address as the page shows it', { street: '12 Maple St', apt: '', city: 'Testville', zip: 'K1A 0A1' }],
  ])('updateAddress keeps no second street line that the donor did not enter: %s', async (_name, entered) => {
    await db
      .updateTable('households')
      .set({ street2: 'Rear building' })
      .where('tenant_id', '=', seed.tenantId)
      .where('id', '=', seed.householdId)
      .execute();

    await controller.updateAddress(link, { ...entered, state: 'ON', country: 'Canada' });

    expect(await donorHouseholdId()).toBe(seed.householdId);
    const row = await db
      .selectFrom('households')
      .select(['street1', 'street2', 'apt', 'zip'])
      .where('tenant_id', '=', seed.tenantId)
      .where('id', '=', seed.householdId)
      .executeTakeFirstOrThrow();
    expect(row).toEqual({ street1: entered.street, street2: null, apt: entered.apt || null, zip: entered.zip });
  });

  // ── setSubscription ─────────────────────────────────────────────────────────

  const addSubscription = async (overrides: Record<string, unknown> = {}): Promise<void> => {
    await db
      .insertInto('campaign_subscriptions')
      .values({
        tenant_id: seed.tenantId,
        campaign_id: seed.campaignId,
        person_id: seed.personId,
        email: seed.personEmail,
        status: 'subscribed',
        consent_source: 'form',
        consent_at: new Date(),
        createdby_id: seed.userId,
        updatedby_id: seed.userId,
        ...overrides,
      })
      .execute();
  };

  const subscriptionRow = async () =>
    db
      .selectFrom('campaign_subscriptions')
      .selectAll()
      .where('tenant_id', '=', seed.tenantId)
      .where('campaign_id', '=', seed.campaignId)
      .where('person_id', '=', seed.personId)
      .executeTakeFirstOrThrow();

  it('setSubscription unsubscribe flips an existing subscribed row and stamps unsubscribed_at', async () => {
    await addSubscription();

    const result = await controller.setSubscription(link, seed.campaignId, 'unsubscribed');

    expect(result).toEqual({ status: 'unsubscribed' });
    const row = await subscriptionRow();
    expect(row.status).toBe('unsubscribed');
    expect(row.unsubscribed_at).not.toBeNull();
  });

  it("setSubscription resubscribe writes consent_source 'donor_portal' with a fresh consent_at", async () => {
    await addSubscription({ status: 'unsubscribed', consent_at: null, unsubscribed_at: new Date() });

    const result = await controller.setSubscription(link, seed.campaignId, 'subscribed');

    expect(result).toEqual({ status: 'subscribed' });
    const row = await subscriptionRow();
    expect(row.status).toBe('subscribed');
    expect(row.consent_source).toBe('donor_portal');
    expect(row.consent_at).not.toBeNull();
    expect(row.unsubscribed_at).toBeNull();
  });

  describe('after the donor unsubscribed from all email', () => {
    const optOuts = new EmailOptOutsRepo();
    const person = () => ({ tenant_id: seed.tenantId, person_id: seed.personId, email: seed.personEmail });
    let otherCampaignId: string;

    beforeEach(async () => {
      otherCampaignId = rand();
      await db
        .insertInto('campaigns')
        .values({
          id: otherCampaignId,
          tenant_id: seed.tenantId,
          admin_id: seed.userId,
          name: 'Second Campaign',
          createdby_id: seed.userId,
          updatedby_id: seed.userId,
        })
        .execute();
      await addSubscription();
      await addSubscription({ campaign_id: otherCampaignId });
      await optOuts.transaction().execute((trx) => optOuts.record({ ...person(), newsletter_id: null }, trx));
    });

    const shown = async (): Promise<Record<string, string>> => {
      const { subscriptions } = await controller.getSummary(link);
      return Object.fromEntries(subscriptions.map((row) => [row.campaign_id, row.status]));
    };

    it('turning one newsletter on ends that, and leaves the others off', async () => {
      expect(await shown()).toEqual({ [seed.campaignId]: 'unsubscribed', [otherCampaignId]: 'unsubscribed' });
      await controller.setSubscription(link, seed.campaignId, 'subscribed');
      expect(await optOuts.findActive(person())).toBeUndefined();
      expect(await shown()).toEqual({ [seed.campaignId]: 'subscribed', [otherCampaignId]: 'unsubscribed' });
    });

    it('turning one off afterwards changes that one only', async () => {
      await controller.setSubscription(link, seed.campaignId, 'subscribed');
      await controller.setSubscription(link, otherCampaignId, 'subscribed');
      await controller.setSubscription(link, seed.campaignId, 'unsubscribed');
      expect(await optOuts.findActive(person())).toBeUndefined();
      expect(await shown()).toEqual({ [seed.campaignId]: 'unsubscribed', [otherCampaignId]: 'subscribed' });
    });
  });

  it('setSubscription never creates a first-time subscription — no existing row answers null', async () => {
    expect(await controller.setSubscription(link, seed.campaignId, 'subscribed')).toBeNull();
    const rows = await db
      .selectFrom('campaign_subscriptions')
      .select('id')
      .where('tenant_id', '=', seed.tenantId)
      .execute();
    expect(rows).toHaveLength(0);
  });

  it('setSubscription resubscribe never deletes an email_suppressions row', async () => {
    await addSubscription({ status: 'unsubscribed', unsubscribed_at: new Date() });
    await db
      .insertInto('email_suppressions')
      .values({ tenant_id: seed.tenantId, email: seed.personEmail.toLowerCase(), reason: 'hard_bounce' })
      .execute();

    await controller.setSubscription(link, seed.campaignId, 'subscribed');

    const suppressions = await db
      .selectFrom('email_suppressions')
      .select('id')
      .where('tenant_id', '=', seed.tenantId)
      .where('email', '=', seed.personEmail.toLowerCase())
      .execute();
    expect(suppressions).toHaveLength(1);
  });

  // S3:MAIL-3, E1:EV-05b
  describe('setSubscription and the "New subscriber" automation', () => {
    beforeEach(async () => {
      const workflow = await db
        .insertInto('workflows')
        .values({
          tenant_id: seed.tenantId,
          name: 'Welcome',
          status: 'active',
          trigger_type: 'new_subscriber',
          createdby_id: seed.userId,
          updatedby_id: seed.userId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await db
        .insertInto('workflow_steps')
        .values({
          tenant_id: seed.tenantId,
          workflow_id: workflow.id,
          step_number: 1,
          kind: 'create_task',
          config: JSON.stringify({ task_title: 'Say hello' }),
          delay_days: 0,
          delay_unit: 'days',
        })
        .execute();
    });
    afterEach(() => {
      vi.restoreAllMocks();
    });
    const enrolled = async (): Promise<string[]> => {
      const rows = await db
        .selectFrom('workflow_enrollments')
        .select('person_id')
        .where('tenant_id', '=', seed.tenantId)
        .execute();
      return rows.map((row: { person_id: string }) => String(row.person_id));
    };

    it('starts it when the donor subscribes again', async () => {
      await addSubscription({ status: 'unsubscribed', unsubscribed_at: new Date() });
      await controller.setSubscription(link, seed.campaignId, 'subscribed');
      expect(await enrolled()).toEqual([seed.personId]);
    });

    it('starts nothing, and keeps the first consent, when the donor is subscribed already', async () => {
      const consentAt = new Date('2026-01-05T12:00:00Z');
      await addSubscription({ consent_at: consentAt });
      expect(await controller.setSubscription(link, seed.campaignId, 'subscribed')).toEqual({ status: 'subscribed' });
      expect(await enrolled()).toEqual([]);
      expect(await subscriptionRow()).toMatchObject({ consent_source: 'form', consent_at: consentAt });
    });

    it.each(['subscribed', 'unsubscribed'] as const)(
      'saves the choice "%s" when starting the automation fails',
      async (status) => {
        await addSubscription({ status: status === 'subscribed' ? 'unsubscribed' : 'subscribed' });
        const trigger = vi
          .spyOn(WorkflowsController.prototype, 'triggerSubscriptionChanged')
          .mockImplementation(async (_tenantId, _personId, _status, trx) => {
            await sql`select 1 / 0`.execute(trx ?? db);
          });
        expect(await controller.setSubscription(link, seed.campaignId, status)).toEqual({ status });
        expect(trigger).toHaveBeenCalledTimes(1);
        expect((await subscriptionRow()).status).toBe(status);
      },
    );
  });

  // ── expressVolunteerInterest ────────────────────────────────────────────────

  it('expressVolunteerInterest fills an empty volunteer_status with prospective', async () => {
    const result = await controller.expressVolunteerInterest(link);

    expect(result).toEqual({ volunteer_interest: true });
    const row = await db
      .selectFrom('persons')
      .select('volunteer_status')
      .where('tenant_id', '=', seed.tenantId)
      .where('id', '=', seed.personId)
      .executeTakeFirstOrThrow();
    expect(row.volunteer_status).toBe('prospective');
  });

  it('expressVolunteerInterest never downgrades an existing volunteer status', async () => {
    await db
      .updateTable('persons')
      .set({ volunteer_status: 'active' })
      .where('tenant_id', '=', seed.tenantId)
      .where('id', '=', seed.personId)
      .execute();

    await controller.expressVolunteerInterest(link);

    const row = await db
      .selectFrom('persons')
      .select('volunteer_status')
      .where('tenant_id', '=', seed.tenantId)
      .where('id', '=', seed.personId)
      .executeTakeFirstOrThrow();
    expect(row.volunteer_status).toBe('active');
  });

  // ── requestYardSign ─────────────────────────────────────────────────────────

  it("requestYardSign creates a NEW-status 'donor_portal' request for the donor's household", async () => {
    const result = await controller.requestYardSign(link);

    expect(result).toEqual({ status: 'requested' });
    const request = await db
      .selectFrom('delivery_requests')
      .selectAll()
      .where('tenant_id', '=', seed.tenantId)
      .executeTakeFirstOrThrow();
    expect(request.source).toBe('donor_portal');
    expect(request.status).toBe('new');
    expect(String(request.household_id)).toBe(seed.householdId);
    expect(String(request.person_id)).toBe(seed.personId);
    expect(String(request.campaign_id)).toBe(seed.campaignId);
  });

  it('requestYardSign answers already_open instead of duplicating an open request', async () => {
    await controller.requestYardSign(link);

    const again = await controller.requestYardSign(link);

    expect(again).toEqual({ status: 'already_open' });
    const rows = await db.selectFrom('delivery_requests').select('id').where('tenant_id', '=', seed.tenantId).execute();
    expect(rows).toHaveLength(1);
  });

  it('requestYardSign is unavailable for a placeholder-household person — no door to deliver to', async () => {
    await db
      .updateTable('persons')
      .set({ household_id: seed.placeholderHouseholdId })
      .where('tenant_id', '=', seed.tenantId)
      .where('id', '=', seed.personId)
      .execute();

    expect(await controller.requestYardSign(link)).toEqual({ status: 'unavailable' });
    const rows = await db.selectFrom('delivery_requests').select('id').where('tenant_id', '=', seed.tenantId).execute();
    expect(rows).toHaveLength(0);
  });

  it('requestYardSign is silently unavailable on a plan without deliveries — no row is written', async () => {
    await db.updateTable('tenants').set({ subscription_plan: 'free' }).where('id', '=', seed.tenantId).execute();

    expect(await controller.requestYardSign(link)).toEqual({ status: 'unavailable' });
    const rows = await db.selectFrom('delivery_requests').select('id').where('tenant_id', '=', seed.tenantId).execute();
    expect(rows).toHaveLength(0);
  });
});
