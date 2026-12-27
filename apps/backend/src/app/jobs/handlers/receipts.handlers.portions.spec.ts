import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import type { JobPayloadOf } from '../../lib/jobs/job-payloads';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { StorageService } from '../../lib/storage.service';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../../lib/test-utils/exclusive-db-lock';
import { handleRunYearEndStatements } from './receipts.handlers';

vi.mock('../../lib/pdf/statement-pdf', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  buildStatementPdf: vi.fn(() => Promise.resolve(Buffer.from('pdf'))),
}));

// The run stores documents with committed transactions, as the other specs with this lock do.
useExclusiveDbLock(DB_TEST_LOCKS.RECEIPT_COUNTERS);

const db = BaseRepository.dbInstance;
// Untyped like the sibling specs: the fixtures set only the columns that the tests are about.
const fixtures: any = db;
const rand = (): string => String(Math.floor(Math.random() * 900_000_000) + 100_000_000);
/** The number of donors that one job of a year-end run works through. */
const DONORS_PER_JOB = 50;
const YEAR = 2023;

describe('a year-end run with more donors than one job works through', () => {
  const tenantId = rand();
  const userId = rand();

  beforeEach(async () => {
    vi.spyOn(StorageService.prototype, 'upload').mockResolvedValue(undefined as never);
    vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined);
    await fixtures.insertInto('tenants').values({ id: tenantId, name: 'Year end' }).execute();
    await fixtures
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `year-end-${userId}@example.com`,
        password: 'x',
        first_name: 'Sam',
        verified: true,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const table of [
      'background_jobs',
      'notifications',
      'donation_receipt_items',
      'donation_receipts',
      'receipt_statement_runs',
      'files',
      'donations',
      'persons',
      'households',
      'campaigns',
      'authusers',
    ] as const) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  const documents = async (): Promise<{ total: number; donors: number }> => {
    const row = await db
      .selectFrom('donation_receipts')
      .select(({ fn }) => [fn.countAll<string>().as('total'), fn.count<string>('person_id').distinct().as('donors')])
      .where('tenant_id', '=', tenantId)
      .executeTakeFirstOrThrow();
    return { total: Number(row.total), donors: Number(row.donors) };
  };

  const followUps = async (): Promise<JobPayloadOf<'run-year-end-statements'>[]> => {
    const rows = await db
      .selectFrom('background_jobs')
      .select('payload')
      .where('tenant_id', '=', tenantId)
      .orderBy('id')
      .execute();
    return rows
      .map((row) => row.payload as unknown as JobPayloadOf<'run-year-end-statements'>)
      .filter((payload) => payload.type === 'run-year-end-statements');
  };

  it('goes on in a new job after the last donor, gives each donor one document, and then ends', async () => {
    const donors = DONORS_PER_JOB + 2;
    const by = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
    const campaign = await fixtures
      .insertInto('campaigns')
      .values({ ...by, admin_id: userId, name: 'Office', kind: 'office' })
      .returning('id')
      .executeTakeFirstOrThrow();
    const household = await fixtures
      .insertInto('households')
      .values({ ...by, campaign_id: campaign.id, city: 'Ottawa' })
      .returning('id')
      .executeTakeFirstOrThrow();
    await sql`
      WITH donor AS (
        INSERT INTO persons (tenant_id, campaign_id, household_id, first_name, last_name, createdby_id, updatedby_id)
        SELECT ${tenantId}, ${campaign.id}, ${household.id}, 'Donor', g::text, ${userId}, ${userId}
        FROM generate_series(1, ${donors}::int) g
        RETURNING id)
      INSERT INTO donations (tenant_id, campaign_id, person_id, amount, status, method, created_at)
      SELECT ${tenantId}, ${campaign.id}, id, 5000, 'succeeded', 'cash', ${`${YEAR}-06-15T12:00:00Z`}::timestamptz
      FROM donor`.execute(db);
    const run = await fixtures
      .insertInto('receipt_statement_runs')
      .values({ ...by, year: YEAR, status: 'running', donors_total: donors, requested_by: userId })
      .returning('id')
      .executeTakeFirstOrThrow();
    const readRun = () =>
      db
        .selectFrom('receipt_statement_runs')
        .select(['status', 'generated_count', 'failed_count'])
        .where('id', '=', run.id)
        .executeTakeFirstOrThrow();

    await handleRunYearEndStatements(
      { type: 'run-year-end-statements', tenant_id: tenantId, run_id: String(run.id), user_id: userId, year: YEAR },
      db,
    );
    expect(await documents()).toEqual({ total: DONORS_PER_JOB, donors: DONORS_PER_JOB });
    expect((await readRun()).status).toBe('running');

    const [next, ...others] = await followUps();
    expect(others).toEqual([]);
    await handleRunYearEndStatements(next as JobPayloadOf<'run-year-end-statements'>, db);

    expect(await documents()).toEqual({ total: donors, donors });
    expect(await readRun()).toEqual({ status: 'completed', generated_count: donors, failed_count: 0 });
    expect(await followUps()).toHaveLength(1);
  });
});
