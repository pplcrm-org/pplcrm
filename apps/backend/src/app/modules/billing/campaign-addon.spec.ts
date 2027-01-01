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
      stripeCampaignAddonPriceId: 'price_addon',
      stripeExtraSeatPriceId: 'price_seat',
      stripeExtraSeatAnnualPriceId: 'price_seat_annual',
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

import { BaseRepository } from '../../lib/base.repo';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { BillingController } from './controller';
import { lowerExtraSeatsBeforeRenewal } from './extra-seats';
import { buyExtraSeats, getSeatUsage, requireSeat } from './staff-seats';
import { checkTenantUsage } from './usage-limits';

/**
 * The Campaign add-on is a subscription of its own beside the plan's, and extra staff seats are a second
 * line on the plan's. Every place that reads a customer's subscriptions has to tell them apart: taking
 * one for the other would cancel a paid plan or give a feature away.
 */
const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
const DAY_S = 24 * 60 * 60;
const nowS = (): number => Math.floor(Date.now() / 1000);

interface Line {
  id: string;
  price: { id: string };
  quantity: number;
  current_period_end: number;
}
interface FakeSubscription {
  id: string;
  status: string;
  metadata: Record<string, string>;
  cancel_at_period_end: boolean;
  cancel_at?: number;
  items: { data: Line[] };
}

describe('the Campaign add-on and extra staff seats', () => {
  const controller = new BillingController();
  let tenantId: string;
  let ownerId: string;
  let customer: string;
  let planSub: string;
  let addonSub: string;
  let subs: Map<string, FakeSubscription>;
  let renewsAt: number;
  let sendMail: MockInstance<TransactionalEmailService['sendMail']>;

  const line = (price: string, quantity = 1): Line => ({
    id: `si_${price}`,
    price: { id: price },
    quantity,
    current_period_end: renewsAt,
  });
  const put = (id: string, lines: Line[], extra: Partial<FakeSubscription> = {}): FakeSubscription => {
    const sub = { id, status: 'active', metadata: {}, cancel_at_period_end: false, items: { data: lines }, ...extra };
    subs.set(id, sub);
    return sub;
  };
  const addAddon = (extra: Partial<FakeSubscription> = {}): FakeSubscription =>
    put(addonSub, [line('price_addon')], { metadata: { kind: 'campaign_addon', tenantId }, ...extra });
  const tenant = () => db.selectFrom('tenants').selectAll().where('id', '=', tenantId).executeTakeFirstOrThrow();
  const setTenant = (row: object) => db.updateTable('tenants').set(row).where('id', '=', tenantId).execute();
  const event = (type: string, object: object) => ({ id: `evt_${rand()}`, type, created: nowS(), data: { object } });
  const notify = (id: string, type = 'customer.subscription.updated') =>
    controller.processWebhookEvent(event(type, { ...subs.get(id), customer }) as never);
  const subjects = (): string[] => sendMail.mock.calls.map(([mail]) => mail.subject);

  async function addUsers(count: number): Promise<void> {
    for (let i = 0; i < count; i++) {
      const id = rand();
      await db
        .insertInto('authusers')
        .values({
          id,
          tenant_id: tenantId,
          email: `u-${id}@example.com`,
          password: 'x',
          first_name: 'U',
          last_name: 'Ser',
          role: 'user',
          verified: true,
          createdby_id: ownerId,
          updatedby_id: ownerId,
        })
        .execute();
    }
  }
  const requireOne = (confirmed: boolean) => requireSeat(tenantId, { action: 'inviting another', confirmed }, db);

  beforeEach(async () => {
    tenantId = rand();
    ownerId = rand();
    customer = `cus_${tenantId}`;
    planSub = `sub_plan_${tenantId}`;
    addonSub = `sub_addon_${tenantId}`;
    renewsAt = nowS() + 20 * DAY_S;
    subs = new Map();
    put(planSub, [line('price_movement')]);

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
      for (const item of change.items ?? []) {
        const existing = found.items.data.find((l) => l.id === item.id);
        if (existing && item.deleted) found.items.data = found.items.data.filter((l) => l !== existing);
        else if (existing)
          Object.assign(existing, { price: { id: item.price ?? existing.price.id }, quantity: item.quantity });
        else found.items.data.push(line(item.price, item.quantity));
      }
      if (change.cancel_at_period_end !== undefined) found.cancel_at_period_end = change.cancel_at_period_end;
      return Promise.resolve(structuredClone(found));
    });
    sendMail = vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue();
    stripe.checkout.mockReset().mockResolvedValue({ url: 'https://checkout.test/pay' });

    await db
      .insertInto('tenants')
      .values({
        id: tenantId,
        name: 'Add-on',
        stripe_customer_id: customer,
        stripe_subscription_id: planSub,
        subscription_plan: 'movement',
        subscription_status: 'active',
        subscription_quantity: 1,
      })
      .execute();
    await db
      .insertInto('authusers')
      .values({
        id: ownerId,
        tenant_id: tenantId,
        email: `o-${ownerId}@example.com`,
        password: 'x',
        first_name: 'Olive',
        last_name: 'Owner',
        role: 'owner',
        verified: true,
        createdby_id: ownerId,
        updatedby_id: ownerId,
      })
      .execute();
    await setTenant({ admin_id: ownerId });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const table of ['background_jobs', 'boundary_sets', 'notifications', 'settings', 'authusers']) {
      if (table === 'authusers') await setTenant({ admin_id: null });
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  describe('buying the add-on', () => {
    it('sends the customer to pay one month, and turns it on when Stripe says it is paid', async () => {
      expect(await controller.startCampaignAddon({ tenant_id: tenantId })).toEqual({
        url: 'https://checkout.test/pay',
      });
      const session = stripe.checkout.mock.calls[0]?.[0];
      expect(session).toMatchObject({
        customer,
        mode: 'subscription',
        line_items: [{ price: 'price_addon', quantity: 1 }],
        metadata: { kind: 'campaign_addon', tenantId },
        subscription_data: { metadata: { kind: 'campaign_addon', tenantId } },
      });
      expect(await tenant()).toMatchObject({ campaign_addon_status: null });

      await db
        .insertInto('boundary_sets')
        .values({
          tenant_id: tenantId,
          slug: 'wards',
          label: 'Wards',
          jurisdiction: 'other',
          role: 'seat_area',
          source: 'drawn',
          createdby_id: ownerId,
        })
        .execute();
      addAddon();
      await controller.processWebhookEvent(
        event('checkout.session.completed', { ...session, id: 'cs_1', subscription: addonSub }) as never,
      );

      expect(await tenant()).toMatchObject({
        campaign_addon_subscription_id: addonSub,
        campaign_addon_status: 'active',
        // The plan is untouched, and its subscription was not taken for a replaced one.
        subscription_plan: 'movement',
        stripe_subscription_id: planSub,
      });
      expect(stripe.cancel).not.toHaveBeenCalled();
      const details = await controller.getBillingDetails({ tenant_id: tenantId } as never);
      expect(details).toMatchObject({ plan: 'movement', campaignAddon: { cancelled: false, paymentFailed: false } });
      // Addresses saved without boundary maps in the plan are matched now.
      const jobs = await db.selectFrom('background_jobs').select('payload').where('tenant_id', '=', tenantId).execute();
      expect(jobs.map((job: { payload: unknown }) => job.payload)).toContainEqual(
        expect.objectContaining({ type: 'match_boundaries', set_id: null, scope: 'unmatched' }),
      );
    });

    it('turns it on for a customer who returns before the webhook arrives', async () => {
      addAddon();
      await controller.syncSubscriptionFromStripe({ tenant_id: tenantId } as never);
      expect(await tenant()).toMatchObject({
        campaign_addon_status: 'active',
        subscription_plan: 'movement',
        stripe_subscription_id: planSub,
      });
    });

    it.each([
      [
        'on Free',
        { subscription_plan: 'free', stripe_subscription_id: null, subscription_status: null },
        'needs a paid plan',
      ],
      ['while the plan is not paid', { subscription_status: 'past_due' }, 'Update your payment method'],
      ['when it is there already', { campaign_addon_status: 'active' }, 'already has'],
    ])('is refused %s', async (_when, row, message) => {
      await setTenant(row);
      await expect(controller.startCampaignAddon({ tenant_id: tenantId })).rejects.toThrow(message);
      expect(stripe.checkout).not.toHaveBeenCalled();
    });

    it.each([
      ['at the end of the period', () => ({ cancel_at_period_end: true })],
      ['on a date', () => ({ cancel_at: renewsAt })],
    ])('is refused while the plan is set to end %s', async (_when, ending) => {
      put(planSub, [line('price_movement')], ending());
      await expect(controller.startCampaignAddon({ tenant_id: tenantId })).rejects.toThrow(
        'This workspace is set to move to the Free plan. Resume your subscription first',
      );
      expect(stripe.checkout).not.toHaveBeenCalled();
    });

    it('cancels one that is paid for after the plan ended, and gives nothing', async () => {
      await controller.startCampaignAddon({ tenant_id: tenantId });
      const session = stripe.checkout.mock.calls[0]?.[0];
      put(planSub, [line('price_movement')], { status: 'canceled' });
      await notify(planSub, 'customer.subscription.deleted');
      expect(await tenant()).toMatchObject({ subscription_plan: 'free' });
      expect(stripe.cancel).not.toHaveBeenCalled();

      addAddon();
      await controller.processWebhookEvent(
        event('checkout.session.completed', { ...session, id: 'cs_late', subscription: addonSub }) as never,
      );

      expect(stripe.cancel.mock.calls.map(([id]) => id)).toEqual([addonSub]);
      expect(subs.get(addonSub)?.status).toBe('canceled');
      expect(await tenant()).toMatchObject({
        subscription_plan: 'free',
        campaign_addon_subscription_id: null,
        campaign_addon_status: null,
      });
    });

    it('cancels a second one that was bought in another tab, and keeps the first', async () => {
      addAddon();
      await notify(addonSub);
      const second = `sub_second_${tenantId}`;
      put(second, [line('price_addon')], { metadata: { kind: 'campaign_addon', tenantId } });
      await notify(second);
      expect(subs.get(second)?.status).toBe('canceled');
      expect(await tenant()).toMatchObject({
        campaign_addon_subscription_id: addonSub,
        campaign_addon_status: 'active',
      });
    });
  });

  describe('ending the add-on', () => {
    beforeEach(async () => {
      addAddon();
      await notify(addonSub);
    });

    it('keeps it until the end of the paid month, and can be taken back', async () => {
      const { endsAt } = await controller.cancelCampaignAddon({ tenant_id: tenantId });
      expect(endsAt).toBe(new Date(renewsAt * 1000).toISOString());
      expect(await tenant()).toMatchObject({ campaign_addon_status: 'active', campaign_addon_cancelled: true });

      await controller.resumeCampaignAddon({ tenant_id: tenantId });
      expect(subs.get(addonSub)?.cancel_at_period_end).toBe(false);
      expect(await tenant()).toMatchObject({ campaign_addon_cancelled: false });
    });

    it('takes no new user into its seats once it is set to end', async () => {
      await addUsers(4);
      expect(await requireOne(false)).toBeNull();
      await controller.cancelCampaignAddon({ tenant_id: tenantId });
      await expect(requireOne(true)).rejects.toThrow('The Campaign add-on is set to end');
    });

    it('turns off when the month is over, charges for the users who stay, and says so', async () => {
      await addUsers(7); // 8 users, 5 included
      await controller.cancelCampaignAddon({ tenant_id: tenantId });
      addAddon({ status: 'canceled' });
      await notify(addonSub, 'customer.subscription.deleted');

      expect(await tenant()).toMatchObject({
        campaign_addon_subscription_id: null,
        campaign_addon_status: null,
        subscription_plan: 'movement',
        extra_staff_seats: 3,
      });
      expect(subs.get(planSub)?.items.data.map((l) => [l.price.id, l.quantity])).toEqual([
        ['price_movement', 1],
        ['price_seat', 3],
      ]);
      expect(subjects()).toEqual(['Your Campaign add-on has ended']);
      const html = String(sendMail.mock.calls[0]?.[0].html);
      expect(html).toContain('3 users at $60 a month');
      // Movement has boundary maps of its own.
      expect(html).not.toContain('no longer matched to ridings');
    });

    it('says that boundary maps end with it on Grassroots', async () => {
      await setTenant({ subscription_plan: 'grassroots' });
      addAddon({ status: 'canceled' });
      await notify(addonSub, 'customer.subscription.deleted');
      expect(String(sendMail.mock.calls[0]?.[0].html)).toContain('no longer matched to ridings, wards and districts');
    });

    it('tries the seat charge again the next day when the card was declined', async () => {
      await addUsers(5);
      addAddon({ status: 'canceled' });
      stripe.update.mockRejectedValueOnce(Object.assign(new Error('declined'), { type: 'StripeCardError' }));
      await notify(addonSub, 'customer.subscription.deleted');
      expect(await tenant()).toMatchObject({ campaign_addon_status: null, extra_staff_seats: 0 });
      await expect(requireOne(false)).rejects.toThrow('in use');

      await checkTenantUsage(tenantId, db);
      expect(await tenant()).toMatchObject({ extra_staff_seats: 1 });
    });

    it('is refused on Grassroots until the users fit its three seats', async () => {
      await setTenant({ subscription_plan: 'grassroots' });
      await addUsers(3);
      await expect(controller.cancelCampaignAddon({ tenant_id: tenantId })).rejects.toThrow(
        'Deactivate or delete 1 user',
      );
      expect(stripe.update).not.toHaveBeenCalled();
    });

    it('stays on while a payment is retried, and is cancelled when Stripe gives up', async () => {
      addAddon({ status: 'past_due' });
      await notify(addonSub);
      expect(await tenant()).toMatchObject({ campaign_addon_status: 'past_due' });
      addAddon({ status: 'unpaid' });
      await notify(addonSub);
      expect(subs.get(addonSub)?.status).toBe('canceled');
      expect(await tenant()).toMatchObject({ campaign_addon_status: null, subscription_plan: 'movement' });
    });

    it('ends together with the plan', async () => {
      put(planSub, [line('price_movement')], { status: 'canceled' });
      await notify(planSub, 'customer.subscription.deleted');
      expect(subs.get(addonSub)?.status).toBe('canceled');
      expect(await tenant()).toMatchObject({
        subscription_plan: 'free',
        campaign_addon_subscription_id: null,
        campaign_addon_status: null,
        extra_staff_seats: 0,
      });
    });

    it('survives a change of plan', async () => {
      put(planSub, [line('price_grassroots')]);
      await notify(planSub);
      expect(subs.get(addonSub)?.status).toBe('active');
      expect(await tenant()).toMatchObject({ subscription_plan: 'grassroots', campaign_addon_status: 'active' });
    });
  });

  describe('extra staff seats', () => {
    it('names the price before the sixth user, and charges when it is confirmed', async () => {
      await addUsers(4);
      expect(await getSeatUsage(tenantId, db)).toMatchObject({
        seatLimit: 5,
        seatsUsed: 5,
        nextSeatCost: '$20 a month',
      });
      await expect(requireOne(false)).rejects.toThrow('$20 a month');
      expect(stripe.update).not.toHaveBeenCalled();

      await buyExtraSeats(tenantId, await requireOne(true));
      expect(stripe.update).toHaveBeenCalledWith(planSub, {
        items: [{ price: 'price_seat', quantity: 1 }],
        proration_behavior: 'always_invoice',
        payment_behavior: 'error_if_incomplete',
      });
      expect(await tenant()).toMatchObject({ extra_staff_seats: 1, subscription_quantity: 1 });
      expect(await getSeatUsage(tenantId, db)).toMatchObject({ seatLimit: 6, nextSeatCost: null });
    });

    it('adds no seat when the card is declined', async () => {
      await addUsers(4);
      stripe.update.mockRejectedValueOnce(Object.assign(new Error('declined'), { type: 'StripeCardError' }));
      await expect(buyExtraSeats(tenantId, await requireOne(true))).rejects.toThrow('Your card was declined');
      expect(await tenant()).toMatchObject({ extra_staff_seats: 0 });
    });

    it('sells none on Grassroots', async () => {
      await setTenant({ subscription_plan: 'grassroots' });
      await addUsers(2);
      expect(await getSeatUsage(tenantId, db)).toMatchObject({ seatLimit: 3, nextSeatCost: null });
      await expect(requireOne(true)).rejects.toThrow('Upgrade your plan');
    });

    it('gives an unused seat back shortly before the renewal, and not earlier', async () => {
      await setTenant({ extra_staff_seats: 2 });
      put(planSub, [line('price_movement'), line('price_seat', 2)]);
      await lowerExtraSeatsBeforeRenewal(tenantId, 0);
      expect(await tenant()).toMatchObject({ extra_staff_seats: 2 });

      renewsAt = nowS() + 2 * DAY_S;
      put(planSub, [line('price_movement'), line('price_seat', 2)]);
      await lowerExtraSeatsBeforeRenewal(tenantId, 0);
      expect(stripe.update).toHaveBeenCalledWith(planSub, {
        items: [{ id: 'si_price_seat', deleted: true }],
        proration_behavior: 'none',
      });
      expect(await tenant()).toMatchObject({ extra_staff_seats: 0 });
    });

    it.each([
      ['no seat for the five users Movement includes', 5, 'month', []],
      ['one seat for the sixth user', 6, 'month', [{ price: 'price_seat', quantity: 1 }]],
      ['two seats for seven users', 7, 'month', [{ price: 'price_seat', quantity: 2 }]],
      ['two seats at the annual price', 7, 'year', [{ price: 'price_seat_annual', quantity: 2 }]],
    ] as const)('sells Movement with %s', async (_what, users, interval, seatLines) => {
      await setTenant({ subscription_plan: 'free', stripe_subscription_id: null, subscription_status: null });
      await addUsers(users - 1); // and the owner
      await controller.createCheckoutSession({ tenant_id: tenantId, user_id: ownerId }, 'movement', interval);
      const plan = { price: interval === 'year' ? 'price_movement_annual' : 'price_movement', quantity: 1 };
      expect(stripe.checkout).toHaveBeenCalledTimes(1);
      expect(stripe.checkout.mock.calls[0]?.[0].line_items).toEqual([plan, ...seatLines]);
    });

    it('gives the unused seats back in the daily check, in the last week before the renewal', async () => {
      await addUsers(5); // 6 users: one of the three seats is used
      await setTenant({ extra_staff_seats: 3 });
      const seatsPaid = () => subs.get(planSub)?.items.data.find((l) => l.price.id === 'price_seat')?.quantity;
      const renewIn = (days: number): void => {
        renewsAt = nowS() + days * DAY_S;
        put(planSub, [line('price_movement'), line('price_seat', 3)]);
      };

      renewIn(8);
      await checkTenantUsage(tenantId, db);
      expect(await tenant()).toMatchObject({ extra_staff_seats: 3 });
      expect(seatsPaid()).toBe(3);

      renewIn(6);
      await checkTenantUsage(tenantId, db);
      expect(await tenant()).toMatchObject({ extra_staff_seats: 1, subscription_quantity: 1 });
      expect(seatsPaid()).toBe(1);
      expect(stripe.update).toHaveBeenCalledExactlyOnceWith(planSub, {
        items: [{ id: 'si_price_seat', price: 'price_seat', quantity: 1 }],
        proration_behavior: 'none',
      });
    });

    it('moves to the annual price together with the plan', async () => {
      await addUsers(5);
      await setTenant({ extra_staff_seats: 1 });
      // The seat line first: Stripe promises no order.
      put(planSub, [line('price_seat'), line('price_movement')]);
      await controller.switchPlan({ tenant_id: tenantId } as never, 'movement', 'year');
      expect(subs.get(planSub)?.items.data.map((l) => [l.price.id, l.quantity])).toEqual([
        ['price_seat_annual', 1],
        ['price_movement_annual', 1],
      ]);
      expect(await tenant()).toMatchObject({ subscription_interval: 'year', extra_staff_seats: 1 });
    });

    it('reads the plan from its own line when Stripe reports a change', async () => {
      put(planSub, [line('price_seat', 4), line('price_movement', 2)]);
      await notify(planSub);
      expect(await tenant()).toMatchObject({
        subscription_plan: 'movement',
        subscription_quantity: 2,
        extra_staff_seats: 4,
      });
    });
  });
});
