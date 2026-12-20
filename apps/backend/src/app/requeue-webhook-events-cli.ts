/**
 * Operator command: list stored Stripe events that ran out of attempts, and put them back in the
 * queue once the cause is fixed. The running backend picks them up within about 30 seconds.
 *
 *   node --env-file=<env file> --import tsx apps/backend/src/app/requeue-webhook-events-cli.ts
 *       lists failed events and changes nothing
 *   ... requeue-webhook-events-cli.ts 123 456
 *       re-queues those event ids
 *   ... requeue-webhook-events-cli.ts --all
 *       re-queues every failed event
 *
 * Like migrate-cli.ts, it reads only the DB_* variables and does not import `env.ts`, which would
 * demand production secrets this command never uses. It connects as the runtime role (DB_USER), not
 * the owner role: it only updates rows. Processing an event twice does not record money twice (see
 * webhook-worker.ts), so re-queuing an event that partly succeeded is safe.
 */
import { Kysely, PostgresDialect } from 'kysely';
import { Pool } from 'pg';

import type { Models } from '../../../../libs/common/src/lib/kysely.models';
import { allowAllTenants } from './lib/all-tenants-connection';
import { listFailedWebhookEvents, requeueFailedWebhookEvents } from './lib/jobs/webhook-requeue';

const DEFAULT_DB_PORT = 5432;
const ALL_FLAG = '--all';

function required(name: string): string {
  const value = process.env[name];
  if (!value?.trim()) throw new Error(`${name} is required`);
  return value;
}

function print(line: string): void {
  process.stdout.write(`${line}\n`);
}

async function main(args: string[]): Promise<void> {
  const requeueAll = args.includes(ALL_FLAG);
  const ids = args.filter((arg) => arg !== ALL_FLAG);
  const invalid = ids.filter((id) => !/^\d+$/.test(id));
  if (invalid.length > 0) throw new Error(`Not an event id: ${invalid.join(', ')}`);
  if (requeueAll && ids.length > 0) throw new Error(`Give event ids or ${ALL_FLAG}, not both`);

  const db = new Kysely<Models>({
    dialect: new PostgresDialect({
      pool: new Pool({
        database: required('DB_NAME'),
        host: process.env['DB_HOST'] ?? 'localhost',
        password: required('DB_PASSWORD'),
        port: Number(process.env['DB_PORT'] ?? DEFAULT_DB_PORT),
        ssl: process.env['DB_SSL'] === 'true',
        user: required('DB_USER'),
        max: 1,
        application_name: 'pplcrm-requeue-webhook-events',
      }),
      onReserveConnection: allowAllTenants,
    }),
  });

  try {
    const failed = await listFailedWebhookEvents(db);
    for (const event of failed) {
      print(
        `${event.id}  ${event.type}  ${event.stripe_event_id}  tenant ${event.tenant_id ?? '-'}  ` +
          `attempts ${event.attempts}  ${event.error ?? ''}`,
      );
    }
    print(`${failed.length} failed event(s).`);

    const targets = requeueAll ? failed.map((event) => String(event.id)) : ids;
    if (targets.length === 0) return;

    const requeued = await requeueFailedWebhookEvents(db, targets);
    print(`Re-queued ${requeued.length}: ${requeued.join(', ') || 'none'}`);
    const skipped = targets.filter((id) => !requeued.includes(id));
    if (skipped.length > 0) print(`Left alone because they are not failed events: ${skipped.join(', ')}`);
  } finally {
    await db.destroy();
  }
}

main(process.argv.slice(2)).catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
