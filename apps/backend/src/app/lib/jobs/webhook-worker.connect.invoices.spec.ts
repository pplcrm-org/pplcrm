import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Mock the shared platform client: the worker's Connect paths must never hit the network.
const platform = vi.hoisted(() => ({ isMockMode: false }));
vi.mock('../stripe-platform-client', () => ({
  get isMockMode() {
    return platform.isMockMode;
  },
  getStripe: () => ({ applicationFees: { createRefund: vi.fn() } }),
}));

import { BaseRepository } from '../base.repo';
import { BillingController } from '../../modules/billing/controller';
import { DonationsController } from '../../modules/donations/controller';
import { WebhookEventWorker } from './webhook-worker';

const db = (BaseRepository as any)._db;

async function seedTenantWithAdmin(): Promise<{ tenantId: string; userId: string }> {
  const rand = () => String(Math.floor(Math.random() * 100000000) + 1000000);
  const tenantId = rand();
  const userId = rand();
  await db.insertInto('tenants').values({ id: tenantId, name: 'Test Tenant Connect Invoices' }).execute();
  await db
    .insertInto('authusers')
    .values({
      id: userId,
      tenant_id: tenantId,
      email: `test-${userId}@example.com`,
      password: 'password',
      first_name: 'Test',
      last_name: 'User',
      verified: true,
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();
  await db.updateTable('tenants').set({ admin_id: userId }).where('id', '=', tenantId).execute();
  return { tenantId, userId };
}

async function seedPerson(tenantId: string, userId: string): Promise<string> {
  const household = await db
    .insertInto('households')
    .values({ tenant_id: tenantId, createdby_id: userId, updatedby_id: userId })
    .returning('id')
    .executeTakeFirstOrThrow();
  const person = await db
    .insertInto('persons')
    .values({
      tenant_id: tenantId,
      household_id: household.id,
      first_name: 'Donor',
      createdby_id: userId,
      updatedby_id: userId,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return String(person.id);
}

async function cleanTenant(tenantId: string): Promise<void> {
  await db.updateTable('tenants').set({ admin_id: null }).where('id', '=', tenantId).execute();
  await db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('settings').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('user_activity').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('donation_pledges').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('donations').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('persons').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('households').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
}

const insertedEventRowIds: string[] = [];

async function enqueueEvent(tenantId: string, event: Record<string, unknown>): Promise<string> {
  const row = await db
    .insertInto('webhook_events')
    .values({
      tenant_id: tenantId,
      stripe_event_id: `${String(event['id'])}_${Math.random().toString(36).slice(2, 9)}`,
      type: String(event['type']),
      payload: JSON.stringify(event),
      status: 'pending',
      processed_at: null,
      run_at: new Date(Date.now() - 60_000),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const rowId = String(row.id);
  insertedEventRowIds.push(rowId);
  return rowId;
}

describe('WebhookEventWorker — Connect subscription invoices (donation instalments)', () => {
  const worker = new WebhookEventWorker();
  let tenantId: string;
  let adminId: string;
  let personId: string;
  let subId: string;
  let invoiceId: string;

  beforeEach(async () => {
    vi.restoreAllMocks();
    platform.isMockMode = false;
    vi.spyOn(BillingController.prototype, 'processWebhookEvent').mockResolvedValue(undefined as any);
    ({ tenantId, userId: adminId } = await seedTenantWithAdmin());
    personId = await seedPerson(tenantId, adminId);
    // recordNewPledge / recordSuccessfulDonation resolve the tenant's office campaign (kind defaults to 'office').
    await db
      .insertInto('campaigns')
      .values({
        id: String(Math.floor(Math.random() * 100000000) + 1000000),
        tenant_id: tenantId,
        admin_id: adminId,
        name: 'Invoice Test Campaign',
        createdby_id: adminId,
        updatedby_id: adminId,
      })
      .execute();
    const suffix = Math.random().toString(36).slice(2, 10);
    subId = `sub_inv_${suffix}`;
    invoiceId = `in_inv_${suffix}`;
  });

  afterEach(async () => {
    if (insertedEventRowIds.length) {
      await db.deleteFrom('webhook_events').where('id', 'in', insertedEventRowIds.splice(0)).execute();
    }
    await cleanTenant(tenantId);
  });

  async function createPledge(): Promise<void> {
    await new DonationsController().recordNewPledge(tenantId, personId, 2500, subId, 'cus_inv_1', 'ON', 'CA', adminId);
  }

  async function donationsForInvoice(): Promise<Array<{ amount: unknown }>> {
    return db
      .selectFrom('donations')
      .select(['amount'])
      .where('tenant_id', '=', tenantId)
      .where('stripe_session_id', '=', invoiceId)
      .execute();
  }

  /** Older Stripe API shape: the subscription id is a top-level field of the invoice. */
  function oldShapeEvent(): Record<string, unknown> {
    return {
      id: `evt_${invoiceId}`,
      type: 'invoice.payment_succeeded',
      account: 'acct_inv_1',
      data: { object: { id: invoiceId, subscription: subId, amount_paid: 2500, payment_intent: 'pi_inv_1' } },
    };
  }

  /** Newer Stripe API shape: the subscription id moved under `parent.subscription_details`. */
  function newShapeEvent(): Record<string, unknown> {
    return {
      id: `evt_${invoiceId}`,
      type: 'invoice.payment_succeeded',
      account: 'acct_inv_1',
      data: {
        object: {
          id: invoiceId,
          amount_paid: 2500,
          parent: { type: 'subscription_details', subscription_details: { subscription: subId } },
        },
      },
    };
  }

  it('control: an old-shape invoice for an existing pledge is recorded as exactly one donation', async () => {
    await createPledge();
    const eventId = await enqueueEvent(tenantId, oldShapeEvent());

    await (worker as any).processNextEvent(eventId);

    expect(await donationsForInvoice()).toHaveLength(1);
  });

  // KNOWN DEFECT PAY-1 (REVIEW9.md / REVIEW10.md) — an invoice that arrives before its pledge exists is marked processed and never recorded.
  // This test asserts the correct behaviour and is expected to fail until the defect is fixed.
  // When it starts "failing" because the code now passes, change it.fails to it.
  it.fails('PAY-1: an invoice that arrives before its pledge is recorded once the pledge exists', async () => {
    const eventId = await enqueueEvent(tenantId, oldShapeEvent());
    await (worker as any).processNextEvent(eventId); // no pledge yet
    await createPledge();
    // A correct fix reschedules the event (or reconciles later); replay it the way the queue would.
    await (worker as any).processNextEvent(eventId);

    expect(await donationsForInvoice()).toHaveLength(1);
  });

  // KNOWN DEFECT PAY-2 (REVIEW9.md / REVIEW10.md) — an invoice with the subscription id only under parent.subscription_details is ignored.
  // This test asserts the correct behaviour and is expected to fail until the defect is fixed.
  // When it starts "failing" because the code now passes, change it.fails to it.
  it.fails('PAY-2: a new-shape invoice (parent.subscription_details) is recorded against the pledge', async () => {
    await createPledge();
    const eventId = await enqueueEvent(tenantId, newShapeEvent());

    await (worker as any).processNextEvent(eventId);

    expect(await donationsForInvoice()).toHaveLength(1);
  });
});
