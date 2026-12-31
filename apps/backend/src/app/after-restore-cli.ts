/**
 * Operator command for a database that was restored to an earlier moment: stop everything in it that
 * would be sent a second time. Run it before the job workers start on that database. The steps around it
 * are in deploy/PROD-CHECKLIST.md, section 10.
 *
 *   DB_HOST=<restored server> node --env-file=<env file> --import tsx \
 *     apps/backend/src/app/after-restore-cli.ts --workers-stopped-at 2026-01-31T14:05:00Z
 *       lists what would be stopped and changes nothing
 *   ... --workers-stopped-at 2026-01-31T14:05:00Z --apply
 *       stops it
 *
 * Like requeue-webhook-events-cli.ts, it reads only the DB_* variables and connects as the runtime role.
 */
import { Kysely, PostgresDialect } from 'kysely';
import { Pool } from 'pg';

import type { Models } from '../../../../libs/common/src/lib/kysely.models';
import { allowAllTenants } from './lib/all-tenants-connection';
import { prepareRestoredQueue } from './lib/jobs/after-restore';
import { parseAfterRestoreArgs } from './lib/jobs/after-restore-args';

const DEFAULT_DB_PORT = 5432;

function required(name: string): string {
  const value = process.env[name];
  if (!value?.trim()) throw new Error(`${name} is required`);
  return value;
}

function print(line: string): void {
  process.stdout.write(`${line}\n`);
}

function printList(title: string, lines: string[]): void {
  print(`\n${title}: ${lines.length === 0 ? 'none' : ''}`);
  for (const line of lines) print(`  ${line}`);
}

async function main(args: string[]): Promise<void> {
  const { workersStoppedAt, apply } = parseAfterRestoreArgs(args);
  const host = required('DB_HOST');
  const database = required('DB_NAME');
  const db = new Kysely<Models>({
    dialect: new PostgresDialect({
      pool: new Pool({
        database,
        host,
        password: required('DB_PASSWORD'),
        port: Number(process.env['DB_PORT'] ?? DEFAULT_DB_PORT),
        ssl: process.env['DB_SSL'] === 'true',
        user: required('DB_USER'),
        max: 1,
        application_name: 'pplcrm-after-restore',
      }),
      onReserveConnection: allowAllTenants,
    }),
  });

  try {
    print(`Database ${database} on ${host}. Workers of the old database stopped at ${workersStoppedAt.toISOString()}.`);
    const report = await db.transaction().execute((trx) => prepareRestoredQueue(trx, { workersStoppedAt, apply }));
    printList(
      'Waiting jobs that end without running',
      report.droppedJobs.map((job) => `${job.type}: ${job.count}`),
    );
    print(`\nReceipts that are made but not emailed: ${report.documentsWithoutEmail}`);
    printList(
      'Newsletters marked as sent (check each one in SendGrid)',
      report.newsletters.map(
        (n) =>
          `${n.id}  tenant ${n.tenant_id}  was ${n.status}  ${n.send_date ? new Date(n.send_date).toISOString() : 'no date'}  ${n.name}`,
      ),
    );
    printList(
      'People who leave an automation, because their due step was carried out',
      report.endedEnrollments.map((w) => `automation ${w.workflow_id}  tenant ${w.tenant_id}  ${w.count}  ${w.name}`),
    );
    printList(
      'Automations switched off, because they would start again for the same people',
      report.pausedAutomations.map((w) => `${w.id}  tenant ${w.tenant_id}  ${w.trigger_type}  ${w.name}`),
    );
    print(apply ? '\nDone. All of this was changed.' : '\nNothing was changed. Add --apply to change it.');
  } finally {
    await db.destroy();
  }
}

main(process.argv.slice(2)).catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
