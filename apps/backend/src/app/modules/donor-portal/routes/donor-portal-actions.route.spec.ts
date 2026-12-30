import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/** In mock mode the portal never calls Stripe; these fail the test if it tries. */
const stripe = vi.hoisted(() => ({ calls: vi.fn() }));
vi.mock('../../../lib/stripe-platform-client', () => ({ isMockMode: true, getStripe: stripe.calls }));

import { BaseRepository } from '../../../lib/base.repo';
import { trackRequestScope } from '../../../lib/request-scope';
import { PortalLinksRepo } from '../repositories/portal-links.repo';
import donorPortalPublicRoute from './donor-portal-public.route';

/**
 * What a donor's private link lets its holder do. The controller spec covers what each action does;
 * this one covers what only the route decides: whose records a link reaches, what a dead link and a
 * malformed request get, and how many tries there are.
 *
 * Dana holds the link. Wes gives to the same organization. Uma gives to another one.
 */

const db = BaseRepository.dbInstance;
const rand = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);
const NOT_ACTIVE = "This link isn't active. Request a new one from your organization's giving page.";
const NEW_ADDRESS = { street: '9 Birch Ave', city: 'Ottawa', state: 'ON', zip: 'K1A 0B1', country: 'Canada' };

interface Donor {
  tenantId: string;
  campaignId: string;
  personId: string;
  householdId: string;
  pledgeId: string;
  receiptId: string;
  fileId: string;
  token: string;
}

async function organization(): Promise<{ tenantId: string; userId: string; campaignId: string }> {
  const tenantId = rand();
  const userId = rand();
  const campaignId = rand();
  const by = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
  await db
    .insertInto('tenants')
    .values({
      id: tenantId,
      name: 'Giving',
      slug: `test-${tenantId}`,
      subscription_plan: 'movement',
      campaign_addon_status: 'active',
    })
    .execute();
  await db
    .insertInto('authusers')
    .values({
      ...by,
      id: userId,
      email: `admin-${userId}@example.com`,
      password: 'x',
      first_name: 'Avery',
      last_name: 'Admin',
      role: 'admin',
      verified: true,
    })
    .execute();
  await db
    .insertInto('campaigns')
    .values({ ...by, id: campaignId, admin_id: userId, name: 'Portal Campaign' })
    .execute();
  await db.updateTable('tenants').set({ admin_id: userId, createdby_id: userId }).where('id', '=', tenantId).execute();
  await db
    .insertInto('settings')
    .values({ ...by, key: 'current_campaign', value: JSON.stringify({ id: Number(campaignId) }) })
    .execute();
  return { tenantId, userId, campaignId };
}

async function donor(org: { tenantId: string; userId: string; campaignId: string }, serial: number): Promise<Donor> {
  const { tenantId, campaignId, userId } = org;
  const by = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
  const [personId, householdId, fileId] = [rand(), rand(), rand()];
  await db
    .insertInto('households')
    .values({ ...by, id: householdId, campaign_id: campaignId, street1: `${serial} Maple St`, city: 'Ottawa' })
    .execute();
  await db
    .insertInto('persons')
    .values({
      ...by,
      id: personId,
      campaign_id: campaignId,
      household_id: householdId,
      first_name: 'Donor',
      email: `donor-${personId}@example.com`,
    })
    .execute();
  const pledge = await db
    .insertInto('donation_pledges')
    .values({
      ...by,
      campaign_id: campaignId,
      person_id: personId,
      stripe_subscription_id: `sub_mock_${personId}`,
      stripe_customer_id: `cus_${personId}`,
      monthly_amount: 2500,
      status: 'active',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await db
    .insertInto('files')
    .values({
      tenant_id: tenantId,
      uploaded_by: userId,
      id: fileId,
      filename: 'receipt.pdf',
      storage_key: `${tenantId}/${fileId}`,
      mime_type: 'application/pdf',
      size_bytes: 10,
    })
    .execute();
  const receipt = await db
    .insertInto('donation_receipts')
    .values({
      ...by,
      kind: 'per_gift',
      regime: 'cra_charity',
      year: 2026,
      serial,
      receipt_number: `T-2026-${serial}`,
      status: 'issued',
      person_id: personId,
      donor_name: 'Donor',
      amount_cents: 5000,
      advantage_cents: 0,
      eligible_cents: 5000,
      issuer_snapshot: JSON.stringify({}),
      file_id: fileId,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await db
    .insertInto('campaign_subscriptions')
    .values({
      ...by,
      campaign_id: campaignId,
      person_id: personId,
      email: `donor-${personId}@example.com`,
      status: 'subscribed',
    })
    .execute();
  const { token } = await new PortalLinksRepo().mint({ tenant_id: tenantId, person_id: personId });
  return {
    tenantId,
    campaignId,
    personId,
    householdId,
    pledgeId: String(pledge.id),
    receiptId: String(receipt.id),
    fileId,
    token,
  };
}

async function remove(tenantId: string): Promise<void> {
  await db.updateTable('tenants').set({ admin_id: null, createdby_id: null }).where('id', '=', tenantId).execute();
  await db.deleteFrom('rate_limits').where('key', 'like', `donor-portal-%:${tenantId}:%`).execute();
  for (const table of [
    'background_jobs',
    'user_activity',
    'delivery_requests',
    'campaign_subscriptions',
    'donation_receipts',
    'files',
    'donation_pledges',
    'donor_portal_links',
    'persons',
    'households',
    'settings',
    'campaigns',
    'authusers',
  ] as const)
    await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
}

describe("the actions behind a donor's private link", () => {
  let app: FastifyInstance;
  let dana: Donor;
  let wes: Donor;
  let uma: Donor;

  beforeAll(async () => {
    app = Fastify({ logger: false });
    trackRequestScope(app);
    await app.register(donorPortalPublicRoute);
    await app.ready();
  });
  afterAll(() => app.close());
  beforeEach(async () => {
    stripe.calls.mockClear();
    const org = await organization();
    dana = await donor(org, 1);
    wes = await donor(org, 2);
    uma = await donor(await organization(), 1);
  });
  afterEach(async () => {
    expect(stripe.calls).not.toHaveBeenCalled();
    for (const d of [dana, uma]) await remove(d.tenantId);
  });

  /** One request, by default over Dana's link. */
  const ask = async (method: 'GET' | 'POST', path: string, payload?: object, token = dana.token) => {
    const res = await app.inject({ method, url: `/${token}${path}`, payload });
    return { status: res.statusCode, body: res.json() };
  };
  const pledge = (d: Donor) =>
    db
      .selectFrom('donation_pledges')
      .select(['status', 'monthly_amount'])
      .where('tenant_id', '=', d.tenantId)
      .where('id', '=', d.pledgeId)
      .executeTakeFirstOrThrow();
  const person = (d: Donor) =>
    db
      .selectFrom('persons')
      .innerJoin('households', 'households.id', 'persons.household_id')
      .select(['persons.volunteer_status', 'households.street1'])
      .where('persons.tenant_id', '=', d.tenantId)
      .where('persons.id', '=', d.personId)
      .executeTakeFirstOrThrow();
  const subscription = async (d: Donor): Promise<string> =>
    (
      await db
        .selectFrom('campaign_subscriptions')
        .select('status')
        .where('tenant_id', '=', d.tenantId)
        .where('person_id', '=', d.personId)
        .executeTakeFirstOrThrow()
    ).status;
  const signRequests = async (d: Donor): Promise<string[]> =>
    (await db.selectFrom('delivery_requests').select('person_id').where('tenant_id', '=', d.tenantId).execute()).map(
      (row) => String(row.person_id),
    );

  /** Every action, as the holder of the link would send it about `d`'s records. */
  const actionsOn = (d: Donor): readonly (readonly ['GET' | 'POST', string, object | undefined])[] => [
    ['GET', `/receipts/${d.receiptId}/download`, undefined],
    ['POST', `/pledges/${d.pledgeId}/cancel`, undefined],
    ['POST', `/pledges/${d.pledgeId}/amount`, { monthly_amount_cents: 4000 }],
    ['POST', `/pledges/${d.pledgeId}/card`, undefined],
    ['POST', `/subscriptions/${d.campaignId}`, { status: 'unsubscribed' }],
    ['POST', '/card/confirm', { session_id: `cs_mock_setup_${d.pledgeId}` }],
    ['POST', '/address', NEW_ADDRESS],
    ['POST', '/volunteer-interest', undefined],
    ['POST', '/yard-sign', undefined],
  ];
  const unchanged = async (d: Donor, street: string): Promise<void> => {
    expect(await pledge(d)).toEqual({ status: 'active', monthly_amount: 2500 });
    expect(await person(d)).toEqual({ volunteer_status: null, street1: street });
    expect(await subscription(d)).toBe('subscribed');
  };

  it('lets the donor manage their own gift, address and email', async () => {
    const download = await ask('GET', `/receipts/${dana.receiptId}/download`);
    expect(download.status).toBe(200);
    expect(download.body.url).toContain(`/api/files/download/${dana.fileId}?st=`);
    expect((await ask('POST', `/pledges/${dana.pledgeId}/amount`, { monthly_amount_cents: 1500 })).body).toEqual({
      status: 'ok',
      monthly_amount_cents: 1500,
    });
    const card = await ask('POST', `/pledges/${dana.pledgeId}/card`);
    expect(card.body.url).toContain(dana.token);
    expect(card.body.url).toContain(`card_session_id=cs_mock_setup_${dana.pledgeId}`);
    expect((await ask('POST', '/card/confirm', { session_id: `cs_mock_setup_${dana.pledgeId}` })).status).toBe(200);
    expect((await ask('POST', `/pledges/${dana.pledgeId}/cancel`)).body).toEqual({ status: 'cancelled' });
    expect((await ask('POST', `/subscriptions/${dana.campaignId}`, { status: 'unsubscribed' })).status).toBe(200);
    expect((await ask('POST', '/volunteer-interest')).body).toEqual({ volunteer_interest: true });
    expect((await ask('POST', '/yard-sign')).body).toEqual({ status: 'requested' });
    expect((await ask('POST', '/address', NEW_ADDRESS)).body).toEqual({ status: 'ok' });

    expect(await pledge(dana)).toEqual({ status: 'cancelled', monthly_amount: 1500 });
    expect(await person(dana)).toEqual({ volunteer_status: 'prospective', street1: '9 Birch Ave' });
    expect(await subscription(dana)).toBe('unsubscribed');
    expect(await signRequests(dana)).toEqual([dana.personId]);
    await unchanged(wes, '2 Maple St');
    await unchanged(uma, '1 Maple St');
  });

  it("answers another donor's records exactly as it answers records that do not exist", async () => {
    const missing = '999999999999';
    for (const d of [wes, uma]) {
      await db.deleteFrom('rate_limits').where('key', 'like', `donor-portal-money:${dana.tenantId}:%`).execute();
      for (const [method, path, payload] of [
        ['GET', `/receipts/${d.receiptId}/download`, undefined],
        ['POST', `/pledges/${d.pledgeId}/cancel`, undefined],
        ['POST', `/pledges/${d.pledgeId}/amount`, { monthly_amount_cents: 1500 }],
        ['POST', `/pledges/${d.pledgeId}/card`, undefined],
      ] as const) {
        const other = await ask(method, path, payload);
        const none = await ask(method, path.replace(/\d+/, missing), payload);
        expect(other, path).toEqual({ status: 404, body: { error: NOT_ACTIVE } });
        expect(none, path).toEqual(other);
      }
    }
    expect((await ask('POST', `/subscriptions/${uma.campaignId}`, { status: 'unsubscribed' })).status).toBe(404);
    await unchanged(wes, '2 Maple St');
    await unchanged(uma, '1 Maple St');
  });

  it.each(['revoked', 'expired', 'unknown'])('every action over a link that is %s answers 404', async (kind) => {
    const change = kind === 'revoked' ? { revoked_at: new Date() } : { expires_at: new Date(Date.now() - 1000) };
    if (kind !== 'unknown')
      await db.updateTable('donor_portal_links').set(change).where('tenant_id', '=', dana.tenantId).execute();
    const token = kind === 'unknown' ? 'f'.repeat(64) : dana.token;
    for (const [method, path, payload] of actionsOn(dana))
      expect(await ask(method, path, payload, token), path).toEqual({ status: 404, body: { error: NOT_ACTIVE } });
    await unchanged(dana, '1 Maple St');
    expect(await signRequests(dana)).toEqual([]);
  });

  it('refuses malformed requests and changes nothing', async () => {
    for (const amount of ['1e3', '2500', null, 0, -100, 12.5])
      expect(
        (await ask('POST', `/pledges/${dana.pledgeId}/amount`, { monthly_amount_cents: amount })).status,
        String(amount),
      ).toBe(400);
    for (const session_id of ['', ' ', 7, 'x'.repeat(201)])
      expect((await ask('POST', '/card/confirm', { session_id })).status).toBe(400);
    expect((await ask('POST', `/subscriptions/${dana.campaignId}`, { status: 'deleted' })).status).toBe(400);
    expect((await ask('POST', '/address', { ...NEW_ADDRESS, city: ' ' })).status).toBe(400);
    await unchanged(dana, '1 Maple St');
  });

  it('allows 10 money requests an hour, together, and 20 others', async () => {
    const amount = (cents: number) => ask('POST', `/pledges/${dana.pledgeId}/amount`, { monthly_amount_cents: cents });
    for (let i = 1; i <= 10; i++) expect((await amount(2500 - i)).status).toBe(200);
    expect((await amount(2000)).status).toBe(429);
    expect((await ask('POST', `/pledges/${dana.pledgeId}/cancel`)).status).toBe(429);
    expect((await ask('POST', `/pledges/${dana.pledgeId}/card`)).status).toBe(429);
    expect(await pledge(dana)).toEqual({ status: 'active', monthly_amount: 2490 });

    for (let i = 0; i < 20; i++) expect((await ask('POST', '/volunteer-interest')).status).toBe(200);
    for (const [path, payload] of [
      ['/volunteer-interest', undefined],
      ['/address', NEW_ADDRESS],
      ['/yard-sign', undefined],
      [`/subscriptions/${dana.campaignId}`, { status: 'unsubscribed' }],
    ] as const)
      expect((await ask('POST', path, payload)).status, path).toBe(429);

    expect((await ask('POST', `/pledges/${wes.pledgeId}/cancel`, undefined, wes.token)).status).toBe(200);
  });
});
