/**
 * Regression for commit dd6efa48: a cumulative tax receipt issued by the year-end batch carries
 * the year it was ISSUED in (`year`, the numbering year) while the gifts it covers belong to the
 * previous year (`coverage_year`). The batch's "already done" check compared `year`, so it never
 * saw the tax receipt, and a rerun produced a redundant statement and mailed it again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { StorageService } from '../../lib/storage.service';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../../lib/test-utils/exclusive-db-lock';
import { torontoYear } from '../../modules/donations/donation-time';
import { handleRunYearEndStatements } from './receipts.handlers';

// Issues numbered receipts (receipt_counters) and enqueues render jobs (background_jobs).
useExclusiveDbLock(DB_TEST_LOCKS.RECEIPT_COUNTERS);
useExclusiveDbLock(DB_TEST_LOCKS.BACKGROUND_JOB_QUEUE);

const rand = () => String(Math.floor(Math.random() * 900000000) + 100000000);
const COVERED_YEAR = torontoYear(new Date()) - 1;

const FULL_CRA_SETTINGS: Record<string, string> = {
  'receipts.regime': 'cra_charity',
  'receipts.mode': 'per_gift',
  'receipts.org_legal_name': 'Rerun Charity',
  'receipts.org_address': '1 Test Way, Ottawa, ON',
  'receipts.registration_number': '123456789 RR 0001',
  'receipts.place_of_issue': 'Ottawa',
  'receipts.signatory_name': 'Pat Signer',
  'receipts.number_prefix': 'R',
};

describe('year-end statements rerun is idempotent', () => {
  const db = (BaseRepository as any)._db;
  let tenantId: string;
  let userId: string;
  let sendMail: ReturnType<typeof vi.spyOn>;

  async function seed(settings: Record<string, string>): Promise<void> {
    const campaignId = rand();
    const householdId = rand();
    const personId = rand();
    await db.insertInto('tenants').values({ id: tenantId, name: 'Year-end Rerun Tenant' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `rerun-${userId}@example.com`,
        password: 'password',
        first_name: 'Admin',
        last_name: 'Runner',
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
        street1: 'Main St',
        city: 'Ottawa',
        state: 'ON',
        zip: 'K1A 0A1',
        country: 'CA',
        createdby_id: userId,
        updatedby_id: userId,
      })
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
        email: `donor-${personId}@example.com`,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await db
      .insertInto('donations')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        person_id: personId,
        amount: 5000,
        status: 'succeeded',
        method: 'cash',
        created_at: new Date(COVERED_YEAR, 5, 15),
      })
      .execute();
    const entries = Object.entries(settings);
    if (entries.length > 0) {
      await db
        .insertInto('settings')
        .values(
          entries.map(([key, value]) => ({
            tenant_id: tenantId,
            key,
            value: JSON.stringify(value),
            createdby_id: userId,
            updatedby_id: userId,
          })),
        )
        .execute();
    }
  }

  async function runBatch(): Promise<void> {
    const run = await db
      .insertInto('receipt_statement_runs')
      .values({
        tenant_id: tenantId,
        year: COVERED_YEAR,
        status: 'running',
        donors_total: 1,
        requested_by: userId,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await handleRunYearEndStatements(
      {
        type: 'run-year-end-statements',
        tenant_id: tenantId,
        run_id: String(run.id),
        user_id: userId,
        year: COVERED_YEAR,
      },
      db,
    );
  }

  async function snapshot() {
    const receipts = await db
      .selectFrom('donation_receipts')
      .select(['id', 'kind', 'year', 'coverage_year'])
      .where('tenant_id', '=', tenantId)
      .orderBy('id')
      .execute();
    const jobs = await db
      .selectFrom('background_jobs')
      .select(({ fn }: any) => [fn.countAll().as('total')])
      .where('tenant_id', '=', tenantId)
      .executeTakeFirstOrThrow();
    // Donor mail only: the batch also sends one staff "your statements are ready" notice per run.
    const donorMails = sendMail.mock.calls.filter(([msg]) => String((msg as { to?: unknown }).to).startsWith('donor-'));
    return { receipts, jobs: Number(jobs.total), mails: donorMails.length };
  }

  beforeEach(() => {
    tenantId = rand();
    userId = rand();
    vi.spyOn(StorageService.prototype, 'upload').mockResolvedValue(undefined as never);
    sendMail = vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined as never);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.updateTable('tenants').set({ admin_id: null, createdby_id: null }).where('id', '=', tenantId).execute();
    for (const table of [
      'background_jobs',
      'notifications',
      'donation_receipt_items',
      'donation_receipts',
      'receipt_statement_runs',
      'files',
      'user_activity',
      'donations',
      'settings',
      'persons',
      'households',
      'campaigns',
      'authusers',
    ]) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('receipt_counters').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('a donor given a tax receipt (issued in a later year) gets no second document or email on rerun', async () => {
    await seed(FULL_CRA_SETTINGS);

    await runBatch();
    const first = await snapshot();
    expect(first.receipts).toHaveLength(1);
    expect(first.receipts[0].kind).toBe('cumulative');
    // The precondition that made the original bug possible: numbering year differs from coverage year.
    expect(first.receipts[0].coverage_year).toBe(COVERED_YEAR);
    expect(first.receipts[0].year).not.toBe(COVERED_YEAR);
    expect(first.mails).toBe(1);

    await runBatch();
    const second = await snapshot();
    expect(second.receipts).toEqual(first.receipts);
    expect(second.mails).toBe(first.mails);
    expect(second.jobs).toBe(first.jobs);
  });

  it('a donor given an unnumbered statement gets no second document or email on rerun', async () => {
    await seed({});

    await runBatch();
    const first = await snapshot();
    expect(first.receipts).toHaveLength(1);
    expect(first.receipts[0].kind).toBe('statement');
    expect(first.mails).toBe(1);

    await runBatch();
    const second = await snapshot();
    expect(second.receipts).toEqual(first.receipts);
    expect(second.mails).toBe(first.mails);
    expect(second.jobs).toBe(first.jobs);
  });
});
