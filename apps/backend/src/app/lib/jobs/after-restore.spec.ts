import { sql } from 'kysely';
import { beforeEach, describe, expect, it } from 'vitest';

import { useTestTransaction } from '../test-utils/db-test-isolation';
import { prepareRestoredQueue } from './after-restore';
import { parseAfterRestoreArgs } from './after-restore-args';

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 1000000);

const STOPPED_AT = new Date('2026-01-31T14:05:00.000Z');
const ONE_MS_LATER = new Date(STOPPED_AT.getTime() + 1);
const RESTORED_TO = new Date('2026-01-31T13:00:00.000Z');

describe('prepareRestoredQueue', () => {
  const ctx = useTestTransaction();
  let tenantId: string;
  let userId: string;
  let campaignId: string;

  const audit = () => ({ tenant_id: tenantId, createdby_id: userId, updatedby_id: userId });

  const run = (apply: boolean, restoredTo = STOPPED_AT) =>
    prepareRestoredQueue(ctx.trx, { workersStoppedAt: STOPPED_AT, restoredTo, apply });

  const setLastBeat = (beat_at: Date) =>
    ctx.trx
      .insertInto('ops_heartbeats')
      .values({ name: 'ops_watchdog', beat_at })
      .onConflict((oc) => oc.column('name').doUpdateSet({ beat_at }))
      .execute();

  const addJob = async (
    payload: Record<string, unknown>,
    run_at: Date = STOPPED_AT,
    status: 'pending' | 'processing' | 'failed' = 'pending',
  ): Promise<string> => {
    const row = await ctx.trx
      .insertInto('background_jobs')
      .values({ tenant_id: tenantId, queue: 'default', status, run_at, payload: JSON.stringify(payload) })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  };

  const job = (id: string) =>
    ctx.trx
      .selectFrom('background_jobs')
      .select(['status', 'payload', 'error'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow();

  const addNewsletter = async (status: string, send_date: Date | null): Promise<string> => {
    const id = rand();
    await ctx.trx
      .insertInto('newsletters')
      .values({
        ...audit(),
        id,
        campaign_id: campaignId,
        name: `Newsletter ${id}`,
        subject: 'Hello',
        html_content: '<p>Hi</p>',
        status,
        send_date,
      })
      .execute();
    return id;
  };

  const newsletter = (id: string) =>
    ctx.trx
      .selectFrom('newsletters')
      .select(['status', 'send_date', 'send_cursor'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', id)
      .executeTakeFirstOrThrow();

  const addAutomation = async (
    trigger_type: 'tag_added' | 'date_arrives' | 'supporter_lapsed' | 'task_sla_breach',
    status: 'active' | 'paused' = 'active',
  ): Promise<string> => {
    const id = rand();
    await ctx.trx
      .insertInto('workflows')
      .values({ ...audit(), id, name: `Automation ${id}`, trigger_type, status })
      .execute();
    return id;
  };

  const automationStatus = async (id: string) =>
    (
      await ctx.trx
        .selectFrom('workflows')
        .select('status')
        .where('tenant_id', '=', tenantId)
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
    ).status;

  const enroll = async (workflow_id: string, next_run_at: Date): Promise<string> => {
    const household = await ctx.trx
      .insertInto('households')
      .values({ ...audit(), campaign_id: campaignId })
      .returning('id')
      .executeTakeFirstOrThrow();
    const person = await ctx.trx
      .insertInto('persons')
      .values({ ...audit(), campaign_id: campaignId, household_id: household.id, first_name: 'Pat' })
      .returning('id')
      .executeTakeFirstOrThrow();
    const row = await ctx.trx
      .insertInto('workflow_enrollments')
      .values({ tenant_id: tenantId, workflow_id, person_id: person.id, status: 'active', next_run_at })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  };

  const enrollment = (id: string) =>
    ctx.trx
      .selectFrom('workflow_enrollments')
      .select(['status', 'next_run_at'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', id)
      .executeTakeFirstOrThrow();

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    campaignId = rand();
    await ctx.trx.insertInto('tenants').values({ id: tenantId, name: 'Restored' }).execute();
    await ctx.trx
      .insertInto('authusers')
      .values({
        ...audit(),
        id: userId,
        email: `owner-${userId}@example.com`,
        password: 'password',
        first_name: 'Olive',
        last_name: 'Tester',
        role: 'owner',
        verified: true,
      })
      .execute();
    await ctx.trx
      .insertInto('campaigns')
      .values({ ...audit(), id: campaignId, admin_id: userId, name: 'Office', kind: 'office' })
      .execute();
    await setLastBeat(RESTORED_TO);
  });

  it.each(['send-transactional-email', 'send-sms', 'send-automation-email', 'zapier_trigger'])(
    'ends a %s job that was due when the workers stopped, and keeps one that was due later',
    async (type) => {
      const done = await addJob({ type });
      const later = await addJob({ type }, ONE_MS_LATER);
      const report = await run(true);

      expect(report.droppedJobs.find((row) => row.type === type)?.count).toBeGreaterThanOrEqual(1);
      expect(await job(done)).toMatchObject({ status: 'completed', error: expect.stringContaining('restored') });
      expect(await job(later)).toMatchObject({ status: 'pending', error: null });
    },
  );

  it('ends a job that a worker held at the restored moment, and leaves a failed one as it is', async () => {
    const held = await addJob({ type: 'send-sms' }, STOPPED_AT, 'processing');
    const failed = await addJob({ type: 'send-sms' }, STOPPED_AT, 'failed');
    await run(true);

    expect((await job(held)).status).toBe('completed');
    expect((await job(failed)).status).toBe('failed');
  });

  it('keeps the work that sends nothing', async () => {
    const id = await addJob({ type: 'refresh_list', tenant_id: tenantId });
    await run(true);
    expect(await job(id)).toMatchObject({ status: 'pending', payload: { type: 'refresh_list' } });
  });

  it('still makes the receipts that are missing, but without an email', async () => {
    const receipt = { type: 'render-receipt-pdf', tenant_id: tenantId, receipt_id: '7', email: true };
    const acknowledgement = {
      type: 'issue-donation-acknowledgement',
      tenant_id: tenantId,
      donation_id: '8',
      user_id: userId,
    };
    const receiptJob = await addJob(receipt);
    const acknowledgementJob = await addJob(acknowledgement);
    const laterJob = await addJob(receipt, ONE_MS_LATER);
    await run(true);

    expect(await job(receiptJob)).toMatchObject({ status: 'pending', payload: { ...receipt, email: false } });
    expect(await job(acknowledgementJob)).toEqual({
      status: 'pending',
      error: null,
      payload: { type: 'backfill-donation-acknowledgements', tenant_id: tenantId, user_id: userId },
    });
    expect((await job(laterJob)).payload).toEqual(receipt);
  });

  it('marks a newsletter as sent when it was planned before the workers stopped, and keeps a later one', async () => {
    const due = await addNewsletter('scheduled', STOPPED_AT);
    const later = await addNewsletter('scheduled', ONE_MS_LATER);
    const draft = await addNewsletter('draft', null);
    await run(true);

    expect(await newsletter(due)).toMatchObject({ status: 'sent', send_date: STOPPED_AT });
    expect(await newsletter(later)).toMatchObject({ status: 'scheduled', send_date: ONE_MS_LATER });
    expect((await newsletter(draft)).status).toBe('draft');
  });

  it('does not continue a newsletter that was being sent, unless its next part was due later', async () => {
    const going = await addNewsletter('sending', null);
    const waiting = await addNewsletter('sending', null);
    const send = (newsletterId: string) => ({ type: 'send-newsletter', tenantId, newsletterId, userId });
    const goingJob = await addJob(send(going));
    const waitingJob = await addJob(send(waiting), ONE_MS_LATER);
    await run(true);

    expect(await newsletter(going)).toMatchObject({ status: 'sent', send_cursor: null });
    expect((await newsletter(going)).send_date).not.toBeNull();
    expect((await job(goingJob)).status).toBe('completed');
    expect((await newsletter(waiting)).status).toBe('sending');
    expect((await job(waitingJob)).status).toBe('pending');
  });

  it('takes out of an automation the people whose step was due, and keeps the others', async () => {
    const automation = await addAutomation('tag_added');
    const switchedOff = await addAutomation('tag_added', 'paused');
    const due = await enroll(automation, STOPPED_AT);
    const later = await enroll(automation, ONE_MS_LATER);
    const notRun = await enroll(switchedOff, STOPPED_AT);
    const report = await run(true);

    expect(report.endedEnrollments).toContainEqual(expect.objectContaining({ workflow_id: automation, count: 1 }));
    expect(await enrollment(due)).toEqual({ status: 'cancelled', next_run_at: null });
    expect(await enrollment(later)).toEqual({ status: 'active', next_run_at: ONE_MS_LATER });
    expect(await enrollment(notRun)).toEqual({ status: 'active', next_run_at: STOPPED_AT });
    expect(await automationStatus(automation)).toBe('active');
  });

  it.each(['date_arrives', 'supporter_lapsed', 'task_sla_breach'] as const)(
    'switches off an automation that starts on %s',
    async (trigger) => {
      const id = await addAutomation(trigger);
      const report = await run(true);
      expect(report.pausedAutomations.map((row) => row.id)).toContain(id);
      expect(await automationStatus(id)).toBe('paused');
    },
  );

  it('changes nothing without the instruction to do so, and reports the same', async () => {
    const jobId = await addJob({ type: 'send-sms' });
    const newsletterId = await addNewsletter('scheduled', STOPPED_AT);
    const automation = await addAutomation('date_arrives');
    const person = await enroll(automation, STOPPED_AT);
    const listed = await run(false);

    expect((await job(jobId)).status).toBe('pending');
    expect((await newsletter(newsletterId)).status).toBe('scheduled');
    expect(await automationStatus(automation)).toBe('active');
    expect((await enrollment(person)).status).toBe('active');
    expect(await run(true)).toEqual(listed);
  });

  it('finds nothing more the second time', async () => {
    await addJob({ type: 'send-sms' });
    await addJob({ type: 'render-receipt-pdf', tenant_id: tenantId, receipt_id: '7', email: true });
    await addNewsletter('scheduled', STOPPED_AT);
    await enroll(await addAutomation('date_arrives'), STOPPED_AT);
    await run(true);

    expect(await run(true)).toEqual({
      droppedJobs: [],
      documentsWithoutEmail: 0,
      newsletters: [],
      endedEnrollments: [],
      pausedAutomations: [],
    });
  });

  it('refuses a database that workers have used since, and changes nothing in it', async () => {
    const id = await addJob({ type: 'send-sms' });
    await setLastBeat(ONE_MS_LATER);
    await expect(run(true)).rejects.toThrow('Job workers used this database');
    expect((await job(id)).status).toBe('pending');

    await setLastBeat(STOPPED_AT);
    await run(true);
    expect((await job(id)).status).toBe('completed');
  });

  it('refuses the old database, whose workers ran until they were stopped', async () => {
    const id = await addJob({ type: 'send-sms' });
    const lastBeat = new Date(STOPPED_AT.getTime() - 60_000);
    await setLastBeat(lastBeat);
    await expect(run(true, new Date(lastBeat.getTime() - 1))).rejects.toThrow('Job workers used this database');
    expect((await job(id)).status).toBe('pending');

    await run(true, lastBeat);
    expect((await job(id)).status).toBe('completed');
  });

  it('refuses a time in the future', async () => {
    const workersStoppedAt = new Date(Date.now() + 60_000);
    await expect(
      prepareRestoredQueue(ctx.trx, { workersStoppedAt, restoredTo: STOPPED_AT, apply: true }),
    ).rejects.toThrow('in the past');
  });

  it('leaves the recurring jobs waiting', async () => {
    const recurring = await addJob({ type: 'ops_watchdog' });
    await run(true);
    const { rows } = await sql<{ status: string }>`
      SELECT status FROM background_jobs WHERE id = ${recurring}`.execute(ctx.trx);
    expect(rows).toEqual([{ status: 'pending' }]);
  });
});

describe('parseAfterRestoreArgs', () => {
  const restored = ['--restored-to', '2026-01-31T13:00:00Z'];
  const time = [...restored, '--workers-stopped-at', '2026-01-31T14:05:00Z'];
  const restoredTo = new Date('2026-01-31T13:00:00Z');

  it('only lists unless --apply is given', () => {
    expect(parseAfterRestoreArgs(time)).toEqual({ workersStoppedAt: STOPPED_AT, restoredTo, apply: false });
    expect(parseAfterRestoreArgs([...time, '--apply'])).toEqual({
      workersStoppedAt: STOPPED_AT,
      restoredTo,
      apply: true,
    });
  });

  it.each([
    [[]],
    [['--apply']],
    [restored],
    [['--workers-stopped-at', '2026-01-31T14:05:00Z']],
    [[...restored, '--workers-stopped-at']],
    [[...restored, '--workers-stopped-at', '2026-01-31T14:05:00']],
    [[...restored, '--workers-stopped-at', '2026-01-31T14:05:00-05:00']],
    [[...restored, '--workers-stopped-at', '2026-13-31T14:05:00Z']],
    [[...time, '--aply']],
  ])('refuses %j', (args) => {
    expect(() => parseAfterRestoreArgs(args)).toThrow();
  });
});
