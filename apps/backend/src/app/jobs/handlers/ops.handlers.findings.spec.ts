import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';

import { env } from '../../../env';
import { BaseRepository } from '../../lib/base.repo';
import { NewsletterEmailService } from '../../lib/mail/newsletter-mail.service';
import type { SendMailOptions } from '../../lib/mail/transactional-mail.service';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { runWithTenant } from '../../lib/tenant-context';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../../lib/test-utils/exclusive-db-lock';
import { handleOpsWatchdog } from './ops.handlers';

// A connection for one workspace may not store the next run, which belongs to none.
vi.mock('../../lib/jobs/reschedule', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scheduleNextRun: vi.fn(() => Promise.resolve()),
}));

// The specs of the watchdog share its one row in `ops_heartbeats`.
useExclusiveDbLock(DB_TEST_LOCKS.BACKGROUND_JOB_QUEUE);

const db = BaseRepository.dbInstance;
// Untyped like the sibling specs: the fixtures set only the columns that the tests are about.
const fixtures: any = db;
const rand = (): string => String(Math.floor(Math.random() * 900_000_000) + 100_000_000);
const HOUR_MS = 60 * 60 * 1000;

/**
 * Work that was given up is reported to the operator once, by email. For a Stripe event or a workspace that
 * may no longer send, nobody else sees it.
 */
describe('the problems that the watchdog reports', () => {
  let tenantId: string;
  let sendMail: MockInstance<(options: SendMailOptions) => Promise<void>>;
  let previousAddress: string | undefined;

  const agoHours = (hours: number): Date => new Date(Date.now() - hours * HOUR_MS);

  /** Runs the watchdog on the jobs and events of this workspace, and returns the emails about them. */
  const report = async (): Promise<string> => {
    sendMail.mockClear();
    await runWithTenant(tenantId, () => handleOpsWatchdog(db));
    return sendMail.mock.calls.map(([mail]) => String(mail.text)).join('\n');
  };

  const addFailedEvent = (type: string, failedAt: Date) =>
    fixtures
      .insertInto('webhook_events')
      .values({
        tenant_id: tenantId,
        stripe_event_id: `evt_${randomUUID()}`,
        type,
        payload: JSON.stringify({}),
        status: 'failed',
        error: `${type} went wrong`,
        updated_at: failedAt,
      })
      .execute();
  const addFailedJob = (type: string, failedAt: Date) =>
    fixtures
      .insertInto('background_jobs')
      .values({
        tenant_id: tenantId,
        queue: 'default',
        status: 'failed',
        payload: JSON.stringify({ type }),
        error: `${type} went wrong`,
        updated_at: failedAt,
        run_at: failedAt,
      })
      .execute();

  beforeEach(async () => {
    tenantId = rand();
    previousAddress = env.opsAlertEmail;
    env.opsAlertEmail = 'ops@example.com';
    sendMail = vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined);
    await fixtures
      .insertInto('tenants')
      .values({ id: tenantId, name: `Paused ${tenantId}` })
      .execute();
    const details = JSON.stringify({ last_checked_at: agoHours(1).toISOString() });
    await db
      .insertInto('ops_heartbeats')
      .values({ name: 'ops_watchdog', beat_at: agoHours(1), details })
      .onConflict((oc) => oc.column('name').doUpdateSet({ details }))
      .execute();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    env.opsAlertEmail = previousAddress;
    for (const table of ['webhook_events', 'background_jobs'] as const) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('are the jobs and Stripe events given up since the last check, each reported once', async () => {
    await addFailedJob('earlier-job', agoHours(2));
    await addFailedJob('new-job', agoHours(0.5));
    await addFailedEvent('earlier.event', agoHours(2));
    await addFailedEvent('charge.refunded', agoHours(0.5));

    const first = await report();
    expect(first).toContain('new-job went wrong');
    expect(first).toContain('charge.refunded went wrong');
    expect(first).not.toContain('earlier');

    expect(await report()).not.toContain('went wrong');
  });

  it('are reported in the next run when neither Postmark nor SendGrid took the report', async () => {
    const previousKey = env.sendgridApiKey;
    env.sendgridApiKey = 'SG.test';
    try {
      await addFailedJob('new-job', agoHours(0.5));
      sendMail.mockRejectedValueOnce(new Error('postmark down'));
      const bySendGrid = vi
        .spyOn(NewsletterEmailService.prototype, 'sendNewsletter')
        .mockRejectedValueOnce(new Error('sendgrid down'));

      await expect(runWithTenant(tenantId, () => handleOpsWatchdog(db))).rejects.toThrow('by Postmark or by SendGrid');
      expect(bySendGrid).toHaveBeenCalledTimes(1);

      expect(await report()).toContain('new-job went wrong');
      expect(await report()).not.toContain('new-job went wrong');
    } finally {
      env.sendgridApiKey = previousKey;
    }
  });

  it('are the workspaces whose sending was stopped since the last check', async () => {
    await db
      .updateTable('tenants')
      .set({ sending_paused_at: agoHours(2) })
      .where('id', '=', tenantId)
      .execute();
    expect(await report()).not.toContain(`Paused ${tenantId}`);

    await db.updateTable('tenants').set({ sending_paused_at: new Date() }).where('id', '=', tenantId).execute();
    expect(await report()).toContain(`Paused ${tenantId}`);
  });
});
