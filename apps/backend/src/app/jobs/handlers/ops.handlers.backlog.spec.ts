import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';

import { env } from '../../../env';
import { BaseRepository } from '../../lib/base.repo';
import { GEOCODE_PRIORITY } from '../../lib/jobs/job-claim';
import type { SendMailOptions } from '../../lib/mail/transactional-mail.service';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { runWithTenant } from '../../lib/tenant-context';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../../lib/test-utils/exclusive-db-lock';
import { handleOpsWatchdog } from './ops.handlers';

// A connection for one workspace (see `runWatchdog`) may not store the next run, which belongs to none.
vi.mock('../../lib/jobs/reschedule', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scheduleNextRun: vi.fn(() => Promise.resolve()),
}));

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the fixtures set only the columns the tests are about
const db = BaseRepository.dbInstance as any;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
const HALF_HOUR_MS = 30 * 60 * 1000;

/** An import can queue up to 100,000 address lookups, which run only while no other job is due. */
describe('the queue backlog alert while address lookups wait', () => {
  useExclusiveDbLock(DB_TEST_LOCKS.BACKGROUND_JOB_QUEUE);

  let tenantId: string;
  let sendMail: MockInstance<(options: SendMailOptions) => Promise<void>>;
  let previousAddress: string | undefined;

  const waitingJob = (payload: Record<string, unknown>, priority: number): Promise<unknown> =>
    db
      .insertInto('background_jobs')
      .values({
        tenant_id: tenantId,
        queue: 'default',
        status: 'pending',
        priority,
        payload: JSON.stringify(payload),
        run_at: new Date(Date.now() - HALF_HOUR_MS),
      })
      .execute();

  /** The watchdog looks at the whole queue. With a connection for one workspace it sees no job of another spec. */
  const runWatchdog = (): Promise<void> => runWithTenant(tenantId, () => handleOpsWatchdog(db));

  const backlogMails = (): number =>
    sendMail.mock.calls.filter(([mail]) => String(mail.text).includes('Queue backlog')).length;

  beforeEach(async () => {
    tenantId = rand();
    previousAddress = env.opsAlertEmail;
    env.opsAlertEmail = 'ops@example.com';
    sendMail = vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined);
    await db.updateTable('ops_heartbeats').set({ details: null }).where('name', '=', 'ops_watchdog').execute();
    await db.insertInto('tenants').values({ id: tenantId, name: 'Backlog' }).execute();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    env.opsAlertEmail = previousAddress;
    await db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('reports ordinary work that has waited for half an hour', async () => {
    await waitingJob({ type: 'refresh_list', list_id: '1', tenant_id: tenantId }, 0);
    await runWatchdog();
    expect(backlogMails()).toBe(1);
  });

  it('does not report address lookups that wait behind other work on purpose', async () => {
    await waitingJob({ type: 'geocode_household', household_id: '1', tenant_id: tenantId }, GEOCODE_PRIORITY);
    await runWatchdog();
    expect(backlogMails()).toBe(0);
  });

  it('still reports ordinary work that gets stuck after address lookups were waiting', async () => {
    await waitingJob({ type: 'geocode_household', household_id: '1', tenant_id: tenantId }, GEOCODE_PRIORITY);
    await runWatchdog();
    sendMail.mockClear();
    await waitingJob({ type: 'refresh_list', list_id: '1', tenant_id: tenantId }, 0);
    await runWatchdog();
    expect(backlogMails()).toBe(1);
  });
});
