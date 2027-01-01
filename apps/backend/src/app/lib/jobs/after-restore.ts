import type { Transaction } from 'kysely';
import { sql } from 'kysely';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import type { CronJobType } from './cron-registry';
import type { JobType } from './job-payloads';

/**
 * Prepares a database that was restored to an earlier moment for the job workers
 * (deploy/PROD-CHECKLIST.md, section 10).
 *
 * In such a database everything that was waiting at that moment waits again. What was due before the
 * workers of the old database stopped has been carried out since, so running it again would send it a
 * second time. What is due later has not been carried out, and is left alone.
 *
 * Cross-tenant on purpose, and reachable only from `after-restore-cli.ts`.
 */

/**
 * What to do with a waiting job that was due before the workers stopped.
 *  - `drop`: it sends a message, calls a customer's webhook or starts an automation.
 *  - `without-email`: it makes a donor's document, which is missing after the restore, and emails it.
 *  - `newsletter`: it goes together with its newsletter.
 *  - `run`: it only changes our own data or asks Stripe for the same result again.
 */
type AfterRestore = 'drop' | 'without-email' | 'newsletter' | 'run';

/** Every job type that is not a recurring one. A new type does not compile until it is added here. */
const AFTER_RESTORE: Readonly<Record<Exclude<JobType, CronJobType>, AfterRestore>> = {
  'issue-donation-acknowledgement': 'without-email',
  'render-receipt-pdf': 'without-email',
  'send-newsletter': 'newsletter',

  'notify-donor-pledge-cancelled': 'drop',
  'notify-donor-pledge-failed': 'drop',
  process_mentions: 'drop',
  'run-year-end-statements': 'drop',
  'send-automation-email': 'drop',
  'send-bug-report-email': 'drop',
  'send-donor-portal-link': 'drop',
  'send-event-registration-confirmation': 'drop',
  'send-event-reminder': 'drop',
  'send-form-notifications': 'drop',
  'send-shift-reminder': 'drop',
  'send-sms': 'drop',
  'send-subscription-confirmation': 'drop',
  'send-transactional-email': 'drop',
  'send-webform-notifications': 'drop',
  trigger_contact_created: 'drop',
  trigger_donation_recorded: 'drop',
  trigger_list_joined: 'drop',
  trigger_tag_added: 'drop',
  zapier_trigger: 'drop',

  associate_free_tier_domains: 'run',
  'backfill-donation-acknowledgements': 'run',
  'cancel-wiped-tenant-subscription': 'run',
  check_usage_limits: 'run',
  'close-wiped-tenant-gifts': 'run',
  'delete-unused-upload': 'run',
  'delete-wiped-tenant-files': 'run',
  enrich_company_google: 'run',
  export_csv: 'run',
  geocode_household: 'run',
  google_sync: 'run',
  import_csv: 'run',
  match_boundaries: 'run',
  materialize_demo_attachments: 'run',
  ms_sync: 'run',
  'refund-application-fee': 'run',
  refresh_dashboard_stats_tenant: 'run',
  refresh_list: 'run',
  sync_subscription_collection: 'run',
};

const typesFor = (wanted: AfterRestore): string[] =>
  Object.entries(AFTER_RESTORE).flatMap(([type, action]) => (action === wanted ? [type] : []));

/** Automations that a recurring job starts. What it started since the restored moment is not known any more. */
const SCANNED_TRIGGERS = ['date_arrives', 'supporter_lapsed', 'task_sla_breach'] as const;

const DROPPED_NOTE = 'Not run: it was carried out before the database was restored';

export interface AfterRestoreReport {
  /** Waiting jobs that end without running, by type. */
  droppedJobs: { type: string; count: number }[];
  /** Donor documents that are still made, but not emailed. */
  documentsWithoutEmail: number;
  newsletters: { id: string; tenant_id: string; name: string; status: string | null; send_date: Date | null }[];
  /** People whose due automation step was already carried out. They leave the automation. */
  endedEnrollments: { workflow_id: string; tenant_id: string; name: string; count: number }[];
  pausedAutomations: { id: string; tenant_id: string; name: string; trigger_type: string | null }[];
}

export interface AfterRestoreOptions {
  /** When the workers of the OLD database stopped. */
  workersStoppedAt: Date;
  /** The moment to which the database was restored. */
  restoredTo: Date;
  apply: boolean;
}

/**
 * Reports what is changed, and changes it only when `apply` is true. All in the caller's transaction.
 * Running it again finds nothing more.
 */
export async function prepareRestoredQueue(
  trx: Transaction<Models>,
  options: AfterRestoreOptions,
): Promise<AfterRestoreReport> {
  const { workersStoppedAt, restoredTo, apply } = options;
  if (Number.isNaN(workersStoppedAt.getTime()) || workersStoppedAt.getTime() > Date.now()) {
    throw new Error('The time when the workers stopped must be a moment in the past');
  }
  // The old database passes the first check once its workers are stopped, but not the second.
  await assertNoWorkerRanSince(trx, workersStoppedAt);
  await assertNoWorkerRanSince(trx, restoredTo);
  const report = await readReport(trx, workersStoppedAt);
  if (apply) await applyChanges(trx, workersStoppedAt, report);
  return report;
}

/** On a database that is in use, the jobs found here are waiting for the first time. */
async function assertNoWorkerRanSince(trx: Transaction<Models>, time: Date): Promise<void> {
  const beat = await trx
    .selectFrom('ops_heartbeats')
    .select('beat_at')
    .where('name', '=', 'ops_watchdog')
    .executeTakeFirst();
  if (beat && new Date(beat.beat_at) > time) {
    throw new Error(
      `Job workers used this database at ${new Date(beat.beat_at).toISOString()}, after ${time.toISOString()}. ` +
        'It is not the restored one, or a time is wrong. Nothing was changed.',
    );
  }
}

/** Waiting, or held by a worker of the old database: that one is put back in the queue as well. */
function dueJobs(trx: Transaction<Models>, before: Date, types: string[]) {
  return trx
    .selectFrom('background_jobs')
    .where('status', 'in', ['pending', 'processing'])
    .where('run_at', '<=', before)
    .where(sql<string>`payload->>'type'`, 'in', types);
}

/** Automations that are switched off, or whose people are not due, did not run in the lost time. */
function dueEnrollments(trx: Transaction<Models>, before: Date) {
  // eslint-disable-next-line local/no-unscoped-db-query -- the restored database holds every workspace
  return trx
    .selectFrom('workflow_enrollments')
    .innerJoin('workflows', (join) =>
      join
        .onRef('workflows.id', '=', 'workflow_enrollments.workflow_id')
        .onRef('workflows.tenant_id', '=', 'workflow_enrollments.tenant_id'),
    )
    .where('workflow_enrollments.status', '=', 'active')
    .where('workflow_enrollments.next_run_at', '<=', before)
    .where('workflows.status', '=', 'active');
}

async function readReport(trx: Transaction<Models>, before: Date): Promise<AfterRestoreReport> {
  const droppedJobs = await dueJobs(trx, before, typesFor('drop'))
    .select([sql<string>`payload->>'type'`.as('type'), sql<number>`count(*)::int`.as('count')])
    .groupBy(sql`payload->>'type'`)
    .orderBy('type')
    .execute();
  const documents = await dueJobs(trx, before, typesFor('without-email'))
    .select(sql<number>`count(*)::int`.as('count'))
    // Already changed by an earlier run of this command.
    .where(sql<boolean>`payload->>'email' IS DISTINCT FROM 'false'`)
    .executeTakeFirst();
  // eslint-disable-next-line local/no-unscoped-db-query -- the restored database holds every workspace
  const newsletters = await trx
    .selectFrom('newsletters')
    .select(['id', 'tenant_id', 'name', 'status', 'send_date'])
    .where((eb) =>
      eb.or([
        // One whose next part was due later has sent nothing since, and goes on by itself.
        eb.and([
          eb('status', 'in', ['queuing', 'sending']),
          eb(
            sql<string>`newsletters.id::text`,
            'in',
            dueJobs(trx, before, typesFor('newsletter')).select(sql<string>`payload->>'newsletterId'`.as('id')),
          ),
        ]),
        eb.and([eb('status', '=', 'scheduled'), eb('send_date', '<=', before)]),
      ]),
    )
    .orderBy('id')
    .execute();
  const endedEnrollments = await dueEnrollments(trx, before)
    .select([
      'workflows.id as workflow_id',
      'workflows.tenant_id',
      'workflows.name',
      sql<number>`count(*)::int`.as('count'),
    ])
    .groupBy(['workflows.id', 'workflows.tenant_id', 'workflows.name'])
    .orderBy('workflows.id')
    .execute();
  // eslint-disable-next-line local/no-unscoped-db-query -- the restored database holds every workspace
  const pausedAutomations = await trx
    .selectFrom('workflows')
    .select(['id', 'tenant_id', 'name', 'trigger_type'])
    .where('status', '=', 'active')
    .where('trigger_type', 'in', SCANNED_TRIGGERS)
    .orderBy('id')
    .execute();
  return {
    droppedJobs,
    documentsWithoutEmail: documents?.count ?? 0,
    newsletters,
    endedEnrollments,
    pausedAutomations,
  };
}

async function applyChanges(trx: Transaction<Models>, before: Date, report: AfterRestoreReport): Promise<void> {
  const now = new Date();

  // 'completed' and not 'failed', which would report every one of them to the operator.
  const ended = { status: 'completed', error: DROPPED_NOTE, locked_at: null, locked_by: null, updated_at: now };
  await trx
    .updateTable('background_jobs')
    .set(ended)
    .where('id', 'in', dueJobs(trx, before, typesFor('drop')).select('id'))
    .execute();

  // The acknowledgement job has no way to leave out the email, but the one for older gifts never sends any.
  await trx
    .updateTable('background_jobs')
    .set({
      payload: sql`CASE payload->>'type'
        WHEN 'render-receipt-pdf' THEN payload || '{"email": false}'::jsonb
        ELSE jsonb_build_object(
          'type', 'backfill-donation-acknowledgements',
          'tenant_id', payload->'tenant_id',
          'user_id', payload->'user_id'
        )
      END`,
      updated_at: now,
    })
    .where('id', 'in', dueJobs(trx, before, typesFor('without-email')).select('id'))
    .execute();

  if (report.newsletters.length > 0) {
    const ids = report.newsletters.map((newsletter) => newsletter.id);
    // As 'sent' nobody can send it again by mistake, which 'draft' and 'paused' allow.
    // eslint-disable-next-line local/no-unscoped-db-query -- the restored database holds every workspace
    await trx
      .updateTable('newsletters')
      .set({
        status: 'sent',
        send_date: sql`CASE WHEN status = 'scheduled' THEN send_date ELSE updated_at END`,
        send_offset: null,
        send_cursor: null,
        updated_at: now,
      })
      .where('id', 'in', ids)
      .execute();
    await trx
      .updateTable('background_jobs')
      .set(ended)
      .where('status', 'in', ['pending', 'processing'])
      .where(sql<string>`payload->>'type'`, '=', 'send-newsletter')
      .where(sql<string>`payload->>'newsletterId'`, 'in', ids)
      .execute();
  }

  // eslint-disable-next-line local/no-unscoped-db-query -- the restored database holds every workspace
  await trx
    .updateTable('workflow_enrollments')
    .set({ status: 'cancelled', next_run_at: null, updated_at: now })
    .where('id', 'in', dueEnrollments(trx, before).select('workflow_enrollments.id'))
    .execute();
  if (report.pausedAutomations.length > 0) {
    // eslint-disable-next-line local/no-unscoped-db-query -- the restored database holds every workspace
    await trx
      .updateTable('workflows')
      .set({ status: 'paused', updated_at: now })
      .where(
        'id',
        'in',
        report.pausedAutomations.map((workflow) => workflow.id),
      )
      .execute();
  }
}
