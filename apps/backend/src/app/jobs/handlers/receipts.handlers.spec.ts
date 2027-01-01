import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { StorageService } from '../../lib/storage.service';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../../lib/test-utils/exclusive-db-lock';
import { TransactionalSendBlockedError } from '../../lib/mail/transactional-send-guard';
import { buildStatementPdf } from '../../lib/pdf/statement-pdf';
import { ReceiptsRepo } from '../../modules/donations/repositories/receipts.repo';
import {
  handleBackfillDonationAcknowledgements,
  handleRenderReceiptPdf,
  handleRunYearEndStatements,
  receiptPdfFailureHook,
  renderAndDeliverReceipt,
  yearEndRunFailureHook,
} from './receipts.handlers';

vi.mock('../../lib/pdf/statement-pdf', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/pdf/statement-pdf')>();
  return { ...actual, buildStatementPdf: vi.fn(actual.buildStatementPdf) };
});

// Generates statement rows with committed transactions on the shared Postgres.
useExclusiveDbLock(DB_TEST_LOCKS.RECEIPT_COUNTERS);

const rand = () => String(Math.floor(Math.random() * 100000000) + 1000000);
const YEAR = new Date().getFullYear() - 1;

describe('year-end statement batch', () => {
  const db = (BaseRepository as any)._db;
  let tenantId: string;
  let userId: string;
  let campaignId: string;
  let personWithEmail: string;
  let personWithoutEmail: string;
  let runId: string;

  beforeEach(async () => {
    // Statement PDFs and donor emails are not the subject here — the batch bookkeeping is.
    vi.spyOn(StorageService.prototype, 'upload').mockResolvedValue(undefined as never);
    vi.spyOn(StorageService.prototype, 'delete').mockResolvedValue(undefined as never);
    vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined as never);

    tenantId = rand();
    userId = rand();
    campaignId = rand();
    personWithEmail = rand();
    personWithoutEmail = rand();

    await db.insertInto('tenants').values({ id: tenantId, name: 'Statement Batch Tenant' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `run-${userId}@example.com`,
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
    const householdId = rand();
    await db
      .insertInto('households')
      .values({
        id: householdId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        city: 'Ottawa',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    for (const [personId, email] of [
      [personWithEmail, 'donor@example.com'],
      [personWithoutEmail, null],
    ] as const) {
      await db
        .insertInto('persons')
        .values({
          id: personId,
          tenant_id: tenantId,
          campaign_id: campaignId,
          household_id: householdId,
          first_name: 'Donor',
          last_name: personId,
          email,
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
          created_at: new Date(YEAR, 5, 15),
        })
        .execute();
    }
    await db
      .insertInto('settings')
      .values({
        tenant_id: tenantId,
        key: 'receipts.regime',
        value: JSON.stringify('cra_charity'),
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    const run = await db
      .insertInto('receipt_statement_runs')
      .values({
        tenant_id: tenantId,
        year: YEAR,
        status: 'running',
        donors_total: 2,
        requested_by: userId,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    runId = String(run.id);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    // The clean-up jobs of uploads name no workspace in their column.
    await db
      .deleteFrom('background_jobs')
      .where(sql`payload->>'upload_tenant_id'`, '=', tenantId)
      .execute();
    await db.updateTable('tenants').set({ admin_id: null, createdby_id: null }).where('id', '=', tenantId).execute();
    for (const table of [
      'background_jobs',
      'notifications',
      'donation_receipt_items',
      'donation_receipts',
      'receipt_statement_runs',
      'files',
      'donations',
      'settings',
      'persons',
      'households',
      'campaigns',
      'authusers',
    ]) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('generates one statement per donor, emails where possible, counts the print pile, completes', async () => {
    await handleRunYearEndStatements(
      { type: 'run-year-end-statements', tenant_id: tenantId, run_id: runId, user_id: userId, year: YEAR },
      db,
    );

    const run = await db
      .selectFrom('receipt_statement_runs')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('id', '=', runId)
      .executeTakeFirstOrThrow();
    expect(run.status).toBe('completed');
    expect(run.generated_count).toBe(2);
    expect(run.emailed_count).toBe(1);
    expect(run.skipped_no_email).toBe(1);
    expect(run.failed_count).toBe(0);

    const statements = await db
      .selectFrom('donation_receipts')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('kind', '=', 'statement')
      .execute();
    expect(statements).toHaveLength(2);
    for (const statement of statements) {
      expect(statement.serial).toBeNull();
      expect(statement.file_id).not.toBeNull(); // PDF stored even for the print-and-mail donor
    }

    // A rerun finds no donor lacking a live statement and changes nothing.
    const rerun = await db
      .insertInto('receipt_statement_runs')
      .values({
        tenant_id: tenantId,
        year: YEAR,
        status: 'running',
        donors_total: 2,
        requested_by: userId,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await handleRunYearEndStatements(
      { type: 'run-year-end-statements', tenant_id: tenantId, run_id: String(rerun.id), user_id: userId, year: YEAR },
      db,
    );
    const after = await db
      .selectFrom('donation_receipts')
      .select(({ fn }) => [fn.countAll<string>().as('total')])
      .where('tenant_id', '=', tenantId)
      .where('kind', '=', 'statement')
      .executeTakeFirstOrThrow();
    expect(Number(after.total)).toBe(2);
  });

  it('leaves a document unmarked when the send fails, marks it only after a send, and never keeps two PDFs or sends two emails of one document when two deliveries race', async () => {
    // 1. Every donor email fails: the statement is stored, and the failed send must not leave it
    //    marked emailed (or no later pass would ever offer it again).
    vi.mocked(TransactionalEmailService.prototype.sendMail).mockRejectedValue(new Error('mail provider down'));
    await handleRunYearEndStatements(
      { type: 'run-year-end-statements', tenant_id: tenantId, run_id: runId, user_id: userId, year: YEAR },
      db,
    );
    const statement = await db
      .selectFrom('donation_receipts')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('person_id', '=', personWithEmail)
      .executeTakeFirstOrThrow();
    expect(statement.file_id).not.toBeNull();
    expect(statement.emailed_at).toBeNull();

    // 2. Back to the state right after issue (no PDF yet, not emailed), then deliver it twice at
    //    once — the issuance render job and the year-end batch reaching the same receipt.
    await db
      .updateTable('donation_receipts')
      .set({ file_id: null })
      .where('tenant_id', '=', tenantId)
      .where('id', '=', statement.id)
      .execute();
    const upload = vi.mocked(StorageService.prototype.upload);
    upload.mockClear();
    const sendMail = vi.mocked(TransactionalEmailService.prototype.sendMail);
    const emailedAtDuringSend: Array<Date | null> = [];
    sendMail.mockReset().mockImplementation(async () => {
      // The document must not be marked emailed until the provider has accepted the message.
      const during = await db
        .selectFrom('donation_receipts')
        .select('emailed_at')
        .where('tenant_id', '=', tenantId)
        .where('id', '=', statement.id)
        .executeTakeFirstOrThrow();
      emailedAtDuringSend.push(during.emailed_at);
      // Hold the send open so the second delivery runs while the first is mid-send.
      await new Promise((resolve) => setTimeout(resolve, 100));
    });

    const outcomes = await Promise.all([
      renderAndDeliverReceipt(db, tenantId, String(statement.id), { email: true, userId }),
      renderAndDeliverReceipt(db, tenantId, String(statement.id), { email: true, userId }),
    ]);

    expect(outcomes.sort()).toEqual(['emailed', 'stored']);
    // Both may draw the PDF. One file is recorded, and the other one is deleted again.
    const uploadedKeys = upload.mock.calls.map(([key]) => key);
    const deletedKeys = vi.mocked(StorageService.prototype.delete).mock.calls.map(([key]) => key);
    const recorded = await db
      .selectFrom('files')
      .select(['id', 'storage_key'])
      .where('tenant_id', '=', tenantId)
      .where('storage_key', 'in', uploadedKeys)
      .execute();
    expect(recorded).toHaveLength(1);
    expect(deletedKeys).toEqual(uploadedKeys.filter((key) => key !== recorded[0].storage_key));
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(emailedAtDuringSend).toEqual([null]);
    const after = await db
      .selectFrom('donation_receipts')
      .select(['file_id', 'emailed_at'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', statement.id)
      .executeTakeFirstOrThrow();
    expect(after.file_id).not.toBeNull();
    expect(after.emailed_at).not.toBeNull();
  });

  const runJob = (extra: Record<string, unknown> = {}) =>
    ({
      type: 'run-year-end-statements',
      tenant_id: tenantId,
      run_id: runId,
      user_id: userId,
      year: YEAR,
      ...extra,
    }) as Parameters<typeof handleRunYearEndStatements>[0];
  const runRow = () =>
    db
      .selectFrom('receipt_statement_runs')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('id', '=', runId)
      .executeTakeFirstOrThrow();
  const statementOf = (personId: string) =>
    db
      .selectFrom('donation_receipts')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('person_id', '=', personId)
      .executeTakeFirstOrThrow();
  /** The follow-up jobs queued by a run, oldest first. */
  const followUps = async (): Promise<any[]> => {
    const rows = await db
      .selectFrom('background_jobs')
      .select(['payload', 'run_at'])
      .where('tenant_id', '=', tenantId)
      .orderBy('id', 'asc')
      .execute();
    return rows.filter((row: any) => row.payload.type === 'run-year-end-statements');
  };
  /** What the mail service throws: its own error, with the provider's answer as the cause. */
  const mailError = (status: number) =>
    Object.assign(new Error('Failed to send transactional email'), {
      cause: new Error(`Postmark API responded with status ${status}: {"Message":"inactive recipient"}`),
    });

  it('records a refused address on its receipt, finishes the run, and offers it again only in a new run', async () => {
    const sendMail = vi.mocked(TransactionalEmailService.prototype.sendMail);
    // Only the donor's address is refused; the staff notice at the end still goes out.
    sendMail.mockImplementation(async (mail) => {
      if (mail.to === 'donor@example.com') throw mailError(422);
    });
    await handleRunYearEndStatements(runJob(), db);

    const run = await runRow();
    expect(run.status).toBe('completed');
    expect(run.generated_count).toBe(2);
    expect(run.emailed_count).toBe(0);
    expect(run.failed_count).toBe(1);
    expect(await followUps()).toHaveLength(0);
    const refused = await statementOf(personWithEmail);
    expect(refused.email_failed_at).not.toBeNull();
    expect(refused.email_error).toContain('inactive recipient');
    expect(refused.emailed_at).toBeNull();

    // A new run tries it again, and a successful send clears the failure.
    sendMail.mockResolvedValue(undefined);
    const rerun = await db
      .insertInto('receipt_statement_runs')
      .values({
        tenant_id: tenantId,
        year: YEAR,
        status: 'running',
        donors_total: 2,
        requested_by: userId,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await handleRunYearEndStatements(runJob({ run_id: String(rerun.id) }), db);
    const sent = await statementOf(personWithEmail);
    expect(sent.emailed_at).not.toBeNull();
    expect(sent.email_failed_at).toBeNull();
    expect(sent.email_error).toBeNull();
  });

  it('waits and tries again after a temporary failure, then records it on the last try', async () => {
    const sendMail = vi.mocked(TransactionalEmailService.prototype.sendMail);
    sendMail.mockImplementation(async (mail) => {
      if (mail.to === 'donor@example.com') throw mailError(503);
    });
    await handleRunYearEndStatements(runJob(), db);

    expect((await runRow()).status).toBe('running');
    expect((await statementOf(personWithEmail)).email_failed_at).toBeNull();
    const [followUp] = await followUps();
    expect(followUp.payload.retry).toBe(1);
    expect(new Date(followUp.run_at).getTime()).toBeGreaterThan(Date.now() + 60_000);

    await handleRunYearEndStatements(runJob({ retry: 4 }), db);
    const run = await runRow();
    expect(run.status).toBe('completed');
    expect(run.failed_count).toBe(1);
    expect((await statementOf(personWithEmail)).email_error).toContain('503');
    expect(await followUps()).toHaveLength(1);
  });

  it('continues after the hourly cap and sends each donor one email', async () => {
    const sendMail = vi.mocked(TransactionalEmailService.prototype.sendMail);
    sendMail.mockImplementation(async (mail) => {
      if (mail.to === 'donor@example.com') throw new TransactionalSendBlockedError('cap', 'rate_capped');
    });
    await handleRunYearEndStatements(runJob(), db);
    expect((await runRow()).status).toBe('running');
    const [followUp] = await followUps();

    sendMail.mockReset().mockResolvedValue(undefined);
    await handleRunYearEndStatements(followUp.payload, db);
    const run = await runRow();
    expect(run.status).toBe('completed');
    expect(run.generated_count).toBe(2);
    expect(run.emailed_count).toBe(1);
    expect(sendMail.mock.calls.filter(([mail]) => mail.to === 'donor@example.com')).toHaveLength(1);
  });

  it('marks the run failed when its job is given up, so the year can be run again', async () => {
    const payload = { ...runJob() } as Record<string, unknown>;
    expect(yearEndRunFailureHook.matches(payload)).toBe(true);
    await yearEndRunFailureHook.onPermanentFailure({
      cause: 'attempts-exhausted',
      db,
      errorMsg: 'boom',
      jobId: '1',
      payload,
      rowMarkedFailed: true,
    });
    const run = await runRow();
    expect(run.status).toBe('failed');
    expect(run.error).toContain('Run the year again');
  });

  it('fails the run visibly when sending is paused instead of stalling', async () => {
    await db.updateTable('tenants').set({ sending_paused_at: new Date() }).where('id', '=', tenantId).execute();
    await handleRunYearEndStatements(
      { type: 'run-year-end-statements', tenant_id: tenantId, run_id: runId, user_id: userId, year: YEAR },
      db,
    );
    const run = await db
      .selectFrom('receipt_statement_runs')
      .select(['status', 'error'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', runId)
      .executeTakeFirstOrThrow();
    expect(run.status).toBe('failed');
    expect(run.error).toContain('paused');
  });

  /** A document already issued to a donor, not rendered or emailed yet. */
  const insertDocument = async (values: Record<string, unknown> = {}): Promise<string> => {
    const row = await db
      .insertInto('donation_receipts')
      .values({
        tenant_id: tenantId,
        kind: 'acknowledgement',
        year: YEAR,
        coverage_year: YEAR,
        serial: 1,
        receipt_number: `A-${YEAR}-00001`,
        person_id: personWithEmail,
        donor_name: 'Donor',
        donor_email: 'donor@example.com',
        amount_cents: 5000,
        eligible_cents: 5000,
        gift_date: `${YEAR}-06-15`,
        issuer_snapshot: JSON.stringify({ org_legal_name: 'Test Org' }),
        createdby_id: userId,
        updatedby_id: userId,
        ...values,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  };
  const documentRow = (id: string) =>
    db
      .selectFrom('donation_receipts')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
  const renderJob = (receiptId: string): Parameters<typeof handleRenderReceiptPdf>[0] => ({
    type: 'render-receipt-pdf',
    tenant_id: tenantId,
    receipt_id: receiptId,
    email: true,
    user_id: userId,
  });
  const DAY_MS = 24 * 60 * 60 * 1000;

  describe('storing the PDF of a document', () => {
    const upload = () => vi.mocked(StorageService.prototype.upload);
    const deleteFile = () => vi.mocked(StorageService.prototype.delete);
    const sendMail = () => vi.mocked(TransactionalEmailService.prototype.sendMail);
    const filesRows = (): Promise<any[]> =>
      db.selectFrom('files').selectAll().where('tenant_id', '=', tenantId).execute();
    const cleanupKeys = async (): Promise<string[]> => {
      const rows = await db
        .selectFrom('background_jobs')
        .select('payload')
        .where(sql`payload->>'upload_tenant_id'`, '=', tenantId)
        .execute();
      return rows.map((row: any) => row.payload.storage_key);
    };

    it('uploads while no transaction holds the receipt, with its clean-up already queued', async () => {
      const id = await insertDocument();
      const seen: Array<{ lockIsFree: boolean; queued: string[] }> = [];
      upload().mockImplementation(async () => {
        const { rows } = await sql<{ free: boolean }>`
          SELECT pg_try_advisory_xact_lock(hashtext(${`receipt-file:${id}`})) AS free`.execute(db);
        seen.push({ lockIsFree: rows[0]?.free === true, queued: await cleanupKeys() });
      });
      await handleRenderReceiptPdf(renderJob(id), db);

      const [file] = await filesRows();
      expect(seen).toEqual([{ lockIsFree: true, queued: [file.storage_key] }]);
      expect((await documentRow(id)).file_id).toBe(file.id);
      expect(deleteFile()).not.toHaveBeenCalled();
      expect(sendMail()).toHaveBeenCalledTimes(1);

      // Running it again changes nothing.
      await handleRenderReceiptPdf(renderJob(id), db);
      expect(await filesRows()).toHaveLength(1);
      expect(upload()).toHaveBeenCalledTimes(1);
      expect(sendMail()).toHaveBeenCalledTimes(1);
    });

    it('does not keep or email a PDF whose receipt was cancelled during the upload', async () => {
      const id = await insertDocument();
      const other = await insertDocument({ serial: 2, receipt_number: `A-${YEAR}-00002` });
      const otherBefore = await documentRow(other);
      upload().mockImplementationOnce(async () => {
        await new ReceiptsRepo().cancelReceipt(tenantId, id, userId, 'Refunded', { dropPdf: true });
      });
      await expect(handleRenderReceiptPdf(renderJob(id), db)).rejects.toThrow('changed while its PDF was drawn');

      expect(deleteFile().mock.calls).toEqual([[upload().mock.calls[0]?.[0]]]);
      expect(await filesRows()).toEqual([]);
      expect((await documentRow(id)).file_id).toBeNull();

      // The next try stores the cancelled document and still sends nothing.
      await handleRenderReceiptPdf(renderJob(id), db);
      const [file] = await filesRows();
      expect((await documentRow(id)).file_id).toBe(file.id);
      expect(sendMail()).not.toHaveBeenCalled();
      expect(await documentRow(other)).toEqual(otherBefore);
    });

    it('records nothing when the upload fails, and leaves the clean-up queued', async () => {
      const id = await insertDocument();
      upload().mockRejectedValueOnce(new Error('File storage did not answer in time'));
      await expect(handleRenderReceiptPdf(renderJob(id), db)).rejects.toThrow('did not answer in time');
      expect(await filesRows()).toEqual([]);
      expect(await cleanupKeys()).toEqual([upload().mock.calls[0]?.[0]]);
      expect(sendMail()).not.toHaveBeenCalled();
    });

    it('leaves the uploaded file to the queued clean-up when the database fails', async () => {
      const id = await insertDocument();
      // No such user, so the row for the file is refused.
      await expect(handleRenderReceiptPdf({ ...renderJob(id), user_id: rand() }, db)).rejects.toThrow();
      expect(await filesRows()).toEqual([]);
      expect(deleteFile()).not.toHaveBeenCalled();
      expect(await cleanupKeys()).toEqual([upload().mock.calls[0]?.[0]]);
    });
  });

  /** money2-5: nothing sends these later, so staff must see which donors were not emailed. */
  describe('when the workspace may not email a document', () => {
    const block = (reason: 'suspended' | 'sending_paused' | 'demo_mode' | 'rate_capped'): void => {
      vi.mocked(TransactionalEmailService.prototype.sendMail).mockRejectedValue(
        new TransactionalSendBlockedError(`Tenant ${tenantId} withheld`, reason),
      );
    };

    it.each([
      ['sending_paused', 'paused'],
      ['suspended', 'suspended'],
      ['demo_mode', 'emo data'],
    ] as const)('stores the PDF and lists it as needing attention: %s', async (reason, text) => {
      block(reason);
      const id = await insertDocument();
      await handleRenderReceiptPdf(renderJob(id), db);

      const row = await documentRow(id);
      expect(row.file_id).not.toBeNull();
      expect(row.emailed_at).toBeNull();
      expect(row.email_failed_at).not.toBeNull();
      expect(row.email_error).toContain(text);
      expect(row.email_error).not.toContain(tenantId);
      const listed = await new ReceiptsRepo().listReceipts(tenantId, { needsAttention: true });
      expect(listed.map((r) => r.id)).toEqual([id]);
    });

    it('waits while the hourly limit is reached, and marks the document after a day', async () => {
      block('rate_capped');
      const id = await insertDocument();
      const queued = () =>
        db.selectFrom('background_jobs').select('payload').where('tenant_id', '=', tenantId).execute();

      await handleRenderReceiptPdf(renderJob(id), db);
      expect((await documentRow(id)).email_failed_at).toBeNull();
      expect(await queued()).toHaveLength(1);

      await db
        .updateTable('donation_receipts')
        .set({ issued_at: new Date(Date.now() - DAY_MS - 1000) })
        .where('tenant_id', '=', tenantId)
        .where('id', '=', id)
        .execute();
      await handleRenderReceiptPdf(renderJob(id), db);
      expect((await documentRow(id)).email_error).toContain('hourly');
      expect(await queued()).toHaveLength(1);
    });

    it('leaves a yearly receipt over the limit to the run that is still going', async () => {
      block('rate_capped');
      const id = await insertDocument({
        kind: 'cumulative',
        regime: 'cra_charity',
        issued_at: new Date(Date.now() - DAY_MS - 1000),
      });
      const waiting = () =>
        new ReceiptsRepo().listUndeliveredYearEndDocuments(tenantId, YEAR, new Date(Date.now() - 1000), 10);

      await handleRenderReceiptPdf(renderJob(id), db);
      expect((await waiting()).map((row) => row.id)).toEqual([id]);

      // No run is going to deliver it any more.
      await db.updateTable('receipt_statement_runs').set({ status: 'completed' }).where('id', '=', runId).execute();
      await handleRenderReceiptPdf(renderJob(id), db);
      expect((await documentRow(id)).email_failed_at).not.toBeNull();
    });
  });

  /** money2-10 */
  it.each(['CA', 'Canada'])('prints the donor country %s as Canada on a statement', async (stored) => {
    const id = await insertDocument({
      kind: 'statement',
      serial: null,
      receipt_number: null,
      donor_address_line1: '12 Maple Ave',
      donor_city: 'Ottawa',
      donor_country: stored,
    });
    vi.mocked(buildStatementPdf).mockClear();
    await renderAndDeliverReceipt(db, tenantId, id, { email: false, userId });
    expect(vi.mocked(buildStatementPdf).mock.calls[0]?.[0].donorAddressLines).toEqual([
      '12 Maple Ave',
      'Ottawa',
      'Canada',
    ]);
  });

  /** money2-3: letters outside the receipt font used to print as unrelated symbols, and were emailed. */
  it('does not store or email a document whose text it cannot print, and lists it for staff', async () => {
    const id = await insertDocument({ donor_name: 'محمد Ali' });
    const failure = await handleRenderReceiptPdf(renderJob(id), db).then(
      () => null,
      (err: Error) => err,
    );
    expect(failure?.message).toContain('م');
    expect(TransactionalEmailService.prototype.sendMail).not.toHaveBeenCalled();
    expect(StorageService.prototype.upload).not.toHaveBeenCalled();

    await receiptPdfFailureHook.onPermanentFailure({
      cause: 'attempts-exhausted',
      db,
      errorMsg: String(failure?.message),
      jobId: '1',
      payload: { ...renderJob(id) },
      rowMarkedFailed: true,
    });
    expect((await documentRow(id)).pdf_error).toContain('م');
    const listed = await new ReceiptsRepo().listReceipts(tenantId, { needsAttention: true });
    expect(listed.map((r) => r.id)).toEqual([id]);
  });

  it('records an unprintable name in a year-end run at once and finishes the run', async () => {
    await db
      .updateTable('persons')
      .set({ first_name: '王', last_name: '伟' })
      .where('tenant_id', '=', tenantId)
      .where('id', '=', personWithEmail)
      .execute();
    await handleRunYearEndStatements(runJob(), db);

    const run = await runRow();
    expect([run.status, run.generated_count, run.failed_count]).toEqual(['completed', 2, 1]);
    expect((await statementOf(personWithEmail)).pdf_error).toContain('王');
  });

  it('stops when the workspace may no longer send, keeps what was made, and says why', async () => {
    vi.mocked(TransactionalEmailService.prototype.sendMail).mockRejectedValue(
      new TransactionalSendBlockedError(`Tenant ${tenantId} withheld`, 'sending_paused'),
    );
    await handleRunYearEndStatements(runJob(), db);

    const run = await runRow();
    expect(run.status).toBe('failed');
    expect(run.error).toMatch(/paused/i);
    expect(run.error).not.toContain(tenantId);
    // Nothing tries it again by itself, and the year can be run again.
    expect(await followUps()).toEqual([]);
    expect((await statementOf(personWithEmail)).emailed_at).toBeNull();
  });

  it('acknowledges the gifts recorded before acknowledgements existed, without emailing the donors', async () => {
    const job = { type: 'backfill-donation-acknowledgements' as const, tenant_id: tenantId, user_id: userId };
    const acknowledged = async (): Promise<number> =>
      (
        await db
          .selectFrom('donation_receipts')
          .select('id')
          .where('tenant_id', '=', tenantId)
          .where('kind', '=', 'acknowledgement')
          .execute()
      ).length;
    const queued = async (): Promise<Record<string, unknown>[]> =>
      (await db.selectFrom('background_jobs').select('payload').where('tenant_id', '=', tenantId).execute()).map(
        (row: { payload: Record<string, unknown> }) => row.payload,
      );

    await handleBackfillDonationAcknowledgements(job, db);
    expect(await acknowledged()).toBe(2);
    const renders = (await queued()).filter((payload) => payload['type'] === 'render-receipt-pdf');
    expect(renders.map((payload) => payload['email'])).toEqual([false, false]);
    const [next, ...others] = (await queued()).filter((payload) => payload['type'] === job.type);
    expect(others).toEqual([]);

    // The next pass finds nothing left, so the sweep ends there.
    await db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).execute();
    await handleBackfillDonationAcknowledgements(next as unknown as typeof job, db);
    expect(await acknowledged()).toBe(2);
    expect(await queued()).toEqual([]);
  });
});
