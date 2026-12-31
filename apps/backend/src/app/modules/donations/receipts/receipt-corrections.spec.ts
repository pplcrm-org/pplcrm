import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  handleIssueDonationAcknowledgement,
  handleRenderReceiptPdf,
  handleRunYearEndStatements,
  renderAndDeliverReceipt,
} from '../../../jobs/handlers/receipts.handlers';
import { BaseRepository } from '../../../lib/base.repo';
import { TransactionalEmailService } from '../../../lib/mail/transactional-mail.service';
import { buildReceiptPdf } from '../../../lib/pdf/receipt-pdf';
import { StorageService } from '../../../lib/storage.service';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../../../lib/test-utils/exclusive-db-lock';
import { DonationReceiptsController } from './controller';
import { ReceiptsRepo } from '../repositories/receipts.repo';

vi.mock('../../../lib/pdf/receipt-pdf', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/pdf/receipt-pdf')>();
  return { ...actual, buildReceiptPdf: vi.fn(actual.buildReceiptPdf) };
});

// Issues and reissues numbered receipts with committed transactions.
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
    'notifications',
    'donation_receipt_items',
    'donation_receipts',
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

/** CRA-complete receipts.* settings; individual tests unset/override keys to exercise guards. */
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

  await db.insertInto('tenants').values({ id: tenantId, name: 'Receipt Corrections Test Tenant' }).execute();
  await db
    .insertInto('authusers')
    .values({
      id: userId,
      tenant_id: tenantId,
      email: `receipt-corrections-${userId}@example.com`,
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

/**
 * What a corrected document says: a replacement prints the donor's corrected address, a cancelled
 * document downloads as cancelled, and a donor without a name is not silently left out of a year.
 */
describe('receipt corrections', () => {
  const controller = new DonationReceiptsController();
  const db = (BaseRepository as any)._db;
  let seed: Awaited<ReturnType<typeof createSeed>>;
  const auth = () => ({ tenant_id: seed.tenantId, user_id: seed.userId });
  const stored = new Map<string, Buffer>();

  beforeEach(async () => {
    stored.clear();
    vi.mocked(buildReceiptPdf).mockClear();
    vi.spyOn(StorageService.prototype, 'upload').mockImplementation((async (key: string, body: Buffer) => {
      stored.set(key, body);
    }) as never);
    vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined as never);
    seed = await createSeed(db);
    await seedReceiptSettings(db, seed.tenantId, seed.userId, { 'receipts.signature_file_id': undefined });
  });

  afterEach(async () => {
    vi.mocked(StorageService.prototype.upload).mockRestore();
    vi.mocked(TransactionalEmailService.prototype.sendMail).mockRestore();
    await cleanTenant(db, seed.tenantId);
  });

  const correctHousehold = () =>
    db
      .updateTable('households')
      .set({ street_num: '21', street1: 'Elm St' })
      .where('tenant_id', '=', seed.tenantId)
      .where('id', '=', seed.householdId)
      .execute();

  describe('cancel and replace after the address was corrected', () => {
    it('control: a gift with no address of its own takes the corrected household address', async () => {
      const donationId = await insertDonation(db, seed, 10000, { street: null, city: null });
      const first = await controller.issueReceipt(auth(), donationId, {});
      expect(first.donor_address_line1).toBe('12 Maple Ave');
      await correctHousehold();
      const second = await controller.reissueReceipt(auth(), String(first.id), 'Wrong donor address');
      expect(second.donor_address_line1).toBe('21 Elm St');
    });

    it('prints the corrected address on the replacement of a gift that stored its own address', async () => {
      const donationId = await insertDonation(db, seed, 10000);
      const first = await controller.issueReceipt(auth(), donationId, {});
      expect(first.donor_address_line1).toBe('12 Maple Ave');
      await correctHousehold();
      const second = await controller.reissueReceipt(auth(), String(first.id), 'Wrong donor address');
      expect(second.replaces_receipt_id).toBe(String(first.id));
      expect(second.donor_address_line1).toBe('21 Elm St');
    });

    it('prints the corrected address on a receipt issued after the first one was cancelled', async () => {
      const donationId = await insertDonation(db, seed, 10000);
      const first = await controller.issueReceipt(auth(), donationId, {});
      await controller.cancelReceipt(auth(), String(first.id), 'Wrong donor address');
      await correctHousehold();
      const second = await controller.issueReceipt(auth(), donationId, {});
      expect(second.donor_address_line1).toBe('21 Elm St');
    });

    it('prints the corrected address on the replacement of a donation receipt', async () => {
      const donationId = await insertDonation(db, seed, 10000);
      const { receipt } = await controller.issueAcknowledgement(seed.tenantId, donationId, seed.userId);
      expect(receipt?.donor_address_line1).toBe('12 Maple Ave');
      await db
        .transaction()
        .execute((trx: any) => controller.cancelReceiptsForPartialRefund(trx, seed.tenantId, seed.userId, donationId));
      await correctHousehold();
      const second = await controller.reissueReceipt(auth(), String(receipt?.id));
      expect(second.donor_address_line1).toBe('21 Elm St');
    });

    it('prints the address of the gift on a first receipt', async () => {
      const donationId = await insertDonation(db, seed, 10000);
      await correctHousehold();
      const first = await controller.issueReceipt(auth(), donationId, {});
      expect(first.donor_address_line1).toBe('12 Maple Ave');
    });

    it('keeps the address and the email of the gift when the donor record has neither', async () => {
      const donationId = await insertDonation(db, seed, 10000, { email: 'gift@example.com' });
      const first = await controller.issueReceipt(auth(), donationId, {});
      await db
        .updateTable('households')
        .set({ street_num: null, street1: null, city: null })
        .where('tenant_id', '=', seed.tenantId)
        .execute();
      await db.updateTable('persons').set({ email: null }).where('tenant_id', '=', seed.tenantId).execute();
      const second = await controller.reissueReceipt(auth(), String(first.id), 'Name misspelled');
      expect(second).toMatchObject({ donor_address_line1: '12 Maple Ave', donor_email: 'gift@example.com' });
    });

    it('keeps the email of the gift when the household has the address and the donor record has no email', async () => {
      const donationId = await insertDonation(db, seed, 10000, { email: 'gift@example.com' });
      const first = await controller.issueReceipt(auth(), donationId, {});
      await correctHousehold();
      await db.updateTable('persons').set({ email: null }).where('tenant_id', '=', seed.tenantId).execute();
      const second = await controller.reissueReceipt(auth(), String(first.id), 'Wrong donor address');
      expect(second).toMatchObject({ donor_address_line1: '21 Elm St', donor_email: 'gift@example.com' });
    });

    it('says that the name is missing when a receipt is replaced for a donor without one', async () => {
      const donationId = await insertDonation(db, seed, 10000);
      const first = await controller.issueReceipt(auth(), donationId, {});
      await db
        .updateTable('persons')
        .set({ first_name: null, last_name: null })
        .where('tenant_id', '=', seed.tenantId)
        .execute();
      await expect(controller.reissueReceipt(auth(), String(first.id), 'Wrong donor address')).rejects.toThrow(
        /no name on file/,
      );
    });
  });

  describe('the PDF staff download for a cancelled receipt', () => {
    /** What /api/files/download/:id would stream for this receipt, and whether it was drawn as cancelled. */
    const download = async (receiptId: string) => {
      const row = await db
        .selectFrom('donation_receipts')
        .innerJoin('files', 'files.id', 'donation_receipts.file_id')
        .select(['donation_receipts.status', 'files.storage_key'])
        .where('donation_receipts.tenant_id', '=', seed.tenantId)
        .where('donation_receipts.id', '=', receiptId)
        .executeTakeFirstOrThrow();
      const pdf = stored.get(row.storage_key);
      const drawings = vi.mocked(buildReceiptPdf).mock;
      const drawn = await Promise.all(drawings.results.map((result) => result.value));
      const drawnFrom = pdf && drawings.calls[drawn.indexOf(pdf)]?.[0];
      if (!drawnFrom) throw new Error('no stored PDF for the receipt');
      return { status: row.status, cancelledReason: drawnFrom.cancelled?.reason ?? null };
    };
    const deliver = (receiptId: string) =>
      renderAndDeliverReceipt(db, seed.tenantId, receiptId, { email: false, userId: seed.userId });

    it('control: a receipt cancelled before its first PDF is drawn as cancelled', async () => {
      const donationId = await insertDonation(db, seed, 10000);
      const receipt = await controller.issueReceipt(auth(), donationId, {});
      await controller.cancelReceipt(auth(), String(receipt.id), 'Wrong amount');
      await deliver(String(receipt.id));
      expect(await download(String(receipt.id))).toEqual({ status: 'cancelled', cancelledReason: 'Wrong amount' });
    });

    /** Runs the render jobs that are queued, as the worker does. */
    const runRenderJobs = async () => {
      const queued = await db
        .selectFrom('background_jobs')
        .select(['id', 'payload'])
        .where('tenant_id', '=', seed.tenantId)
        .orderBy('id')
        .execute();
      await db.deleteFrom('background_jobs').where('tenant_id', '=', seed.tenantId).execute();
      for (const job of queued) {
        if (job.payload.type === 'render-receipt-pdf') await handleRenderReceiptPdf(job.payload, db);
      }
    };

    it('is marked cancelled when the PDF was stored before the cancellation, and nobody is emailed', async () => {
      const donationId = await insertDonation(db, seed, 10000);
      const receipt = await controller.issueReceipt(auth(), donationId, {});
      await runRenderJobs();
      const before = await new ReceiptsRepo().getReceiptById(seed.tenantId, String(receipt.id));
      expect(before?.file_id).toBeTruthy();
      vi.mocked(TransactionalEmailService.prototype.sendMail).mockClear();

      await controller.cancelReceipt(auth(), String(receipt.id), 'Wrong amount');
      await runRenderJobs();

      expect(await download(String(receipt.id))).toEqual({ status: 'cancelled', cancelledReason: 'Wrong amount' });
      // A new file id, because a browser may still hold the first PDF under the old one.
      const after = await new ReceiptsRepo().getReceiptById(seed.tenantId, String(receipt.id));
      expect(after?.file_id).not.toBe(before?.file_id);
      expect(TransactionalEmailService.prototype.sendMail).not.toHaveBeenCalled();
    });

    it.each([
      [
        'staff cancel it',
        (receiptId: string) => controller.cancelReceipt(auth(), receiptId, 'Wrong amount'),
        'Wrong amount',
      ],
      [
        'the gift is refunded',
        (_receiptId: string, donationId: string) =>
          db
            .transaction()
            .execute((trx: any) =>
              controller.cancelReceiptsForReversedDonation(trx, seed.tenantId, seed.userId, donationId, 'refunded'),
            ),
        'Donation refunded',
      ],
    ] as const)('is not emailed when %s before the first email, and is still stored', async (_when, cancel, reason) => {
      const cancelledGift = await insertDonation(db, seed, 10000);
      const cancelled = await controller.issueReceipt(auth(), cancelledGift, {});
      const valid = await controller.issueReceipt(auth(), await insertDonation(db, seed, 2500), {});
      await cancel(String(cancelled.id), cancelledGift);

      await runRenderJobs();

      const attached = vi
        .mocked(TransactionalEmailService.prototype.sendMail)
        .mock.calls.flatMap(([mail]) => mail.attachments?.map((file) => file.name));
      expect(attached).toEqual([`Receipt-${valid.receipt_number}.pdf`]);
      const repo = new ReceiptsRepo();
      expect((await repo.getReceiptById(seed.tenantId, String(cancelled.id)))?.emailed_at).toBeNull();
      expect((await repo.getReceiptById(seed.tenantId, String(valid.id)))?.emailed_at).toBeInstanceOf(Date);
      expect(await download(String(cancelled.id))).toEqual({ status: 'cancelled', cancelledReason: reason });
    });

    it('is marked cancelled for the receipt that a replacement cancels', async () => {
      const donationId = await insertDonation(db, seed, 10000);
      const receipt = await controller.issueReceipt(auth(), donationId, {});
      await runRenderJobs();
      await controller.reissueReceipt(auth(), String(receipt.id), 'Wrong address');
      await runRenderJobs();
      expect(await download(String(receipt.id))).toEqual({ status: 'cancelled', cancelledReason: 'Wrong address' });
    });

    it('is marked cancelled when a refund cancels the receipt', async () => {
      const donationId = await insertDonation(db, seed, 10000);
      const receipt = await controller.issueReceipt(auth(), donationId, {});
      await runRenderJobs();
      await db
        .transaction()
        .execute((trx: any) =>
          controller.cancelReceiptsForReversedDonation(trx, seed.tenantId, seed.userId, donationId, 'refunded'),
        );
      await runRenderJobs();
      expect(await download(String(receipt.id))).toEqual({
        status: 'cancelled',
        cancelledReason: 'Donation refunded',
      });
    });

    it('is marked cancelled when the receipt is cancelled while its first PDF is being stored', async () => {
      const donationId = await insertDonation(db, seed, 10000);
      const receipt = await controller.issueReceipt(auth(), donationId, {});
      vi.mocked(StorageService.prototype.upload).mockImplementationOnce((async (key: string, body: Buffer) => {
        stored.set(key, body);
        await controller.cancelReceipt(auth(), String(receipt.id), 'Wrong amount');
      }) as never);
      await expect(deliver(String(receipt.id))).rejects.toThrow(/changed/);
      await runRenderJobs();
      expect(await download(String(receipt.id))).toEqual({ status: 'cancelled', cancelledReason: 'Wrong amount' });
    });
  });

  describe('the job that acknowledges a gift', () => {
    const acknowledge = (donationId: string) =>
      handleIssueDonationAcknowledgement({
        type: 'issue-donation-acknowledgement',
        tenant_id: seed.tenantId,
        donation_id: donationId,
        user_id: seed.userId,
      });
    const acknowledgements = async () =>
      (
        await db
          .selectFrom('donation_receipts')
          .innerJoin('donation_receipt_items', 'donation_receipt_items.receipt_id', 'donation_receipts.id')
          .select(['donation_receipt_items.donation_id', 'donation_receipts.kind', 'donation_receipts.serial'])
          .where('donation_receipts.tenant_id', '=', seed.tenantId)
          .orderBy('donation_receipts.id')
          .execute()
      ).map((row: { donation_id: unknown; kind: string; serial: unknown }) => ({
        gift: String(row.donation_id),
        kind: row.kind,
        serial: Number(row.serial),
      }));
    const numbersUsed = () =>
      db.selectFrom('receipt_counters').select(['kind', 'n']).where('tenant_id', '=', seed.tenantId).execute();

    it('gives a gift one acknowledgement, also when it runs twice', async () => {
      const gift = await insertDonation(db, seed, 10000);
      await acknowledge(gift);
      await acknowledge(gift);
      expect(await acknowledgements()).toEqual([{ gift, kind: 'acknowledgement', serial: 1 }]);
    });

    it('writes nothing and uses no number for a gift that was refunded before it ran', async () => {
      const refunded = await insertDonation(db, seed, 10000);
      const kept = await insertDonation(db, seed, 2500);
      await db
        .updateTable('donations')
        .set({ status: 'refunded' })
        .where('tenant_id', '=', seed.tenantId)
        .where('id', '=', refunded)
        .execute();

      await acknowledge(refunded);
      expect(await acknowledgements()).toEqual([]);
      expect(await numbersUsed()).toEqual([]);
      expect(
        await db.selectFrom('background_jobs').select('id').where('tenant_id', '=', seed.tenantId).execute(),
      ).toEqual([]);

      await acknowledge(kept);
      expect(await acknowledgements()).toEqual([{ gift: kept, kind: 'acknowledgement', serial: 1 }]);
    });
  });

  describe('the year-end run and a donor without a name', () => {
    const year = new Date().getFullYear() - 1;
    const runYear = async () => {
      const run = await db
        .insertInto('receipt_statement_runs')
        .values({
          tenant_id: seed.tenantId,
          year,
          status: 'running',
          donors_total: 1,
          requested_by: seed.userId,
          createdby_id: seed.userId,
          updatedby_id: seed.userId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await handleRunYearEndStatements(
        {
          type: 'run-year-end-statements',
          tenant_id: seed.tenantId,
          run_id: String(run.id),
          user_id: seed.userId,
          year,
        },
        db,
      );
      return db
        .selectFrom('receipt_statement_runs')
        .select(['status', 'generated_count', 'official_count', 'failed_count', 'donors_total', 'error'])
        .where('tenant_id', '=', seed.tenantId)
        .where('id', '=', run.id)
        .executeTakeFirstOrThrow();
    };
    const giveLastYear = () =>
      insertDonation(db, seed, 10000, { created_at: new Date(year, 5, 15), first_name: null, last_name: null });
    const removeName = () =>
      db
        .updateTable('persons')
        .set({ first_name: null, last_name: null })
        .where('tenant_id', '=', seed.tenantId)
        .where('id', '=', seed.personId)
        .execute();

    for (const [label, regime] of [
      ['with no receipting regime', 'none'],
      ['set up for official receipts', 'cra_charity'],
    ] as const) {
      const setUp = async () => {
        if (regime === 'none') {
          await db.deleteFrom('settings').where('tenant_id', '=', seed.tenantId).execute();
        }
        await giveLastYear();
      };

      it(`control: a named donor gets one document, ${label}`, async () => {
        await setUp();
        expect(await runYear()).toMatchObject({ status: 'completed', generated_count: 1, failed_count: 0 });
      });

      it(`gives a donor known only by email a summary that prints the email, ${label}`, async () => {
        await setUp();
        await removeName();
        expect(await runYear()).toMatchObject({
          status: 'completed',
          generated_count: 1,
          official_count: 0,
          failed_count: 0,
          error: null,
        });
        const summary = await db
          .selectFrom('donation_receipts')
          .select(['kind', 'donor_name'])
          .where('tenant_id', '=', seed.tenantId)
          .executeTakeFirstOrThrow();
        expect(summary).toEqual({ kind: 'statement', donor_name: 'dana@example.com' });
      });

      it(`counts and names a donor who has neither a name nor an email, ${label}`, async () => {
        await setUp();
        await removeName();
        await db
          .updateTable('persons')
          .set({ email: null, mobile: '613-555-0100' })
          .where('tenant_id', '=', seed.tenantId)
          .execute();
        await db.updateTable('donations').set({ email: null }).where('tenant_id', '=', seed.tenantId).execute();
        const run = await runYear();
        expect(run).toMatchObject({ status: 'completed', generated_count: 0, failed_count: 1 });
        expect(run.error).toContain('613-555-0100');
        expect(run.error).toMatch(/no name and no email/);
      });
    }

    it('does not name a donor whose summary was made before the name and email were removed', async () => {
      await db.deleteFrom('settings').where('tenant_id', '=', seed.tenantId).execute();
      await giveLastYear();
      expect(await runYear()).toMatchObject({ generated_count: 1 });
      await removeName();
      await db.updateTable('persons').set({ email: null }).where('tenant_id', '=', seed.tenantId).execute();
      await db.updateTable('donations').set({ email: null }).where('tenant_id', '=', seed.tenantId).execute();
      expect(await runYear()).toMatchObject({ status: 'completed', failed_count: 0, error: null });
    });

    it('acknowledges a gift of a donor known only by email', async () => {
      const donationId = await insertDonation(db, seed, 10000, { first_name: null, last_name: null });
      await removeName();
      const { receipt } = await controller.issueAcknowledgement(seed.tenantId, donationId, seed.userId);
      expect(receipt?.donor_name).toBe('dana@example.com');
    });

    it('refuses an official receipt without a name', async () => {
      const donationId = await insertDonation(db, seed, 10000, { first_name: null, last_name: null });
      await removeName();
      await expect(controller.issueReceipt(auth(), donationId, {})).rejects.toThrow(/no donor name on file/);
    });
  });
});
