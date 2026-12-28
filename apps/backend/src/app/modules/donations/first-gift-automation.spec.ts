import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { executeJob } from '../../jobs/job-handlers';
import { BaseRepository } from '../../lib/base.repo';
import { WorkflowEnrollmentsRepo } from '../workflows/repositories/workflow-enrollments.repo';
import { DonationsRepo } from './repositories/donations.repo';
import { DonationsService } from './services/donations.service';

/**
 * The "Donation recorded" automation (REVIEW12 items 120 and 156). The gift is stored together with a
 * job, and the job starts the automation. Real database and real event subscribers; the job is run
 * here by its id, so nothing takes other specs' jobs from the shared queue.
 */
const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 1000000);

describe('the automation started by a donor’s first gift', () => {
  const donations = new DonationsService();
  let tenantId: string;
  let userId: string;
  let campaignId: string;
  let householdId: string;
  let personId: string;
  let workflowId: string;
  let audit: { createdby_id: string; updatedby_id: string };

  async function addPerson(first_name: string): Promise<string> {
    const row = await db
      .insertInto('persons')
      .values({ tenant_id: tenantId, campaign_id: campaignId, household_id: householdId, first_name, ...audit })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  }

  async function addAutomation(): Promise<string> {
    const workflow = await db
      .insertInto('workflows')
      .values({
        tenant_id: tenantId,
        name: 'Thank a donor',
        trigger_type: 'donation_recorded',
        status: 'active',
        ...audit,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .insertInto('workflow_steps')
      .values({
        tenant_id: tenantId,
        workflow_id: workflow.id,
        step_number: 1,
        kind: 'wait',
        config: '{}',
        delay_days: 5,
        delay_unit: 'days',
      })
      .execute();
    return String(workflow.id);
  }

  beforeEach(async () => {
    [tenantId, userId, campaignId] = [rand(), rand(), rand()];
    audit = { createdby_id: userId, updatedby_id: userId };
    await db
      .insertInto('tenants')
      .values({ id: tenantId, name: 'First Gift', subscription_plan: 'grassroots' })
      .execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `first-gift-${userId}@example.com`,
        password: 'x',
        first_name: 'Sam',
        last_name: 'Staff',
        verified: true,
        ...audit,
      })
      .execute();
    await db.updateTable('tenants').set({ admin_id: userId }).where('id', '=', tenantId).execute();
    await db
      .insertInto('campaigns')
      .values({ id: campaignId, tenant_id: tenantId, admin_id: userId, name: 'Office', kind: 'office', ...audit })
      .execute();
    const household = await db
      .insertInto('households')
      .values({ tenant_id: tenantId, campaign_id: campaignId, ...audit })
      .returning('id')
      .executeTakeFirstOrThrow();
    householdId = String(household.id);
    personId = await addPerson('Dana');
    workflowId = await addAutomation();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.updateTable('tenants').set({ admin_id: null }).where('id', '=', tenantId).execute();
    for (const table of [
      'background_jobs',
      'user_activity',
      'workflow_runs',
      'workflow_enrollments',
      'workflow_steps',
      'workflows',
      'donations',
      'donation_pledges',
      'persons',
      'households',
      'campaigns',
      'authusers',
    ]) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  /** Records a payment as Stripe reports it. The same payment id is one gift. */
  const pay = (paymentId: string, pledgeId?: string): Promise<{ id: string }> =>
    donations.recordSuccessfulDonation(
      tenantId,
      personId,
      5_000,
      `${paymentId}_${tenantId}`,
      'ON',
      'CA',
      userId,
      pledgeId,
      'card',
    );

  async function triggerJobs(): Promise<Array<{ id: string; payload: unknown }>> {
    const rows = await db
      .selectFrom('background_jobs')
      .select(['id', 'payload'])
      .where('tenant_id', '=', tenantId)
      .orderBy('id')
      .execute();
    return rows.filter((row: any) => row.payload.type === 'trigger_donation_recorded');
  }

  async function runTriggerJobs(): Promise<void> {
    for (const job of await triggerJobs()) await executeJob(job.payload, db, String(job.id));
  }

  const enrolled = async (inWorkflow = workflowId): Promise<string[]> => {
    const rows = await db
      .selectFrom('workflow_enrollments')
      .select('person_id')
      .where('tenant_id', '=', tenantId)
      .where('workflow_id', '=', inWorkflow)
      .execute();
    return rows.map((row: any) => String(row.person_id));
  };

  const finishRuns = (): Promise<unknown> =>
    db.updateTable('workflow_enrollments').set({ status: 'completed' }).where('tenant_id', '=', tenantId).execute();

  /** A database error while enrolling, on the connection that enrols. */
  function failNextEnrolment(): void {
    vi.spyOn(WorkflowEnrollmentsRepo.prototype, 'insertActiveEnrollment').mockImplementationOnce((_row, conn) =>
      conn
        .selectFrom('no_such_table' as never)
        .selectAll()
        .executeTakeFirst(),
    );
  }

  describe('when Stripe reports the payment (J1:BG-3)', () => {
    it('control: starts once, also when the payment is reported twice', async () => {
      await pay('cs');
      await pay('cs');
      expect(await triggerJobs()).toHaveLength(1);
      await runTriggerJobs();
      expect(await enrolled()).toEqual([personId]);
    });

    it('starts when the first attempt to start it failed', async () => {
      failNextEnrolment();
      await pay('cs');
      await expect(runTriggerJobs()).rejects.toThrow();
      expect(await enrolled()).toEqual([]);
      await runTriggerJobs();
      expect(await enrolled()).toEqual([personId]);
    });

    it('starts every automation once when one of two failed at first', async () => {
      const secondId = await addAutomation();
      const insert = WorkflowEnrollmentsRepo.prototype.insertActiveEnrollment;
      vi.spyOn(WorkflowEnrollmentsRepo.prototype, 'insertActiveEnrollment')
        .mockImplementationOnce(function (this: WorkflowEnrollmentsRepo, ...args) {
          return insert.apply(this, args);
        })
        .mockImplementationOnce((_row, conn) =>
          conn
            .selectFrom('no_such_table' as never)
            .selectAll()
            .executeTakeFirst(),
        );
      await pay('cs');
      await expect(runTriggerJobs()).rejects.toThrow();
      expect([await enrolled(), await enrolled(secondId)].flat()).toEqual([personId]);
      await runTriggerJobs();
      expect([await enrolled(), await enrolled(secondId)]).toEqual([[personId], [personId]]);
    });

    it('does not start it again when the job is run twice, also after the first run ended', async () => {
      await pay('cs');
      await runTriggerJobs();
      await finishRuns();
      await runTriggerJobs();
      expect(await enrolled()).toEqual([personId]);
    });

    it('stores no job when the gift is not stored', async () => {
      vi.spyOn(DonationsRepo.prototype, 'insertUnlessSessionRecorded').mockRejectedValueOnce(new Error('down'));
      await expect(pay('cs')).rejects.toThrow('down');
      expect(await triggerJobs()).toHaveLength(0);
    });

    it('starts for the person the gift belongs to when the donor was merged before the job ran', async () => {
      const keptId = await addPerson('Kept');
      const gift = await pay('cs');
      await db.updateTable('donations').set({ person_id: keptId }).where('id', '=', gift.id).execute();
      await runTriggerJobs();
      expect(await enrolled()).toEqual([keptId]);
    });
  });

  describe('for a monthly gift', () => {
    let pledgeId: string;

    beforeEach(async () => {
      const pledge = await db
        .insertInto('donation_pledges')
        .values({
          tenant_id: tenantId,
          campaign_id: campaignId,
          person_id: personId,
          monthly_amount: 5_000,
          status: 'active',
          ...audit,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      pledgeId = String(pledge.id);
    });

    it('control: only the first payment starts it', async () => {
      await pay('in_1', pledgeId);
      await pay('in_2', pledgeId);
      expect(await triggerJobs()).toHaveLength(1);
    });

    it.each(['refunded', 'disputed'])(
      'the next payment does not start it when the first was %s (E1:EV-09)',
      async (status) => {
        const first = await pay('in_1', pledgeId);
        await db.updateTable('donations').set({ status, refunded_at: new Date() }).where('id', '=', first.id).execute();
        await pay('in_2', pledgeId);
        expect(await triggerJobs()).toHaveLength(1);
      },
    );
  });
});
