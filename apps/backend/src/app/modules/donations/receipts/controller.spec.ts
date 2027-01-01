import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../../lib/base.repo';
import { StorageService } from '../../../lib/storage.service';
import { UserActivityRepo } from '../../../lib/user-activity.repo';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../../../lib/test-utils/exclusive-db-lock';
import { DonationsController } from '../controller';
import { torontoYear } from '../../../lib/donation-time';
import { DonationRelatedRepo } from '../repositories/donation-related.repo';
import { ReceiptsRepo } from '../repositories/receipts.repo';
import { DonationReceiptsController } from './controller';
import { ReceiptLookupsService } from './services/receipt-lookups.service';
import { buildAcknowledgementPdf } from '../../../lib/pdf/acknowledgement-pdf';

vi.mock('../../../lib/pdf/acknowledgement-pdf', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/pdf/acknowledgement-pdf')>();
  return { ...actual, buildAcknowledgementPdf: vi.fn(actual.buildAcknowledgementPdf) };
});

// Issue flows commit real transactions against the shared Postgres (the counter's row lock IS
// the thing under test), so this file takes the receipt-counter lock and cleans up per test.
useExclusiveDbLock(DB_TEST_LOCKS.RECEIPT_COUNTERS);

const rand = () => String(Math.floor(Math.random() * 100000000) + 1000000);

async function cleanTenant(db: any, tenantId: string) {
  await db
    .updateTable('tenants')
    .set({ admin_id: null, createdby_id: null, placeholder_household_id: null })
    .where('id', '=', tenantId)
    .execute();
  for (const table of [
    'background_jobs',
    'donation_receipt_items',
    'donation_receipts',
    // Receipt PDFs point at files, and files point at the authuser who uploaded them.
    'files',
    'receipt_counters',
    'receipt_statement_runs',
    'donations',
    'settings',
    'persons',
    'households',
    'campaigns',
    'user_activity',
    'authusers',
  ]) {
    await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
  }
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
}

/** CRA-complete receipts.* settings; individual tests unset keys to exercise the guards. */
async function seedReceiptSettings(db: any, tenantId: string, userId: string, overrides: Record<string, unknown> = {}) {
  const values: Record<string, unknown> = {
    'receipts.regime': 'cra_charity',
    'receipts.mode': 'per_gift',
    'receipts.org_legal_name': 'Test Charity',
    'receipts.org_address': '1 Test Way, Ottawa, ON',
    'receipts.registration_number': '123456789 RR 0001',
    'receipts.place_of_issue': 'Ottawa',
    'receipts.signatory_name': 'Pat Signer',
    'receipts.signature_file_id': '1',
    'receipts.number_prefix': 'T',
    ...overrides,
  };
  await db
    .insertInto('settings')
    .values(
      Object.entries(values)
        .filter(([, v]) => v !== undefined)
        .map(([key, value]) => ({
          tenant_id: tenantId,
          key,
          value: JSON.stringify(value),
          createdby_id: userId,
          updatedby_id: userId,
        })),
    )
    .execute();
}

async function createSeed(db: any) {
  const tenantId = rand();
  const userId = rand();
  const campaignId = rand();
  const householdId = rand();
  const personId = rand();

  await db.insertInto('tenants').values({ id: tenantId, name: 'Receipts Test Tenant' }).execute();
  await db
    .insertInto('authusers')
    .values({
      id: userId,
      tenant_id: tenantId,
      email: `receipts-${userId}@example.com`,
      password: 'password',
      first_name: 'Test',
      last_name: 'Admin',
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
      name: 'Office',
      kind: 'office',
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
      street_num: '12',
      street1: 'Maple Ave',
      city: 'Ottawa',
      state: 'ON',
      zip: 'K1A 0A1',
      country: 'Canada',
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();
  await db
    .updateTable('tenants')
    .set({ admin_id: userId, createdby_id: userId, placeholder_household_id: householdId })
    .where('id', '=', tenantId)
    .execute();
  await db
    .insertInto('persons')
    .values({
      id: personId,
      tenant_id: tenantId,
      campaign_id: campaignId,
      household_id: householdId,
      first_name: 'Dana',
      last_name: 'Donor',
      email: 'dana@example.com',
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();

  return { tenantId, userId, campaignId, householdId, personId };
}

async function insertDonation(
  db: any,
  seed: { tenantId: string; campaignId: string; personId: string },
  amountCents: number,
  extras: Record<string, unknown> = {},
): Promise<string> {
  const row = await db
    .insertInto('donations')
    .values({
      tenant_id: seed.tenantId,
      campaign_id: seed.campaignId,
      person_id: seed.personId,
      amount: amountCents,
      status: 'succeeded',
      method: 'cash',
      first_name: 'Dana',
      last_name: 'Donor',
      email: 'dana@example.com',
      street: '12 Maple Ave',
      city: 'Ottawa',
      state: 'ON',
      zip: 'K1A 0A1',
      country: 'Canada',
      ...extras,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return String(row.id);
}

describe('DonationReceiptsController', () => {
  const controller = new DonationReceiptsController();
  const db = (BaseRepository as any)._db;
  let seed: Awaited<ReturnType<typeof createSeed>>;
  const auth = () => ({ tenant_id: seed.tenantId, user_id: seed.userId });

  beforeEach(async () => {
    seed = await createSeed(db);
    await seedReceiptSettings(db, seed.tenantId, seed.userId);
  });

  afterEach(async () => {
    await cleanTenant(db, seed.tenantId);
  });

  it('issues numbered receipts sequentially and refuses a second live receipt for the same gift', async () => {
    const d1 = await insertDonation(db, seed, 10000);
    const d2 = await insertDonation(db, seed, 5000);

    const r1 = await controller.issueReceipt(auth(), d1, {});
    const r2 = await controller.issueReceipt(auth(), d2, {});
    expect(r1.serial).toBe(1);
    expect(r2.serial).toBe(2);
    expect(r1.receipt_number).toMatch(/^T-\d{4}-00001$/);
    expect(r1.eligible_cents).toBe(10000);
    expect(r1.donor_address_line1).toBe('12 Maple Ave');

    await expect(controller.issueReceipt(auth(), d1, {})).rejects.toThrow(/already has a receipt/);
  });

  it('reuses a rolled-back serial — the sequence stays gap-free', async () => {
    const d1 = await insertDonation(db, seed, 10000);
    await controller.issueReceipt(auth(), d1, {});
    // Second issue on the same gift takes serial 2 inside its transaction, then rolls back.
    await expect(controller.issueReceipt(auth(), d1, {})).rejects.toThrow();
    const d2 = await insertDonation(db, seed, 2000);
    const r = await controller.issueReceipt(auth(), d2, {});
    expect(r.serial).toBe(2);
  });

  it('cancel keeps the receipt (with reason) and reissue prints/records both serials', async () => {
    const d1 = await insertDonation(db, seed, 10000);
    const original = await controller.issueReceipt(auth(), d1, {});

    const cancelled = await controller.cancelReceipt(auth(), original.id, 'Wrong donor address');
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.cancelled_reason).toBe('Wrong donor address');

    const successor = await controller.reissueReceipt(auth(), original.id);
    expect(successor.replaces_receipt_id).toBe(original.id);
    expect(successor.serial).toBe(2);
    expect(successor.status).toBe('issued');

    // Cancelling an already-cancelled receipt conflicts rather than double-writing.
    await expect(controller.cancelReceipt(auth(), original.id, 'again')).rejects.toThrow(/already cancelled/);
  });

  it('writes what happens to a receipt in the history of the gift it covers', async () => {
    const gift = await insertDonation(db, seed, 10000);
    const other = await insertDonation(db, seed, 2000);
    const receipt = await controller.issueReceipt(auth(), gift, {});
    await controller.cancelReceipt(auth(), receipt.id, 'Wrong donor address');

    const history = async (id: string): Promise<string[]> =>
      (await new UserActivityRepo().getForEntity(seed.tenantId, 'donations', id)).rows.map((row) => row.activity);
    expect(await history(gift)).toEqual([
      `Cancelled receipt ${receipt.receipt_number}: Wrong donor address`,
      `Issued receipt ${receipt.receipt_number}`,
    ]);
    expect(await history(other)).toEqual([]);
  });

  it('replacing a still-issued receipt requires a reason and cancels the predecessor', async () => {
    const d1 = await insertDonation(db, seed, 10000);
    const original = await controller.issueReceipt(auth(), d1, {});

    await expect(controller.reissueReceipt(auth(), original.id)).rejects.toThrow(/reason/i);

    const successor = await controller.reissueReceipt(auth(), original.id, 'Donor name misspelled');
    expect(successor.replaces_receipt_id).toBe(original.id);
    const predecessor = await db
      .selectFrom('donation_receipts')
      .select(['status', 'cancelled_reason'])
      .where('tenant_id', '=', seed.tenantId)
      .where('id', '=', original.id)
      .executeTakeFirstOrThrow();
    expect(predecessor.status).toBe('cancelled');
    expect(predecessor.cancelled_reason).toBe('Donor name misspelled');
  });

  it('blocks issuance when settings are incomplete, Quebec, or an Ontario candidate campaign', async () => {
    const d1 = await insertDonation(db, seed, 10000);

    await db
      .deleteFrom('settings')
      .where('tenant_id', '=', seed.tenantId)
      .where('key', '=', 'receipts.regime')
      .execute();
    await expect(controller.issueReceipt(auth(), d1, {})).rejects.toThrow(/type of tax receipt/i);

    await db.deleteFrom('settings').where('tenant_id', '=', seed.tenantId).where('key', 'like', 'receipts.%').execute();
    await seedReceiptSettings(db, seed.tenantId, seed.userId, {
      'receipts.regime': 'political_qc',
    });
    await expect(controller.issueReceipt(auth(), d1, {})).rejects.toThrow(/Élections Québec/);

    await db.deleteFrom('settings').where('tenant_id', '=', seed.tenantId).where('key', 'like', 'receipts.%').execute();
    await seedReceiptSettings(db, seed.tenantId, seed.userId, {
      'receipts.regime': 'political_on',
      'receipts.agent_name': 'CFO Person',
    });
    await db.updateTable('campaigns').set({ kind: 'election' }).where('id', '=', seed.campaignId).execute();
    await expect(controller.issueReceipt(auth(), d1, {})).rejects.toThrow(/Elections Ontario/);
  });

  /**
   * `receipts.electoral_district` is ONE value for the whole workspace, so a workspace running two
   * campaigns in two seats can only store one of them. The gift's own campaign knows its seat, so
   * `campaigns.seat_name` is what the receipt freezes; the workspace setting stays as the fallback.
   *
   * British Columbia is the regime that exercises this: it is the only one that asks for an
   * electoral district, and it asks only for candidate gifts — which are exactly the gifts that
   * have a campaign in hand. So the workspace setting is left empty here on purpose, and issuance
   * has to succeed on the campaign's answer alone.
   */
  it('freezes the campaign seat as the electoral district, falling back to the workspace setting', async () => {
    await db.deleteFrom('settings').where('tenant_id', '=', seed.tenantId).where('key', 'like', 'receipts.%').execute();
    await seedReceiptSettings(db, seed.tenantId, seed.userId, {
      'receipts.regime': 'political_bc',
      'receipts.agent_name': 'Financial Agent',
      'receipts.polling_day': '2026-10-17',
      'receipts.electoral_district': undefined, // deliberately unset: the campaign must answer
    });
    await db
      .updateTable('campaigns')
      .set({ kind: 'election', jurisdiction: 'ca_provincial', office_region: 'BC', seat_name: 'Vancouver-Point Grey' })
      .where('id', '=', seed.campaignId)
      .execute();

    const d1 = await insertDonation(db, seed, 10000);
    const fromCampaign = await controller.issueReceipt(auth(), d1, {});
    const snapshot = await db
      .selectFrom('donation_receipts')
      .select('issuer_snapshot')
      .where('tenant_id', '=', seed.tenantId)
      .where('id', '=', fromCampaign.id)
      .executeTakeFirstOrThrow();
    expect(snapshot.issuer_snapshot.electoral_district).toBe('Vancouver-Point Grey');

    // Same regime, a campaign with no seat of its own: the workspace setting is used instead.
    await db.updateTable('campaigns').set({ seat_name: null }).where('id', '=', seed.campaignId).execute();
    await db
      .insertInto('settings')
      .values({
        tenant_id: seed.tenantId,
        key: 'receipts.electoral_district',
        value: JSON.stringify('Burnaby North'),
        createdby_id: seed.userId,
        updatedby_id: seed.userId,
      })
      .execute();

    const d2 = await insertDonation(db, seed, 5000);
    const fromWorkspace = await controller.issueReceipt(auth(), d2, {});
    const fallbackSnapshot = await db
      .selectFrom('donation_receipts')
      .select('issuer_snapshot')
      .where('tenant_id', '=', seed.tenantId)
      .where('id', '=', fromWorkspace.id)
      .executeTakeFirstOrThrow();
    expect(fallbackSnapshot.issuer_snapshot.electoral_district).toBe('Burnaby North');

    // The first receipt was frozen at issue time and is untouched by any of the above.
    const firstAgain = await db
      .selectFrom('donation_receipts')
      .select('issuer_snapshot')
      .where('tenant_id', '=', seed.tenantId)
      .where('id', '=', fromCampaign.id)
      .executeTakeFirstOrThrow();
    expect(firstAgain.issuer_snapshot.electoral_district).toBe('Vancouver-Point Grey');
  });

  /**
   * A facsimile signature is prescribed by every printing regime, but whether to print one is the
   * issuing organization's decision, not ours. The product reports the empty field and issues the
   * receipt anyway, with the signatory's printed name in place of the image.
   */
  it('issues without a signature image, reporting it as advice rather than blocking', async () => {
    await db
      .deleteFrom('settings')
      .where('tenant_id', '=', seed.tenantId)
      .where('key', '=', 'receipts.signature_file_id')
      .execute();

    const status = await controller.getReceiptSettingsStatus(seed.tenantId);
    expect(status.complete).toBe(true);
    expect(status.missing).toHaveLength(0);
    expect(status.advisory).toEqual(['signature image']);
    expect(status.advisoryMessage).toMatch(/still issue/i);

    const donationId = await insertDonation(db, seed, 10000);
    const receipt = await controller.issueReceipt(auth(), donationId, {});
    expect(receipt.receipt_number).toBeTruthy();
  });

  it('holds a legacy gift with no address anywhere as "needs donor address"', async () => {
    // Strip both address sources: the donation snapshot and the household.
    const d1 = await insertDonation(db, seed, 10000, { street: null, city: null, zip: null });
    await db
      .updateTable('households')
      .set({ street_num: null, street1: null, city: null })
      .where('id', '=', seed.householdId)
      .execute();
    await expect(controller.issueReceipt(auth(), d1, {})).rejects.toThrow(/mailing address/);
  });

  it('refuses a refunded gift and validates the advantage', async () => {
    const refunded = await insertDonation(db, seed, 10000, { status: 'refunded' });
    await expect(controller.issueReceipt(auth(), refunded, {})).rejects.toThrow(/refunded or disputed/);

    const d1 = await insertDonation(db, seed, 10000);
    await expect(controller.issueReceipt(auth(), d1, { advantageCents: 10000 })).rejects.toThrow(/advantage/i);
    const r = await controller.issueReceipt(auth(), d1, { advantageCents: 2500, advantageDescription: 'Dinner' });
    expect(r.eligible_cents).toBe(7500);
  });

  it('a receipt carries the currency of its gift, not the current setting', async () => {
    const gift = await insertDonation(db, seed, 10000, { currency: 'EUR' });
    const receipt = await controller.issueReceipt(auth(), gift, {});
    expect(receipt.currency).toBe('EUR');
  });

  it('refuses one receipt for gifts in different currencies and uses no serial for it', async () => {
    const cad = await insertDonation(db, seed, 10000, { currency: 'CAD' });
    await insertDonation(db, seed, 5000, { currency: 'USD' });

    await expect(controller.issueCumulativeReceipt(auth(), seed.personId, torontoYear(new Date()), {})).rejects.toThrow(
      /more than one currency/,
    );
    expect((await controller.issueReceipt(auth(), cad, {})).serial).toBe(1);
  });

  it('cumulative receipts gather only un-receipted succeeded gifts', async () => {
    const d1 = await insertDonation(db, seed, 10000);
    const d2 = await insertDonation(db, seed, 5000);
    await insertDonation(db, seed, 7000, { status: 'refunded' });
    await controller.issueReceipt(auth(), d1, {});

    const year = torontoYear(new Date());
    const cumulative = await controller.issueCumulativeReceipt(auth(), seed.personId, year, {});
    expect(cumulative.kind).toBe('cumulative');
    expect(cumulative.amount_cents).toBe(5000); // only d2 — d1 receipted, d3 refunded

    const items = await db
      .selectFrom('donation_receipt_items')
      .select('donation_id')
      .where('tenant_id', '=', seed.tenantId)
      .where('receipt_id', '=', cumulative.id)
      .execute();
    expect(items.map((i: { donation_id: string }) => String(i.donation_id))).toEqual([d2]);

    await expect(controller.issueCumulativeReceipt(auth(), seed.personId, year, {})).rejects.toThrow(/already covered/);
  });

  it('reverseDonation cancels a per-gift receipt; a won chargeback does not auto-reissue', async () => {
    const paymentIntentId = `pi_test_${seed.tenantId}`;
    const d1 = await insertDonation(db, seed, 10000, { stripe_payment_intent_id: paymentIntentId });
    const receipt = await controller.issueReceipt(auth(), d1, {});

    const donations = new DonationsController();
    await donations.reverseDonation(seed.tenantId, seed.userId, {
      paymentIntentId,
      invoiceId: null,
      status: 'disputed',
    });
    const afterReverse = await db
      .selectFrom('donation_receipts')
      .select(['status', 'cancelled_reason'])
      .where('tenant_id', '=', seed.tenantId)
      .where('id', '=', receipt.id)
      .executeTakeFirstOrThrow();
    expect(afterReverse.status).toBe('cancelled');
    expect(afterReverse.cancelled_reason).toContain('disputed');

    await donations.restoreDisputedDonation(seed.tenantId, seed.userId, { paymentIntentId, invoiceId: null });
    const afterRestore = await db
      .selectFrom('donation_receipts')
      .select('status')
      .where('tenant_id', '=', seed.tenantId)
      .where('id', '=', receipt.id)
      .executeTakeFirstOrThrow();
    expect(afterRestore.status).toBe('cancelled'); // serial burned; reissue is a human decision
  });

  it('reverseDonation flags a cumulative receipt for reissue instead of silently shrinking it', async () => {
    const paymentIntentId = `pi_cumul_${seed.tenantId}`;
    await insertDonation(db, seed, 10000);
    await insertDonation(db, seed, 5000, { stripe_payment_intent_id: paymentIntentId });
    const cumulative = await controller.issueCumulativeReceipt(auth(), seed.personId, torontoYear(new Date()), {});
    expect(cumulative.amount_cents).toBe(15000);

    await new DonationsController().reverseDonation(seed.tenantId, seed.userId, {
      paymentIntentId,
      invoiceId: null,
      status: 'refunded',
    });
    const flagged = await db
      .selectFrom('donation_receipts')
      .select(['status', 'reissue_required'])
      .where('tenant_id', '=', seed.tenantId)
      .where('id', '=', cumulative.id)
      .executeTakeFirstOrThrow();
    expect(flagged.status).toBe('cancelled');
    expect(flagged.reissue_required).toBe(true);

    // Reissue rebuilds from the surviving gift only.
    const successor = await controller.reissueReceipt(auth(), cumulative.id);
    expect(successor.amount_cents).toBe(10000);
    expect(successor.replaces_receipt_id).toBe(cumulative.id);
  });

  describe('replacing a yearly receipt that covers gifts to a candidate', () => {
    const paymentIntentId = 'pi_candidate_reissue';
    let cumulativeId: string;

    const setDistrict = async (district: string): Promise<void> => {
      await db
        .insertInto('settings')
        .values({
          tenant_id: seed.tenantId,
          key: 'receipts.electoral_district',
          value: JSON.stringify(district),
          createdby_id: seed.userId,
          updatedby_id: seed.userId,
        })
        .execute();
    };
    const districtOf = async (receiptId: string): Promise<string | undefined> => {
      const row = await db
        .selectFrom('donation_receipts')
        .select('issuer_snapshot')
        .where('tenant_id', '=', seed.tenantId)
        .where('id', '=', receiptId)
        .executeTakeFirstOrThrow();
      return row.issuer_snapshot.electoral_district;
    };

    beforeEach(async () => {
      await db
        .deleteFrom('settings')
        .where('tenant_id', '=', seed.tenantId)
        .where('key', 'like', 'receipts.%')
        .execute();
      await seedReceiptSettings(db, seed.tenantId, seed.userId, {
        'receipts.regime': 'political_bc',
        'receipts.agent_name': 'Financial Agent',
        'receipts.polling_day': '2026-10-17',
      });
      await db
        .updateTable('campaigns')
        .set({
          kind: 'election',
          jurisdiction: 'ca_provincial',
          office_region: 'BC',
          seat_name: 'Vancouver-Point Grey',
        })
        .where('id', '=', seed.campaignId)
        .execute();
      await insertDonation(db, seed, 10000);
      await insertDonation(db, seed, 5000, { stripe_payment_intent_id: paymentIntentId });
      const cumulative = await controller.issueCumulativeReceipt(auth(), seed.personId, torontoYear(new Date()), {});
      cumulativeId = cumulative.id;
      await new DonationsController().recordPartialRefund(seed.tenantId, seed.userId, {
        paymentIntentId,
        invoiceId: null,
        refundedCents: 2000,
      });
    });

    it('prints the campaign’s electoral district', async () => {
      expect(await districtOf(cumulativeId)).toBe('Vancouver-Point Grey');
      const successor = await controller.reissueReceipt(auth(), cumulativeId);
      expect(successor.amount_cents).toBe(13000);
      expect(await districtOf(successor.id)).toBe('Vancouver-Point Grey');
    });

    it('prefers the campaign’s district over the workspace setting', async () => {
      await setDistrict('Burnaby North');
      const successor = await controller.reissueReceipt(auth(), cumulativeId);
      expect(await districtOf(successor.id)).toBe('Vancouver-Point Grey');
    });

    it('is refused when the gifts went to campaigns in two different districts', async () => {
      const second = await db
        .insertInto('campaigns')
        .values({
          tenant_id: seed.tenantId,
          admin_id: seed.userId,
          name: 'Second candidate',
          kind: 'election',
          jurisdiction: 'ca_provincial',
          office_region: 'BC',
          seat_name: 'Burnaby North',
          createdby_id: seed.userId,
          updatedby_id: seed.userId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await db
        .updateTable('donations')
        .set({ campaign_id: second.id })
        .where('tenant_id', '=', seed.tenantId)
        .where('stripe_payment_intent_id', '=', paymentIntentId)
        .execute();
      await expect(controller.reissueReceipt(auth(), cumulativeId)).rejects.toThrow(/Missing: .*district/i);
    });

    it('is refused, and uses no number, when no district is known', async () => {
      await db.updateTable('campaigns').set({ seat_name: null }).where('id', '=', seed.campaignId).execute();
      await expect(controller.reissueReceipt(auth(), cumulativeId)).rejects.toThrow(/Missing: .*district/i);
      const receipts = await db
        .selectFrom('donation_receipts')
        .select(['id', 'reissue_required'])
        .where('tenant_id', '=', seed.tenantId)
        .execute();
      expect(receipts).toEqual([{ id: cumulativeId, reissue_required: true }]);
      const counter = await db
        .selectFrom('receipt_counters')
        .select('n')
        .where('tenant_id', '=', seed.tenantId)
        .where('kind', '=', 'official')
        .executeTakeFirstOrThrow();
      expect(Number(counter.n)).toBe(1);
    });
  });

  it('generateStatementForDonor is idempotent per donor-year and statements carry no serial', async () => {
    await insertDonation(db, seed, 10000);
    const year = torontoYear(new Date());

    const statement = await controller.generateStatementForDonor(seed.tenantId, seed.personId, year, seed.userId);
    expect(statement).not.toBeNull();
    expect(statement?.kind).toBe('statement');
    expect(statement?.serial).toBeNull();
    expect(statement?.receipt_number).toBeNull();

    const again = await controller.generateStatementForDonor(seed.tenantId, seed.personId, year, seed.userId);
    expect(again).toBeNull(); // unique live statement per donor-year

    const status = await controller.getReceiptSettingsStatus(seed.tenantId);
    expect(status.complete).toBe(true);
  });

  // ── Acknowledgements ────────────────────────────────────────────────────────

  /**
   * The point of the whole acknowledgement path: a workspace with NOTHING configured still thanks
   * its donors. This deletes every receipts.* setting first, which is the state a municipal campaign
   * or a United States committee is in permanently.
   */
  it('acknowledges a gift in a workspace with no receipting settings at all', async () => {
    await db.deleteFrom('settings').where('tenant_id', '=', seed.tenantId).where('key', 'like', 'receipts.%').execute();
    const donationId = await insertDonation(db, seed, 4200);

    const { receipt } = await controller.issueAcknowledgement(seed.tenantId, donationId, seed.userId);
    expect(receipt?.kind).toBe('acknowledgement');
    expect(receipt?.regime).toBeNull();
    expect(receipt?.receipt_number).toMatch(/^A-\d{4}-00001$/);
    expect(receipt?.amount_cents).toBe(4200);
    expect(receipt?.eligible_cents).toBe(4200);

    // The render+email job is written in the same transaction as the acknowledgement.
    const jobs = await db
      .selectFrom('background_jobs')
      .select('payload')
      .where('tenant_id', '=', seed.tenantId)
      .execute();
    expect(jobs.some((j: { payload: unknown }) => JSON.stringify(j.payload).includes('render-receipt-pdf'))).toBe(true);
  });

  /**
   * A receipt whose PDF never got produced must say so and be recoverable. Before the failure was
   * recorded on the receipt, a dead render job left the row looking identical to one still
   * rendering, so the download button stayed disabled forever with no way to act on it.
   */
  it('records a permanent render failure and clears it when the PDF is retried', async () => {
    const repo = new ReceiptsRepo();
    const donationId = await insertDonation(db, seed, 7700);
    const { receipt } = await controller.issueAcknowledgement(seed.tenantId, donationId, seed.userId);
    if (!receipt) throw new Error('expected an acknowledgement');

    await repo.markRenderFailed(seed.tenantId, receipt.id, 'connect ECONNREFUSED 127.0.0.1:10000');
    const failed = await repo.getReceiptById(seed.tenantId, receipt.id);
    expect(failed?.pdf_failed_at).not.toBeNull();
    expect(failed?.pdf_error).toContain('ECONNREFUSED');

    await db.deleteFrom('background_jobs').where('tenant_id', '=', seed.tenantId).execute();
    await controller.retryReceiptPdf(auth(), receipt.id);

    const retried = await repo.getReceiptById(seed.tenantId, receipt.id);
    expect(retried?.pdf_failed_at).toBeNull();
    expect(retried?.pdf_error).toBeNull();

    // The retry stores the document and deliberately does not email the donor.
    const jobs = await db
      .selectFrom('background_jobs')
      .select('payload')
      .where('tenant_id', '=', seed.tenantId)
      .execute();
    const payloads = jobs.map((j: { payload: unknown }) =>
      typeof j.payload === 'string' ? JSON.parse(j.payload) : j.payload,
    );
    const render = payloads.find((p: { type: string }) => p.type === 'render-receipt-pdf');
    expect(render).toBeDefined();
    expect(render.receipt_id).toBe(String(receipt.id));
    expect(render.email).toBe(false);
  });

  /** A job can also fail after the PDF was stored (the email step) — that is not a missing PDF. */
  it('does not mark a receipt as render-failed once its PDF exists', async () => {
    const repo = new ReceiptsRepo();
    const donationId = await insertDonation(db, seed, 3300);
    const { receipt } = await controller.issueAcknowledgement(seed.tenantId, donationId, seed.userId);
    if (!receipt) throw new Error('expected an acknowledgement');

    const file = await db
      .insertInto('files')
      .values({
        tenant_id: seed.tenantId,
        filename: 'receipt.pdf',
        mime_type: 'application/pdf',
        size_bytes: 10,
        storage_key: `receipts/${seed.tenantId}/test.pdf`,
        uploaded_by: seed.userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await repo.setFile(seed.tenantId, receipt.id, String(file.id));

    await repo.markRenderFailed(seed.tenantId, receipt.id, 'mail provider rejected the message');
    const row = await repo.getReceiptById(seed.tenantId, receipt.id);
    expect(row?.pdf_failed_at).toBeNull();

    await expect(controller.retryReceiptPdf(auth(), receipt.id)).rejects.toThrow(/already has a PDF/);
  });

  /** Issued once per gift; the job may run twice and must not produce two documents. */
  it('acknowledges a gift only once', async () => {
    const donationId = await insertDonation(db, seed, 1000);
    const first = await controller.issueAcknowledgement(seed.tenantId, donationId, seed.userId);
    const second = await controller.issueAcknowledgement(seed.tenantId, donationId, seed.userId);
    expect(second.receipt?.id).toBe(first.receipt?.id);
  });

  /** An acknowledgement needs no mailing address; a tax receipt for the same gift still does. */
  it('acknowledges a donor with no address on file, where a tax receipt is refused', async () => {
    // Both address sources stripped: the donation's own snapshot and the donor's household.
    const donationId = await insertDonation(db, seed, 9000, {
      street: null,
      city: null,
      state: null,
      zip: null,
      country: null,
    });
    await db
      .updateTable('households')
      .set({ street_num: null, street1: null, city: null })
      .where('id', '=', seed.householdId)
      .execute();

    const { receipt } = await controller.issueAcknowledgement(seed.tenantId, donationId, seed.userId);
    expect(receipt).not.toBeNull();
    expect(receipt?.donor_address_line1).toBeNull();
    await expect(controller.issueReceipt(auth(), donationId, {})).rejects.toThrow(/no mailing address/);
  });

  /**
   * Acknowledgement numbering must not disturb the official run — an auditor reconciling a year
   * expects the tax-receipt serials to be 1, 2, 3 with nothing missing between them.
   */
  it('numbers acknowledgements from a separate counter, leaving tax-receipt serials untouched', async () => {
    const d1 = await insertDonation(db, seed, 10000);
    const d2 = await insertDonation(db, seed, 20000);
    await controller.issueAcknowledgement(seed.tenantId, d1, seed.userId);
    await controller.issueAcknowledgement(seed.tenantId, d2, seed.userId);

    const r1 = await controller.issueReceipt(auth(), d1, {});
    const r2 = await controller.issueReceipt(auth(), d2, {});
    expect(r1.serial).toBe(1);
    expect(r2.serial).toBe(2);

    const counters = await db
      .selectFrom('receipt_counters')
      .select(['kind', 'n'])
      .where('tenant_id', '=', seed.tenantId)
      .orderBy('kind', 'asc')
      .execute();
    expect(counters).toEqual([
      { kind: 'acknowledgement', n: 2 },
      { kind: 'official', n: 2 },
    ]);
  });

  it.each([
    ['is issued', 2],
    ['fails', 1],
  ])('a receipt made while another %s waits for it and takes number %d', async (outcome, expected) => {
    const receipts = new ReceiptsRepo();
    const take = (trx: any): Promise<number> => receipts.nextSerial(trx, seed.tenantId, 2024, 'official');
    let second: Promise<number> | undefined;
    const first = db.transaction().execute(async (trx: any) => {
      expect(await take(trx)).toBe(1);
      const waiting = Promise.withResolvers<number>();
      second = db.transaction().execute(async (other: any) => {
        const { rows } = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(other);
        waiting.resolve(Number(rows[0]?.pid));
        return take(other);
      });
      const pid = await waiting.promise;
      await vi.waitFor(async () => {
        const { rows } = await sql`SELECT 1 FROM pg_locks WHERE pid = ${pid} AND NOT granted`.execute(db);
        expect(rows).toHaveLength(1);
      });
      if (outcome === 'fails') throw new Error('the first receipt was not made');
    });
    await (outcome === 'fails' ? expect(first).rejects.toThrow('was not made') : first);
    expect(await second).toBe(expected);
  });

  /**
   * The backfill's two requirements: it finds the gifts nothing has acknowledged, and it does not
   * mail anyone. A donor receiving a receipt for a gift from four months ago would be worse than
   * the gap being filled, so the stored render job must carry email:false.
   */
  it('backfills an old gift without emailing the donor', async () => {
    const donationId = await insertDonation(db, seed, 7700);
    const repo = new ReceiptsRepo();

    const pending = await repo.listUnacknowledgedDonations(seed.tenantId, null, 100);
    expect(pending.map((g) => String(g.id))).toEqual([donationId]);

    const { receipt } = await controller.issueAcknowledgement(seed.tenantId, donationId, seed.userId, {
      email: false,
    });
    expect(receipt).not.toBeNull();

    const jobs = await db
      .selectFrom('background_jobs')
      .select('payload')
      .where('tenant_id', '=', seed.tenantId)
      .execute();
    const renderJobs = jobs
      .map((j: { payload: unknown }) => j.payload as { type?: string; email?: boolean })
      .filter((p) => p.type === 'render-receipt-pdf');
    expect(renderJobs).toHaveLength(1);
    expect(renderJobs[0].email).toBe(false);

    // Acknowledged now, so a second sweep has nothing left to do.
    expect(await repo.listUnacknowledgedDonations(seed.tenantId, null, 100)).toHaveLength(0);
  });

  /** A gift that already carries an acknowledgement is still un-receipted for tax purposes. */
  it('does not let an acknowledgement count as tax-receipt coverage', async () => {
    const donationId = await insertDonation(db, seed, 12000);
    await controller.issueAcknowledgement(seed.tenantId, donationId, seed.userId);

    const cumulative = await controller.issueCumulativeReceipt(auth(), seed.personId, torontoYear(new Date()), {});
    expect(cumulative.amount_cents).toBe(12000);
  });

  it('cancels the acknowledgement when the gift is refunded', async () => {
    const paymentIntentId = `pi_ack_${seed.tenantId}`;
    const donationId = await insertDonation(db, seed, 3000, { stripe_payment_intent_id: paymentIntentId });
    const { receipt } = await controller.issueAcknowledgement(seed.tenantId, donationId, seed.userId);

    await new DonationsController().reverseDonation(seed.tenantId, seed.userId, {
      paymentIntentId,
      invoiceId: null,
      status: 'refunded',
    });
    const after = await db
      .selectFrom('donation_receipts')
      .select(['status', 'cancelled_reason', 'reissue_required'])
      .where('tenant_id', '=', seed.tenantId)
      .where('id', '=', receipt?.id)
      .executeTakeFirstOrThrow();
    expect(after.status).toBe('cancelled');
    expect(after.reissue_required).toBe(false);
    expect(after.cancelled_reason).toContain('refunded');
  });

  // ── Year-end run ────────────────────────────────────────────────────────────

  /**
   * The per-donor choice the year-end batch makes. Both donors are in one fully configured
   * workspace; only the second lacks a mailing address, and only that one falls back to a summary.
   * A workspace-level decision would give them both the same document, which is the bug this guards.
   */
  it('gives an addressed donor a tax receipt and an unaddressed one a summary, in the same run', async () => {
    const year = torontoYear(new Date());
    await insertDonation(db, seed, 15000);

    // persons.household_id is NOT NULL, so "no address" means a household with no street or city.
    const otherHouseholdId = rand();
    const otherPersonId = rand();
    await db
      .insertInto('households')
      .values({
        id: otherHouseholdId,
        tenant_id: seed.tenantId,
        campaign_id: seed.campaignId,
        createdby_id: seed.userId,
        updatedby_id: seed.userId,
      })
      .execute();
    await db
      .insertInto('persons')
      .values({
        id: otherPersonId,
        tenant_id: seed.tenantId,
        campaign_id: seed.campaignId,
        household_id: otherHouseholdId,
        first_name: 'Nomail',
        last_name: 'Address',
        email: 'nomail@example.com',
        createdby_id: seed.userId,
        updatedby_id: seed.userId,
      })
      .execute();
    await db
      .insertInto('donations')
      .values({
        tenant_id: seed.tenantId,
        campaign_id: seed.campaignId,
        person_id: otherPersonId,
        amount: 2500,
        status: 'succeeded',
        method: 'cash',
        first_name: 'Nomail',
        last_name: 'Address',
        email: 'nomail@example.com',
      })
      .execute();

    const issuance = await controller.cumulativeIssuanceSettings(seed.tenantId);
    expect(issuance).not.toBeNull();

    const addressed = await controller.generateYearEndDocumentForDonor(
      seed.tenantId,
      seed.personId,
      year,
      seed.userId,
      issuance,
    );
    const unaddressed = await controller.generateYearEndDocumentForDonor(
      seed.tenantId,
      otherPersonId,
      year,
      seed.userId,
      issuance,
    );

    expect(addressed?.kind).toBe('cumulative');
    expect(addressed?.receipt_number).toMatch(/^T-\d{4}-\d{5}$/);
    expect(unaddressed?.kind).toBe('statement');
    expect(unaddressed?.serial).toBeNull();
  });

  /** money2-1: an existing contact's household is never filled in from a gift, so it is often blank. */
  describe('the address on a year-end receipt', () => {
    const year = torontoYear(new Date());
    const yearEndDocument = async () =>
      controller.generateYearEndDocumentForDonor(
        seed.tenantId,
        seed.personId,
        year,
        seed.userId,
        await controller.cumulativeIssuanceSettings(seed.tenantId),
      );
    const blankHousehold = () =>
      db
        .updateTable('households')
        .set({ street_num: null, street1: null, city: null, state: null, zip: null, country: null })
        .where('tenant_id', '=', seed.tenantId)
        .where('id', '=', seed.householdId)
        .execute();

    it('comes from the newest covered gift that has one when the household has none', async () => {
      await blankHousehold();
      const [jan, feb, mar] = [0, 1, 2].map((month) => new Date(Date.UTC(year - 1, month, 15, 17)));
      await insertDonation(db, seed, 10000, { street: '1 Old Rd', created_at: jan });
      await insertDonation(db, seed, 10000, { street: '9 Gift St', state: 'QC', zip: 'H1A 0A1', created_at: feb });
      await insertDonation(db, seed, 10000, { street: null, city: null, created_at: mar });

      const doc = await controller.generateYearEndDocumentForDonor(
        seed.tenantId,
        seed.personId,
        year - 1,
        seed.userId,
        await controller.cumulativeIssuanceSettings(seed.tenantId),
      );
      expect(doc).toMatchObject({
        kind: 'cumulative',
        amount_cents: 30000,
        donor_address_line1: '9 Gift St',
        donor_city: 'Ottawa',
        donor_province: 'QC',
        donor_postal_code: 'H1A 0A1',
      });
      expect(doc?.receipt_number).toMatch(/^T-\d{4}-\d{5}$/);

      const successor = await controller.reissueReceipt(auth(), String(doc?.id), 'Name corrected');
      expect(successor).toMatchObject({ kind: 'cumulative', donor_address_line1: '9 Gift St' });
    });

    it('comes from the household when both have one, so a corrected address is used', async () => {
      await insertDonation(db, seed, 10000, { street: '1 Old Rd', city: 'Toronto' });
      const doc = await yearEndDocument();
      expect(doc).toMatchObject({ kind: 'cumulative', donor_address_line1: '12 Maple Ave', donor_city: 'Ottawa' });

      await db
        .updateTable('households')
        .set({ street1: 'Birch Ave' })
        .where('tenant_id', '=', seed.tenantId)
        .where('id', '=', seed.householdId)
        .execute();
      const successor = await controller.reissueReceipt(auth(), String(doc?.id), 'Donor moved');
      expect(successor.donor_address_line1).toBe('12 Birch Ave');
    });

    it('is not taken from a gift the receipt does not cover', async () => {
      await blankHousehold();
      await db.deleteFrom('settings').where('tenant_id', '=', seed.tenantId).execute();
      await seedReceiptSettings(db, seed.tenantId, seed.userId, {
        'receipts.regime': 'political_on',
        'receipts.agent_name': 'Pat Agent',
        'receipts.electoral_district': 'Ottawa Centre',
      });
      await insertDonation(db, seed, 5000, { street: null, city: null });
      await insertDonation(db, { ...seed, campaignId: await insertElectionCampaign() }, 5000);

      expect(await controller.cumulativeIssuanceSettings(seed.tenantId)).not.toBeNull();
      await expect(controller.issueCumulativeReceipt(auth(), seed.personId, year, {})).rejects.toThrow(
        /no mailing address/,
      );
    });
  });

  describe('the giving summary', () => {
    const year = torontoYear(new Date());
    const summary = () =>
      controller.generateYearEndDocumentForDonor(seed.tenantId, seed.personId, year, seed.userId, null);
    const liveAmounts = async (): Promise<number[]> => {
      const rows = await db
        .selectFrom('donation_receipts')
        .select('amount_cents')
        .where('tenant_id', '=', seed.tenantId)
        .where('kind', '=', 'statement')
        .where('status', '=', 'issued')
        .execute();
      return rows.map((row: { amount_cents: number }) => Number(row.amount_cents));
    };
    /** Runs `change` after the gifts are read and before the summary is stored, `times` times. */
    const whileWriting = (change: () => Promise<unknown>, times = 1) => {
      const original = ReceiptLookupsService.prototype.resolveOrgName;
      const spy = vi.spyOn(ReceiptLookupsService.prototype, 'resolveOrgName');
      for (let i = 0; i < times; i++) {
        spy.mockImplementationOnce(async function (this: ReceiptLookupsService, ...args: Parameters<typeof original>) {
          await change();
          return original.apply(this, args);
        });
      }
    };
    const refund = (paymentIntentId: string) =>
      new DonationsController().reverseDonation(seed.tenantId, seed.userId, {
        paymentIntentId,
        invoiceId: null,
        status: 'refunded',
      });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    // S2:MONEY-7
    it('prints the current household address, not the one given with the first gift', async () => {
      await insertDonation(db, seed, 5000, { street: '1 Old Rd', city: 'Toronto' });
      expect(await summary()).toMatchObject({
        kind: 'statement',
        donor_address_line1: '12 Maple Ave',
        donor_city: 'Ottawa',
      });
    });

    it('prints the address of the newest gift that has one when the household has none', async () => {
      await db
        .updateTable('households')
        .set({ street_num: null, street1: null, city: null })
        .where('tenant_id', '=', seed.tenantId)
        .where('id', '=', seed.householdId)
        .execute();
      const [first, second] = [2, 1].map((minutes) => new Date(Date.now() - minutes * 60_000));
      await insertDonation(db, seed, 5000, { street: '1 Old Rd', created_at: first });
      await insertDonation(db, seed, 5000, { street: '9 Gift St', created_at: second });
      expect((await summary())?.donor_address_line1).toBe('9 Gift St');
    });

    it('is still sent to the address on the gift when the donor’s record has no email', async () => {
      await db
        .updateTable('persons')
        .set({ email: null })
        .where('tenant_id', '=', seed.tenantId)
        .where('id', '=', seed.personId)
        .execute();
      await insertDonation(db, seed, 5000, { email: 'given-with-gift@example.com' });
      expect((await summary())?.donor_email).toBe('given-with-gift@example.com');
    });

    // S2:MONEY-2, D3:money-3
    it('leaves out a gift that was refunded while the summary was being written', async () => {
      const paymentIntentId = `pi_during_${seed.tenantId}`;
      await insertDonation(db, seed, 10000);
      await insertDonation(db, seed, 5000, { stripe_payment_intent_id: paymentIntentId });
      whileWriting(() => refund(paymentIntentId));

      expect((await summary())?.amount_cents).toBe(10000);
      expect(await liveAmounts()).toEqual([10000]);
    });

    it('is not written when the only gift was refunded in the meantime', async () => {
      const paymentIntentId = `pi_only_${seed.tenantId}`;
      await insertDonation(db, seed, 5000, { stripe_payment_intent_id: paymentIntentId });
      whileWriting(() => refund(paymentIntentId));

      expect(await summary()).toBeNull();
      expect(await liveAmounts()).toEqual([]);
    });

    it('gives up, and writes nothing, when the gifts change on every try', async () => {
      const paymentIntentId = `pi_again_${seed.tenantId}`;
      await insertDonation(db, seed, 5000, { stripe_payment_intent_id: paymentIntentId });
      let refundedCents = 0;
      whileWriting(() => {
        refundedCents += 100;
        return new DonationsController().recordPartialRefund(seed.tenantId, seed.userId, {
          paymentIntentId,
          invoiceId: null,
          refundedCents,
        });
      }, 3);

      await expect(summary()).rejects.toThrow('refunded a moment ago');
      expect(await liveAmounts()).toEqual([]);
      // The next run reads the gift as it stands then.
      expect((await summary())?.amount_cents).toBe(4700);
    });
  });

  async function insertElectionCampaign(): Promise<string> {
    const id = rand();
    await db
      .insertInto('campaigns')
      .values({
        id,
        tenant_id: seed.tenantId,
        admin_id: seed.userId,
        name: 'By-election',
        kind: 'election',
        createdby_id: seed.userId,
        updatedby_id: seed.userId,
      })
      .execute();
    return id;
  }

  /** money2-8: the acknowledgement must not promise a tax receipt this workspace will not issue. */
  it.each([
    ['political_on', 'office', true],
    ['political_on', 'election', false],
    ['cra_charity', 'election', true],
    ['political_qc', 'office', false],
  ] as const)(
    'under %s, an acknowledgement for a gift to an %s campaign promises a tax receipt: %s',
    async (regime, kind, expected) => {
      await db
        .updateTable('settings')
        .set({ value: JSON.stringify(regime) })
        .where('tenant_id', '=', seed.tenantId)
        .where('key', '=', 'receipts.regime')
        .execute();
      const campaignId = kind === 'election' ? await insertElectionCampaign() : seed.campaignId;
      const donationId = await insertDonation(db, { ...seed, campaignId }, 5000);
      const { receipt } = await controller.issueAcknowledgement(seed.tenantId, donationId, seed.userId);
      if (!receipt) throw new Error('The gift was not acknowledged');

      vi.mocked(buildAcknowledgementPdf).mockClear();
      await controller.buildPdfForAcknowledgement(seed.tenantId, receipt);
      expect(vi.mocked(buildAcknowledgementPdf).mock.calls[0]?.[0].taxReceiptExpected).toBe(expected);
    },
  );

  /** No regime configured is a normal state, and those donors must still get their summary. */
  it('sends summaries from a workspace with no receipting regime', async () => {
    await db.deleteFrom('settings').where('tenant_id', '=', seed.tenantId).where('key', 'like', 'receipts.%').execute();
    await insertDonation(db, seed, 6000);
    const year = torontoYear(new Date());

    expect(await controller.cumulativeIssuanceSettings(seed.tenantId)).toBeNull();
    const doc = await controller.generateYearEndDocumentForDonor(seed.tenantId, seed.personId, year, seed.userId, null);
    expect(doc?.kind).toBe('statement');
    expect(doc?.regime).toBeNull();
  });

  /** A receipt is a retained record that names its gifts, so what may be deleted depends on it. */
  describe('deleting a gift', () => {
    const donations = new DonationsController();
    const giftIds = async (): Promise<string[]> =>
      (
        await db.selectFrom('donations').select('id').where('tenant_id', '=', seed.tenantId).orderBy('id').execute()
      ).map((row: { id: string }) => String(row.id));
    const receiptRow = (id: string) =>
      db
        .selectFrom('donation_receipts')
        .select(['status', 'cancelled_reason', 'cancelled_by'])
        .where('tenant_id', '=', seed.tenantId)
        .where('id', '=', id)
        .executeTakeFirstOrThrow();
    const coveredGifts = async (receiptId: string): Promise<string[]> =>
      (
        await db
          .selectFrom('donation_receipt_items')
          .select('donation_id')
          .where('tenant_id', '=', seed.tenantId)
          .where('receipt_id', '=', receiptId)
          .execute()
      ).map((row: { donation_id: string }) => String(row.donation_id));
    const acknowledged = async (amountCents: number): Promise<{ giftId: string; receiptId: string }> => {
      const giftId = await insertDonation(db, seed, amountCents);
      const { receipt } = await controller.issueAcknowledgement(seed.tenantId, giftId, seed.userId, { email: false });
      return { giftId, receiptId: String(receipt?.id) };
    };

    it.each([
      ['one gift', (id: string) => donations.delete(seed.tenantId, id, seed.userId)],
      ['a selection', (id: string) => donations.deleteMany(seed.tenantId, [id], seed.userId)],
    ])('removes %s and cancels its acknowledgement, and no other', async (_name, remove) => {
      const gone = await acknowledged(1000);
      const kept = await acknowledged(2000);

      await remove(gone.giftId);

      expect(await giftIds()).toEqual([kept.giftId]);
      expect(await receiptRow(gone.receiptId)).toEqual({
        status: 'cancelled',
        cancelled_reason: 'Donation deleted',
        cancelled_by: seed.userId,
      });
      expect((await receiptRow(kept.receiptId)).status).toBe('issued');
      expect(await coveredGifts(kept.receiptId)).toEqual([kept.giftId]);
    });

    it('is refused while a tax receipt names the gift, also after that receipt was cancelled', async () => {
      const giftId = await insertDonation(db, seed, 10000);
      const taxReceipt = await controller.issueReceipt(auth(), giftId, {});

      await expect(donations.delete(seed.tenantId, giftId, seed.userId)).rejects.toThrow(/must be retained/);
      await controller.cancelReceipt(auth(), taxReceipt.id, 'Wrong address');
      await expect(donations.delete(seed.tenantId, giftId, seed.userId)).rejects.toThrow(/must be retained/);

      expect(await giftIds()).toEqual([giftId]);
      expect(await coveredGifts(taxReceipt.id)).toEqual([giftId]);
    });

    it('refuses the whole selection when one of its gifts is on a tax receipt', async () => {
      const free = await acknowledged(1000);
      const receipted = await insertDonation(db, seed, 10000);
      await controller.issueReceipt(auth(), receipted, {});

      await expect(donations.deleteMany(seed.tenantId, [free.giftId, receipted], seed.userId)).rejects.toThrow(
        /must be retained/,
      );

      expect(await giftIds()).toEqual([free.giftId, receipted]);
      expect((await receiptRow(free.receiptId)).status).toBe('issued');
    });
  });

  describe('starting a year-end run', () => {
    const lastYear = torontoYear(new Date()) - 1;
    const runs = () => controller.listStatementRuns(seed.tenantId);
    const jobs = async (): Promise<Record<string, unknown>[]> =>
      (await db.selectFrom('background_jobs').select('payload').where('tenant_id', '=', seed.tenantId).execute()).map(
        (row: { payload: Record<string, unknown> }) => row.payload,
      );
    const giveIn = (year: number, personId = seed.personId) =>
      insertDonation(db, { ...seed, personId }, 5000, { created_at: new Date(`${year}-06-15T16:00:00Z`) });

    it('records one run for the donors of that year and queues its job', async () => {
      await giveIn(lastYear);
      await giveIn(lastYear);
      await giveIn(lastYear - 1);

      const { runId } = await controller.runYearEndStatements(auth(), lastYear);

      expect(await controller.getStatementRun(seed.tenantId, runId)).toMatchObject({ id: runId, status: 'running' });
      await expect(controller.getStatementRun('1', runId)).rejects.toThrow(/couldn’t find that statement run/);
      expect(await runs()).toMatchObject([
        { id: runId, year: lastYear, status: 'running', donors_total: 1, requested_by: seed.userId },
      ]);
      expect(await jobs()).toEqual([
        {
          type: 'run-year-end-statements',
          tenant_id: seed.tenantId,
          run_id: runId,
          user_id: seed.userId,
          year: lastYear,
        },
      ]);
    });

    it('is refused while a run of the same year is going, and allowed for another year', async () => {
      await giveIn(lastYear);
      await giveIn(lastYear - 1);
      await controller.runYearEndStatements(auth(), lastYear);

      await expect(controller.runYearEndStatements(auth(), lastYear)).rejects.toThrow(/already in progress/);
      expect(await jobs()).toHaveLength(1);

      await controller.runYearEndStatements(auth(), lastYear - 1);
      expect(await runs()).toHaveLength(2);
    });

    it('is refused for a year in which nobody gave, and records nothing', async () => {
      await giveIn(lastYear - 1);
      await expect(controller.runYearEndStatements(auth(), lastYear)).rejects.toThrow(
        /No donors with successful gifts/,
      );
      expect(await runs()).toEqual([]);
      expect(await jobs()).toEqual([]);
    });

    it('records no run when its job cannot be queued', async () => {
      await giveIn(lastYear);
      vi.spyOn(DonationRelatedRepo.prototype, 'insertPendingJob').mockRejectedValueOnce(new Error('queue down'));
      await expect(controller.runYearEndStatements(auth(), lastYear)).rejects.toThrow('queue down');
      expect(await runs()).toEqual([]);
    });
  });

  it('lists the documents of one gift, whatever kind they are, and none of another gift', async () => {
    const giftId = await insertDonation(db, seed, 10000);
    const otherId = await insertDonation(db, seed, 5000);
    const acknowledgement = await controller.issueAcknowledgement(seed.tenantId, giftId, seed.userId, { email: false });
    const taxReceipt = await controller.issueReceipt(auth(), giftId, {});
    await controller.issueReceipt(auth(), otherId, {});

    const listed = await controller.listReceipts(seed.tenantId, { donationId: giftId });
    expect(listed.map((row) => String(row.id)).sort()).toEqual(
      [String(acknowledgement.receipt?.id), String(taxReceipt.id)].sort(),
    );
  });

  describe('the sample receipt on the settings page', () => {
    const setRegime = async (regime: string | undefined): Promise<void> => {
      await db
        .deleteFrom('settings')
        .where('tenant_id', '=', seed.tenantId)
        .where('key', 'like', 'receipts.%')
        .execute();
      await seedReceiptSettings(db, seed.tenantId, seed.userId, { 'receipts.regime': regime });
    };

    it('needs a set of rules, and is not made where the authority prints the receipts itself', async () => {
      await setRegime(undefined);
      await expect(controller.previewReceipt(seed.tenantId)).rejects.toThrow(/Choose a type of tax receipt first/);
      await setRegime('political_qc');
      await expect(controller.previewReceipt(seed.tenantId)).rejects.toThrow(/Élections Québec/);
    });

    it('uses no number and leaves no receipt behind', async () => {
      const { pdfBase64 } = await controller.previewReceipt(seed.tenantId);
      expect(Buffer.from(pdfBase64, 'base64').subarray(0, 5).toString()).toBe('%PDF-');
      expect(await controller.listReceipts(seed.tenantId, {})).toEqual([]);
      const real = await controller.issueReceipt(auth(), await insertDonation(db, seed, 1000), {});
      expect(real.serial).toBe(1);
    });
  });

  it('prints the signature image that belongs to the workspace, and never one of another workspace', async () => {
    const download = vi.spyOn(StorageService.prototype, 'download').mockResolvedValue(Buffer.from('signature'));
    const file = await db
      .insertInto('files')
      .values({
        tenant_id: seed.tenantId,
        uploaded_by: seed.userId,
        filename: 'signature.png',
        storage_key: `${seed.tenantId}/signature.png`,
        mime_type: 'image/png',
        size_bytes: 9,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const other = await createSeed(db);
    try {
      expect(await controller.loadSignatureImage(other.tenantId, String(file.id))).toBeNull();
      expect(download).not.toHaveBeenCalled();
      expect(await controller.loadSignatureImage(seed.tenantId, String(file.id))).toEqual(Buffer.from('signature'));
      expect(download).toHaveBeenCalledExactlyOnceWith(`${seed.tenantId}/signature.png`);
    } finally {
      download.mockRestore();
      await cleanTenant(db, other.tenantId);
    }
  });
});
