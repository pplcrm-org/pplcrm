import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BadRequestError, ConflictError } from '../../errors/app-errors';
import { NewslettersController } from '../../modules/newsletters/controller';
import { NewsletterPreflightService } from '../../modules/newsletters/preflight.service';
import { BaseRepository } from '../../lib/base.repo';
import { NewsletterEmailService, NewsletterSendError } from '../../lib/mail/newsletter-mail.service';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../../lib/test-utils/exclusive-db-lock';
import { BackgroundJobWorker } from '../../lib/jobs/worker';
import { handleProcessScheduledNewsletters } from './newsletter.handlers';

/**
 * Who may keep sending a newsletter, and where a stopped send resumes (REVIEW10 JOB-1, MAIL-2, N-7).
 *
 * These run the real worker, the real claim and the real mail service; only `fetch` is replaced, so
 * nothing leaves the machine and each test can assert exactly which addresses were handed to
 * SendGrid, in order. The per-tenant allowance is replaced to make a batch two people wide.
 */

const PEOPLE_PER_BATCH = 2;

const mocks = vi.hoisted(() => ({
  allowance: vi.fn<() => Promise<number>>(),
}));

vi.mock('../../modules/newsletters/send-guards', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  remainingSendAllowance: mocks.allowance,
  // The identity prerequisites (verified domain, phone, postal address) are not under test.
  assertTenantMaySendNewsletter: vi.fn(() => Promise.resolve()),
}));

// The scheduled-newsletters cron re-queues itself; that row would outlive this file.
vi.mock('../../lib/jobs/reschedule', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scheduleNextRun: vi.fn(() => Promise.resolve()),
}));

useExclusiveDbLock(DB_TEST_LOCKS.BACKGROUND_JOB_QUEUE);

interface WorkerInternals {
  processNextJob(): Promise<boolean>;
  recoverStaleJobs(): Promise<void>;
}

// Above every production priority, so the real claimer always picks this file's row first.
const SPEC_CLAIM_PRIORITY = 1000;
const STALE_LOCK_AGE_MS = 2 * 60 * 60 * 1000;

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
const person = (n: number): string => `send-state-${n}@example.com`;
const people = (...ns: number[]): string[] => ns.map(person);

type MailOutcome = 'accept' | 'reject';

describe('newsletter send: ownership, resume position and status', () => {
  const db = (BaseRepository as any)._db;
  const controller = new NewslettersController();

  let tenantId: string;
  let userId: string;
  let campaignId: string;
  let newsletterId: string;
  /** Addresses SendGrid accepted, in order. */
  let accepted: string[];
  /** Addresses in requests SendGrid refused, in order. */
  let rejected: string[];

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    campaignId = rand();
    newsletterId = rand();
    accepted = [];
    rejected = [];
    const householdId = rand();
    const tagId = rand();
    const audit = { createdby_id: userId, updatedby_id: userId };

    mocks.allowance.mockReset();
    mocks.allowance.mockResolvedValue(PEOPLE_PER_BATCH);
    vi.spyOn(NewsletterPreflightService.prototype, 'assertNewsletterContentSendable').mockResolvedValue(
      undefined as never,
    );

    await db
      .insertInto('tenants')
      .values({ id: tenantId, name: 'Send State Tenant', subscription_plan: 'movement' })
      .execute();
    await db
      .insertInto('settings')
      .values([
        {
          tenant_id: tenantId,
          key: 'communications.default_from_email',
          value: JSON.stringify('news@send-state-test.org'),
        },
        { tenant_id: tenantId, key: 'communications.sendgrid_api_key', value: JSON.stringify('SG.test-key') },
      ])
      .execute();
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
        ...audit,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ id: campaignId, tenant_id: tenantId, admin_id: userId, name: 'Office', ...audit })
      .execute();
    await db
      .insertInto('households')
      .values({ id: householdId, tenant_id: tenantId, campaign_id: campaignId, ...audit })
      .execute();
    await db
      .insertInto('tags')
      .values({ id: tagId, tenant_id: tenantId, name: 'SendStateTag', ...audit })
      .execute();
    await db
      .insertInto('newsletters')
      .values({
        id: newsletterId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        name: 'Send state newsletter',
        subject: 'Hello',
        html_content: '<p>Hi</p>',
        segments: JSON.stringify(['SendStateTag']),
        status: 'queuing',
        ...audit,
      })
      .execute();

    for (const email of people(1, 2, 3, 4, 5, 6, 7, 8)) {
      const personId = rand();
      await db
        .insertInto('persons')
        .values({
          id: personId,
          tenant_id: tenantId,
          campaign_id: campaignId,
          household_id: householdId,
          first_name: 'Pat',
          last_name: 'Recipient',
          email,
          ...audit,
        })
        .execute();
      await db
        .insertInto('map_peoples_tags')
        .values({ tenant_id: tenantId, person_id: personId, tag_id: tagId, ...audit })
        .execute();
      await db
        .insertInto('campaign_subscriptions')
        .values({
          tenant_id: tenantId,
          campaign_id: campaignId,
          person_id: personId,
          email,
          status: 'subscribed',
          consent_source: 'import',
          consent_at: new Date(),
          ...audit,
        })
        .execute();
    }
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    for (const table of [
      'background_jobs',
      'notifications',
      'campaign_subscriptions',
      'map_peoples_tags',
      'persons',
      'households',
      'tags',
      'newsletter_send_log',
      'newsletters',
      'campaigns',
      'user_activity',
      'authusers',
      'settings',
    ]) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  /** Replaces SendGrid. `script` is read per request (1-based); requests past it are accepted. */
  function fakeSendGrid(
    script: MailOutcome[] = [],
    onRequest: (requestNumber: number) => Promise<void> = () => Promise.resolve(),
  ): void {
    let requests = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: { body: string }) => {
        requests += 1;
        const outcome = script[requests - 1] ?? 'accept';
        const body = JSON.parse(init.body) as { personalizations: { to: { email: string }[] }[] };
        const addresses = body.personalizations.map((p) => p.to[0]?.email ?? '');
        (outcome === 'accept' ? accepted : rejected).push(...addresses);
        await onRequest(requests);
        // 400 is permanent, so the mail service does not retry it in place.
        return outcome === 'accept' ? new Response(null, { status: 202 }) : new Response('refused', { status: 400 });
      }),
    );
  }

  /**
   * On the given call (1-based) SendGrid accepts the batch, but its answer is lost, so the job cannot
   * know whether these people were mailed. Every other call goes to the real mail service.
   */
  function loseAnswerOnCall(lostCall: number): void {
    const realSend = NewsletterEmailService.prototype.sendNewsletter;
    let calls = 0;
    vi.spyOn(NewsletterEmailService.prototype, 'sendNewsletter').mockImplementation(async function (
      this: NewsletterEmailService,
      options,
    ) {
      calls += 1;
      const isLost = calls === lostCall;
      const delivered = await realSend.call(this, options);
      if (isLost) throw new NewsletterSendError('connection lost while waiting for the answer', true);
      return delivered;
    });
  }

  async function insertSendJob(overrides: Record<string, unknown> = {}, payload: object = {}): Promise<string> {
    const row = await db
      .insertInto('background_jobs')
      .values({
        tenant_id: tenantId,
        queue: 'default',
        status: 'pending',
        payload: JSON.stringify({
          type: 'send-newsletter',
          tenantId,
          newsletterId,
          userId,
          offset: 0,
          deliveredCount: 0,
          cursor: null,
          ...payload,
        }),
        run_at: new Date(),
        priority: SPEC_CLAIM_PRIORITY,
        max_attempts: 3,
        ...overrides,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  }

  const internals = (): WorkerInternals => new BackgroundJobWorker() as unknown as WorkerInternals;

  /** Makes this tenant's waiting jobs runnable now and lets a fresh worker process one of them. */
  async function runNextJob(): Promise<void> {
    const waiting = await db
      .updateTable('background_jobs')
      .set({ run_at: new Date(), priority: SPEC_CLAIM_PRIORITY })
      .where('tenant_id', '=', tenantId)
      .where('status', '=', 'pending')
      // A pause also queues the emails that announce it; those are not what these tests run.
      .where(sql`payload->>'type'`, '=', 'send-newsletter')
      .returning('id')
      .execute();
    expect(waiting.length).toBeGreaterThan(0);
    expect(await internals().processNextJob()).toBe(true);
  }

  const readJobs = (): Promise<any[]> =>
    db
      .selectFrom('background_jobs')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where(sql`payload->>'type'`, '=', 'send-newsletter')
      .orderBy('id')
      .execute();
  const readNewsletter = (): Promise<any> =>
    db.selectFrom('newsletters').selectAll().where('id', '=', newsletterId).executeTakeFirstOrThrow();
  const setNewsletter = (values: object): Promise<unknown> =>
    db.updateTable('newsletters').set(values).where('id', '=', newsletterId).execute();

  /** What releaseInFlightJobs does to the row at a deploy. */
  const releaseJob = (id: string): Promise<unknown> =>
    db
      .updateTable('background_jobs')
      .set({ status: 'pending', locked_at: null, locked_by: null })
      .where('id', '=', id)
      .execute();
  const giveJobToAnotherWorker = (id: string): Promise<unknown> =>
    db
      .updateTable('background_jobs')
      .set({ status: 'processing', locked_at: new Date(), locked_by: 'another-worker' })
      .where('id', '=', id)
      .execute();

  describe('JOB-1: a worker that lost its job stops', () => {
    it('stops after the current batch when a deploy released the job, and the next worker sends only the rest', async () => {
      const jobId = await insertSendJob();
      fakeSendGrid([], (n) => (n === 1 ? releaseJob(jobId).then(() => undefined) : Promise.resolve()));

      await runNextJob();
      expect(accepted).toEqual(people(1, 2));
      expect((await readNewsletter()).status).toBe('sending');

      await runNextJob();
      expect(accepted).toEqual(people(1, 2, 3, 4, 5, 6, 7, 8));
      expect((await readNewsletter()).status).toBe('sent');
    });

    it('stops when another worker holds the job, even though its status is again "processing"', async () => {
      const jobId = await insertSendJob();
      let payloadAtTakeover: unknown;
      fakeSendGrid([], async (n) => {
        if (n !== 1) return;
        await giveJobToAnotherWorker(jobId);
        payloadAtTakeover = (await readJobs())[0].payload;
      });

      await runNextJob();

      expect(accepted).toEqual(people(1, 2));
      const [job] = await readJobs();
      expect(job.locked_by).toBe('another-worker');
      expect(job.payload).toEqual(payloadAtTakeover);
    });

    it('does not queue a continuation job once the job row belongs to someone else', async () => {
      const jobId = await insertSendJob();
      mocks.allowance.mockReset();
      mocks.allowance.mockResolvedValueOnce(PEOPLE_PER_BATCH).mockResolvedValue(0);
      fakeSendGrid([], (n) => (n === 1 ? releaseJob(jobId).then(() => undefined) : Promise.resolve()));

      await runNextJob();

      expect((await readJobs()).map((j) => String(j.id))).toEqual([jobId]);
    });

    it('control: still queues one continuation job while the job row is its own', async () => {
      const jobId = await insertSendJob();
      mocks.allowance.mockReset();
      mocks.allowance.mockResolvedValueOnce(PEOPLE_PER_BATCH).mockResolvedValueOnce(0);
      mocks.allowance.mockResolvedValue(PEOPLE_PER_BATCH);
      fakeSendGrid();

      await runNextJob();
      const jobs = await readJobs();
      expect(jobs.map((j) => j.status)).toEqual(['completed', 'pending']);
      expect(String(jobs[0].id)).toBe(jobId);
      expect(jobs[1].payload).toMatchObject({ offset: 2, cursor: person(2) });

      await runNextJob();
      expect(accepted).toEqual(people(1, 2, 3, 4, 5, 6, 7, 8));
    });

    it('does not pause the newsletter when its failed job already belongs to another worker', async () => {
      const jobId = await insertSendJob({ max_attempts: 1 });
      fakeSendGrid(['reject'], () => giveJobToAnotherWorker(jobId).then(() => undefined));

      await runNextJob();

      expect((await readNewsletter()).status).toBe('sending');
    });
  });

  describe('MAIL-2: resuming after a permanent failure', () => {
    it('stores the delivered position after every batch', async () => {
      await insertSendJob({ max_attempts: 1 });
      const positions: unknown[] = [];
      fakeSendGrid([], async () => {
        const row = await readNewsletter();
        positions.push([Number(row.send_offset ?? 0), row.send_cursor, Number(row.delivered_count)]);
      });

      await runNextJob();

      // Read during each request, so each entry is what the previous batch left behind.
      expect(positions).toEqual([
        [0, null, 0],
        [2, person(2), 2],
        [4, person(4), 4],
        [6, person(6), 6],
      ]);
    });

    it('resumes with exactly the people who received nothing when SendGrid refused their batches', async () => {
      await insertSendJob({ max_attempts: 2 });
      // Attempt 1 delivers 1-2 and has 3-4 refused; attempt 2 has 3-4 refused again and gives up.
      fakeSendGrid(['accept', 'reject', 'reject']);

      await runNextJob();
      await runNextJob();
      expect(accepted).toEqual(people(1, 2));
      expect(rejected).toEqual(people(3, 4, 3, 4));
      expect(await readNewsletter()).toMatchObject({ status: 'paused', send_cursor: person(2) });

      accepted = [];
      await controller.sendNewsletter(tenantId, newsletterId, userId);
      await runNextJob();

      expect(accepted).toEqual(people(3, 4, 5, 6, 7, 8));
      const sent = await readNewsletter();
      expect(sent.status).toBe('sent');
      expect(Number(sent.delivered_count)).toBe(8);
    });

    it('keeps refused people in the resume when the workspace is blocked before the retry sends anything', async () => {
      await insertSendJob();
      fakeSendGrid(['accept', 'reject']);
      await runNextJob();
      await db.updateTable('tenants').set({ sending_paused_at: new Date() }).where('id', '=', tenantId).execute();
      await runNextJob();
      expect(await readNewsletter()).toMatchObject({ status: 'paused', send_cursor: person(2) });

      await db.updateTable('tenants').set({ sending_paused_at: null }).where('id', '=', tenantId).execute();
      accepted = [];
      await controller.sendNewsletter(tenantId, newsletterId, userId);
      await runNextJob();

      expect(accepted).toEqual(people(3, 4, 5, 6, 7, 8));
    });

    it('does not mail a batch again when it is unknown whether SendGrid accepted it', async () => {
      await insertSendJob({ max_attempts: 1 });
      fakeSendGrid();
      const realSend = NewsletterEmailService.prototype.sendNewsletter;
      let calls = 0;
      vi.spyOn(NewsletterEmailService.prototype, 'sendNewsletter').mockImplementation(function (
        this: NewsletterEmailService,
        options,
      ) {
        calls += 1;
        return calls === 2
          ? Promise.reject(new Error('connection lost while waiting for the answer'))
          : realSend.call(this, options);
      });

      await runNextJob();
      expect(await readNewsletter()).toMatchObject({ status: 'paused', send_cursor: person(4) });

      accepted = [];
      await controller.sendNewsletter(tenantId, newsletterId, userId);
      await runNextJob();

      expect(accepted).toEqual(people(5, 6, 7, 8));
    });

    it('does not mail the batch that was in flight at a crash, on the retry or on a later resume', async () => {
      // 3-4 were claimed in the job payload, and the process died before recording the outcome.
      await setNewsletter({ status: 'sending', send_offset: 2, send_cursor: person(2), delivered_count: 2 });
      await insertSendJob({ max_attempts: 1 }, { offset: 4, cursor: person(4), deliveredCount: 2 });
      fakeSendGrid(['reject']);

      await runNextJob();
      expect(rejected).toEqual(people(5, 6));
      expect(await readNewsletter()).toMatchObject({ status: 'paused', send_cursor: person(4) });

      await controller.sendNewsletter(tenantId, newsletterId, userId);
      await runNextJob();
      expect(accepted).toEqual(people(5, 6, 7, 8));
    });

    it('pauses the newsletter for resume when its job is given up after repeated crashes', async () => {
      await setNewsletter({ status: 'sending', send_offset: 2, send_cursor: person(2), delivered_count: 2 });
      await insertSendJob(
        {
          status: 'processing',
          attempts: 3,
          locked_by: 'dead-worker',
          locked_at: new Date(Date.now() - STALE_LOCK_AGE_MS),
        },
        { offset: 4, cursor: person(4), deliveredCount: 2 },
      );

      await internals().recoverStaleJobs();

      expect((await readJobs())[0].status).toBe('failed');
      expect(await readNewsletter()).toMatchObject({ status: 'paused', send_cursor: person(4) });
    });
  });

  describe('automatic retry of a batch', () => {
    const ALL = people(1, 2, 3, 4, 5, 6, 7, 8);

    it('mails everyone once when the only batch is refused once', async () => {
      mocks.allowance.mockResolvedValue(ALL.length);
      await insertSendJob();
      fakeSendGrid(['reject']);

      await runNextJob();
      expect(accepted).toEqual([]);
      expect(await readNewsletter()).toMatchObject({ status: 'sending', send_cursor: null });

      await runNextJob();
      expect(accepted).toEqual(ALL);
      const row = await readNewsletter();
      expect(row.status).toBe('sent');
      expect(Number(row.delivered_count)).toBe(ALL.length);
    });

    it('mails everyone once when a later batch is refused once', async () => {
      await insertSendJob();
      fakeSendGrid(['accept', 'reject']);

      await runNextJob();
      expect((await readJobs())[0].error).toContain('2 recipients not mailed, and sent to again on job retry');
      await runNextJob();

      expect(rejected).toEqual(people(3, 4));
      expect(accepted).toEqual(ALL);
      const row = await readNewsletter();
      expect(row.status).toBe('sent');
      expect(Number(row.delivered_count)).toBe(ALL.length);
    });

    it('ends paused, before the refused batch, when every attempt is refused', async () => {
      await insertSendJob({ max_attempts: 3 });
      fakeSendGrid(['accept', 'reject', 'reject', 'reject']);

      await runNextJob();
      await runNextJob();
      await runNextJob();

      expect(accepted).toEqual(people(1, 2));
      expect(rejected).toEqual(people(3, 4, 3, 4, 3, 4));
      expect((await readJobs()).map((j) => j.status)).toEqual(['failed']);
      const row = await readNewsletter();
      expect(row).toMatchObject({ status: 'paused', send_cursor: person(2) });
      expect(Number(row.send_offset)).toBe(2);
    });

    it('does not mail a batch again when its outcome is unknown', async () => {
      await insertSendJob();
      fakeSendGrid();
      loseAnswerOnCall(2);

      await runNextJob();
      expect((await readJobs())[0].error).toContain('2 recipients skipped on job retry');
      await runNextJob();

      expect(accepted).toEqual(ALL);
      expect((await readNewsletter()).status).toBe('sent');
    });

    it('skips the unknown batch and retries the refused one when one follows the other', async () => {
      await insertSendJob();
      // Request 2 (3-4) is accepted but its answer is lost; request 3 (5-6) is refused.
      fakeSendGrid(['accept', 'accept', 'reject']);
      loseAnswerOnCall(2);

      await runNextJob();
      await runNextJob();
      expect(rejected).toEqual(people(5, 6));
      expect(await readNewsletter()).toMatchObject({ status: 'sending', send_cursor: person(4) });

      await runNextJob();
      expect(accepted).toEqual(ALL);
      expect((await readNewsletter()).status).toBe('sent');
    });

    it('stops retrying a refused batch once the outcome of its retry is unknown', async () => {
      await insertSendJob();
      // 3-4 are refused first; on the retry they are accepted but the answer is lost.
      fakeSendGrid(['accept', 'reject']);
      loseAnswerOnCall(3);

      await runNextJob();
      await runNextJob();
      await runNextJob();

      expect(accepted).toEqual(ALL);
      expect((await readNewsletter()).status).toBe('sent');
    });

    it('skips a refused batch when the refusal could not be recorded on the job', async () => {
      const jobId = await insertSendJob();
      // The job is released before the refusal arrives, as if the process had died right there.
      fakeSendGrid(['accept', 'reject'], (n) =>
        n === 2 ? releaseJob(jobId).then(() => undefined) : Promise.resolve(),
      );

      await runNextJob();
      await runNextJob();

      expect(accepted).toEqual(people(1, 2, 5, 6, 7, 8));
    });

    it('hands the refused batch to the continuation job when the retry meets the send cap', async () => {
      await insertSendJob();
      fakeSendGrid(['accept', 'reject']);
      await runNextJob();

      mocks.allowance.mockResolvedValueOnce(0);
      await runNextJob();
      const jobs = await readJobs();
      expect(jobs.map((j) => j.status)).toEqual(['completed', 'pending']);
      expect(jobs[1].payload).toMatchObject({ offset: 2, cursor: person(2), deliveredCount: 2 });
      expect(jobs[1].payload).not.toHaveProperty('claimFailed');

      await runNextJob();
      expect(accepted).toEqual(ALL);
    });

    it('does not retry a refused batch that another unfinished job has claimed', async () => {
      await setNewsletter({ status: 'sending', send_offset: 2, send_cursor: person(2), delivered_count: 2 });
      const claimed = { offset: 4, cursor: person(4), deliveredCount: 2 };
      await insertSendJob({}, { ...claimed, claimFailed: true });
      await insertSendJob({ status: 'processing', locked_at: new Date(), locked_by: 'another-worker' }, claimed);
      fakeSendGrid();

      await runNextJob();

      expect(accepted).toEqual([]);
    });
  });

  describe('resuming with nobody left to mail', () => {
    beforeEach(async () => {
      await setNewsletter({ status: 'paused', send_offset: 8, send_cursor: person(8), delivered_count: 8 });
      fakeSendGrid();
    });

    it('marks the newsletter sent without mailing anyone', async () => {
      await controller.sendNewsletter(tenantId, newsletterId, userId);
      await runNextJob();

      expect(accepted).toEqual([]);
      const row = await readNewsletter();
      expect(row.status).toBe('sent');
      expect(Number(row.total_recipients)).toBe(8);
    });

    it('does the same when the whole audience has left its lists since the pause', async () => {
      await db.deleteFrom('map_peoples_tags').where('tenant_id', '=', tenantId).execute();

      await controller.sendNewsletter(tenantId, newsletterId, userId);
      await runNextJob();

      expect(accepted).toEqual([]);
      expect((await readNewsletter()).status).toBe('sent');
    });
  });

  it('gives the newsletters list the resume position, so it can say how many people are left', async () => {
    await setNewsletter({ status: 'paused', send_offset: 2, send_cursor: person(2), total_recipients: 8 });

    const { rows } = await controller.getAllWithCounts(tenantId);

    expect(rows).toEqual([expect.objectContaining({ id: newsletterId, total_recipients: 8, send_offset: 2 })]);
  });

  it('counts the people left from the resume position, not from the audience size', async () => {
    // 1 and 2 were mailed and then left the audience, so it now has 6 people and all 6 are unmailed.
    await setNewsletter({ status: 'paused', send_offset: 2, send_cursor: person(2), delivered_count: 2 });
    await db
      .deleteFrom('campaign_subscriptions')
      .where('tenant_id', '=', tenantId)
      .where('email', 'in', people(1, 2))
      .execute();

    const claimed = await controller.sendNewsletter(tenantId, newsletterId, userId);

    expect(Number(claimed.total_recipients) - Number(claimed.send_offset)).toBe(6);
  });

  describe('a scheduled newsletter whose send job starts late', () => {
    const SIX_HOURS_MS = 6 * 60 * 60 * 1000;
    const NOW = new Date('2026-06-01T12:00:00.000Z');
    const plannedAgo = (ms: number): string => new Date(NOW.getTime() - ms).toISOString();
    const readNotices = (): Promise<any[]> =>
      db.selectFrom('notifications').select(['user_id', 'title']).where('tenant_id', '=', tenantId).execute();

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'], now: NOW });
      fakeSendGrid();
    });
    afterEach(() => vi.useRealTimers());

    it('is sent when it is exactly six hours late', async () => {
      await insertSendJob({}, { scheduledFor: plannedAgo(SIX_HOURS_MS) });
      await runNextJob();
      expect(accepted).toEqual(people(1, 2, 3, 4, 5, 6, 7, 8));
    });

    it('is not sent when it is later: it goes back to draft and the person who scheduled it is told', async () => {
      await setNewsletter({ send_date: new Date(plannedAgo(SIX_HOURS_MS + 1)), send_offset: 0 });
      await insertSendJob({}, { scheduledFor: plannedAgo(SIX_HOURS_MS + 1) });
      await runNextJob();

      expect(accepted).toEqual([]);
      expect(await readNewsletter()).toMatchObject({ status: 'draft', send_date: null, send_offset: null });
      expect(await readNotices()).toEqual([{ user_id: userId, title: 'Scheduled newsletter not sent' }]);
    });

    it('is sent when it was sent with "Send now", however long the job waited', async () => {
      await setNewsletter({ send_date: new Date(plannedAgo(30 * 24 * 60 * 60 * 1000)) });
      await insertSendJob();
      await runNextJob();
      expect(accepted).toEqual(people(1, 2, 3, 4, 5, 6, 7, 8));
    });

    it('goes on after a wait for the sending limits, even when it had mailed nobody before the wait', async () => {
      mocks.allowance.mockResolvedValueOnce(0);
      await insertSendJob({}, { scheduledFor: plannedAgo(0) });
      await runNextJob();
      expect(accepted).toEqual([]);

      vi.setSystemTime(NOW.getTime() + SIX_HOURS_MS + 60_000);
      await runNextJob();
      expect(accepted).toEqual(people(1, 2, 3, 4, 5, 6, 7, 8));
      expect((await readNewsletter()).status).toBe('sent');
    });

    it('goes on after a batch that SendGrid refused', async () => {
      vi.unstubAllGlobals();
      fakeSendGrid(['reject']);
      await insertSendJob({}, { scheduledFor: plannedAgo(0) });
      await runNextJob();
      expect(rejected).toEqual(people(1, 2));

      vi.setSystemTime(NOW.getTime() + SIX_HOURS_MS + 60_000);
      await runNextJob();
      expect(accepted).toEqual(people(1, 2, 3, 4, 5, 6, 7, 8));
    });
  });

  describe('N-7: the newsletter status is respected', () => {
    it.each(['paused', 'archived'])('stops a running send when the newsletter becomes %s', async (status) => {
      await insertSendJob();
      fakeSendGrid([], (n) => (n === 1 ? setNewsletter({ status }).then(() => undefined) : Promise.resolve()));

      await runNextJob();

      expect(accepted).toEqual(people(1, 2));
      const row = await readNewsletter();
      expect(row.status).toBe(status);
      // The batch that was already with SendGrid counts as delivered.
      if (status === 'paused') expect(row.send_cursor).toBe(person(2));
      expect((await readJobs()).map((j) => j.status)).toEqual(['completed']);
    });

    it.each(['paused', 'archived'])('does not overwrite %s with "sent" when it was the last batch', async (status) => {
      await setNewsletter({ status: 'sending', send_offset: 6, send_cursor: person(6), delivered_count: 6 });
      await insertSendJob({}, { offset: 6, cursor: person(6), deliveredCount: 6 });
      fakeSendGrid([], () => setNewsletter({ status }).then(() => undefined));

      await runNextJob();

      expect(accepted).toEqual(people(7, 8));
      expect((await readNewsletter()).status).toBe(status);
      const activity = await db.selectFrom('user_activity').select('id').where('tenant_id', '=', tenantId).execute();
      expect(activity).toEqual([]);
    });

    it('does not start a leftover job for a newsletter that is paused', async () => {
      await setNewsletter({ status: 'paused', send_offset: 2, send_cursor: person(2) });
      await insertSendJob({}, { offset: 2, cursor: person(2), deliveredCount: 2 });
      fakeSendGrid();

      await runNextJob();

      expect(accepted).toEqual([]);
      expect((await readNewsletter()).status).toBe('paused');
    });

    it('refuses to send an archived newsletter', async () => {
      await setNewsletter({ status: 'archived' });

      await expect(controller.sendNewsletter(tenantId, newsletterId, userId)).rejects.toBeInstanceOf(BadRequestError);

      expect((await readNewsletter()).status).toBe('archived');
      expect(await readJobs()).toEqual([]);
    });

    it('refuses the claim when the newsletter is archived while the send checks are running', async () => {
      await setNewsletter({ status: 'draft' });
      vi.mocked(NewsletterPreflightService.prototype.assertNewsletterContentSendable).mockImplementationOnce(
        () => setNewsletter({ status: 'archived' }) as never,
      );

      await expect(controller.sendNewsletter(tenantId, newsletterId, userId)).rejects.toBeInstanceOf(ConflictError);

      expect((await readNewsletter()).status).toBe('archived');
      expect(await readJobs()).toEqual([]);
    });

    it.each(['archived', 'sending'])(
      'a scheduled newsletter that became %s is not put back to draft when its scheduled send is refused',
      async (status) => {
        await setNewsletter({ status: 'scheduled', send_date: new Date(Date.now() - STALE_LOCK_AGE_MS) });
        // The cron reads every workspace. Anything that is not this test's row is reported as already
        // claimed, which the cron skips without writing.
        vi.spyOn(NewslettersController.prototype, 'sendNewsletter').mockImplementation(async (_tenant, id) => {
          if (id !== newsletterId) throw new ConflictError('not this test');
          await setNewsletter({ status });
          throw new BadRequestError('refused');
        });

        await handleProcessScheduledNewsletters(db);

        expect((await readNewsletter()).status).toBe(status);
        const notices = await db.selectFrom('notifications').select('id').where('tenant_id', '=', tenantId).execute();
        expect(notices).toEqual([]);
      },
    );

    // mail-jobs-4: the cron reads all due rows first, so a row can change before its turn comes.
    describe('a schedule the user changes while the cron is running', () => {
      const PAST = new Date(Date.now() - 60_000);
      const NEXT_WEEK = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

      /** Runs the real send for this test's newsletter only; the cron reads every workspace. */
      async function runCron(): Promise<void> {
        const realSend = NewslettersController.prototype.sendNewsletter;
        vi.spyOn(NewslettersController.prototype, 'sendNewsletter').mockImplementation(function (
          this: NewslettersController,
          ...args
        ) {
          return args[1] === newsletterId
            ? realSend.apply(this, args)
            : Promise.reject(new ConflictError('not this test'));
        });
        await handleProcessScheduledNewsletters(db);
      }

      const duringChecks = (change: () => Promise<unknown>): void => {
        vi.mocked(NewsletterPreflightService.prototype.assertNewsletterContentSendable).mockImplementationOnce(
          change as never,
        );
      };

      const readNotices = (): Promise<unknown[]> =>
        db.selectFrom('notifications').select('id').where('tenant_id', '=', tenantId).execute();

      beforeEach(() => setNewsletter({ status: 'scheduled', send_date: PAST }));

      it('control: an unchanged due newsletter is queued', async () => {
        await runCron();

        expect((await readNewsletter()).status).toBe('queuing');
        const jobs = await readJobs();
        expect(jobs).toHaveLength(1);
        // The job checks again how late it is when it starts.
        expect(jobs[0].payload.scheduledFor).toBe(PAST.toISOString());
      });

      it('"Send now" on a scheduled newsletter does not name the planned time', async () => {
        await controller.sendNewsletter(tenantId, newsletterId, userId);
        const jobs = await readJobs();
        expect(jobs).toHaveLength(1);
        expect(jobs[0].payload).not.toHaveProperty('scheduledFor');
      });

      it.each([
        ['cancelled', { status: 'draft', send_date: null }],
        ['moved to next week', { status: 'scheduled', send_date: NEXT_WEEK }],
      ])('is not sent when it is %s during the send checks', async (_case, change) => {
        duringChecks(() => setNewsletter(change));

        await runCron();

        expect(await readNewsletter()).toMatchObject(change);
        expect(await readJobs()).toEqual([]);
        expect(await readNotices()).toEqual([]);
      });

      it.each([
        ['cancelled', { status: 'draft', send_date: null }],
        ['moved to next week', { status: 'scheduled', send_date: NEXT_WEEK }],
      ])('is not even checked when it was %s before its turn', async (_case, change) => {
        await setNewsletter(change);

        await expect(
          controller.sendNewsletter(tenantId, newsletterId, userId, { onlyIfDueAt: new Date() }),
        ).rejects.toBeInstanceOf(ConflictError);

        expect(NewsletterPreflightService.prototype.assertNewsletterContentSendable).not.toHaveBeenCalled();
        expect(await readNewsletter()).toMatchObject(change);
        expect(await readJobs()).toEqual([]);
      });

      it('keeps its new date when the send is refused after it was moved', async () => {
        duringChecks(async () => {
          await setNewsletter({ send_date: NEXT_WEEK });
          throw new BadRequestError('refused');
        });

        await runCron();

        expect(await readNewsletter()).toMatchObject({ status: 'scheduled', send_date: NEXT_WEEK });
        expect(await readNotices()).toEqual([]);
      });

      it('control: "Send now" still sends a newsletter scheduled for later', async () => {
        await setNewsletter({ send_date: NEXT_WEEK });

        await controller.sendNewsletter(tenantId, newsletterId, userId);

        expect((await readNewsletter()).status).toBe('queuing');
        expect(await readJobs()).toHaveLength(1);
      });
    });
  });
});
