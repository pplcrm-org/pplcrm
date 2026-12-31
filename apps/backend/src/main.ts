// Must stay the first import — initializes Sentry before anything it instruments.
import './instrument';

import { env } from './env';

import { migrateToLatest } from './app/kyselyinit';
import { setJobRuntimeLoader } from './app/lib/jobs/job-runtime';
import { closeHtmlCleaning } from './app/lib/mail/sanitize-util';
import { WebhookEventWorker } from './app/lib/jobs/webhook-worker';
import { BackgroundJobWorker } from './app/lib/jobs/worker';
import { logger } from './app/logger';
import { installDomainEventSubscribers } from './app/modules/event-subscribers';
import { warnIfTurnstileIsOff } from './app/modules/web-forms/turnstile';
import { FastifyServer } from './fastify.server';
import { onShutdown } from './shutdown';
import { WorkerHealthServer } from './worker-health.server';

const servesApi = env.processRole !== 'worker';
const runsJobs = env.processRole !== 'api';

logger.info({ processRole: env.processRole }, 'Starting');
// Before any request or job: what automations and Zapier do when a module announces an event.
installDomainEventSubscribers();
// The worker lives in lib and may not import the job handlers, which import the feature modules.
setJobRuntimeLoader(() => import('./app/jobs/runtime'));
if (servesApi) warnIfTurnstileIsOff();

const worker = new BackgroundJobWorker();
const webhookWorker = new WebhookEventWorker();

void (async () => {
  // S-2: in production, migrations are a separate deploy step run as the owner
  // role (MIGRATE_ON_BOOT=false) — the serve process connects as the
  // least-privilege app role and must not attempt DDL. In dev this defaults on.
  if (env.migrateOnBoot) {
    await migrateToLatest();
  }
  if (runsJobs) {
    worker.start();
    webhookWorker.start();
  }
})();

const server = servesApi ? new FastifyServer() : new WorkerHealthServer();

void (async () => await server.serve())();

onShutdown(async () => {
  if (runsJobs) {
    logger.info('Stopping background workers…');
    // Together: each may wait up to 15 seconds, and shutdown.ts ends the process after 25.
    await Promise.all([worker.stop(), webhookWorker.stop()]);
  }
  logger.info('Closing DB…');
  await server.close();
  await closeHtmlCleaning();
});
