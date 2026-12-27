import { afterEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { scheduleNextRun } from '../../lib/jobs/reschedule';
import { SmsService } from '../../lib/sms/sms.service';
import * as subscriptionSync from '../../modules/billing/subscription-sync';
import * as usageLimits from '../../modules/billing/usage-limits';
import { CompaniesEnrichmentService } from '../../modules/companies/services/companies-enrichment.service';
import * as dashboardStats from '../../modules/dashboard/dashboard-stats.service';
import { ListsController } from '../../modules/lists/controller';
import { ZapierService } from '../../modules/zapier/zapier.service';
import { handleCheckUsageLimits, handleSyncSubscriptionCollection, handleZapierTrigger } from './billing.handlers';
import { handleRefreshDashboardStatsTenant } from './dashboard-stats.handlers';
import { handleEnrichCompanyGoogle, handleRefreshCompaniesGoogle, handleRefreshList } from './maintenance.handlers';
import { handleSendSms } from './notifications.handlers';

vi.mock('../../lib/jobs/reschedule', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scheduleNextRun: vi.fn(),
}));
vi.mock('../../modules/billing/subscription-sync', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  syncSubscriptionCollection: vi.fn(),
}));
vi.mock('../../modules/billing/usage-limits', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  checkTenantUsage: vi.fn(),
}));
vi.mock('../../modules/dashboard/dashboard-stats.service', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  writeDashboardSnapshot: vi.fn(),
}));

/**
 * Jobs whose handler only passes the stored values on to a service that has its own tests. A value that is
 * swapped or left out here changes the wrong record, or sends the message to nobody.
 */
const db = BaseRepository.dbInstance;
const tenant_id = '11';

describe('a job that one service call carries out', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(scheduleNextRun).mockClear();
  });

  it('sends one text message to the stored number', async () => {
    const send = vi.spyOn(SmsService.prototype, 'sendSms').mockResolvedValue(undefined as never);
    await handleSendSms({ type: 'send-sms', to: '+16135550100', body: 'Your code is 123456' });
    expect(send.mock.calls).toEqual([[{ to: '+16135550100', body: 'Your code is 123456' }]]);
  });

  it('delivers an event to the one subscription it is queued for', async () => {
    const fire = vi.spyOn(ZapierService.prototype, 'fireTrigger').mockResolvedValue(undefined as never);
    const data = { id: '5', first_name: 'Pat' };
    await handleZapierTrigger({
      type: 'zapier_trigger',
      tenant_id,
      event_type: 'person_created',
      data,
      subscription_id: '77',
    } as never);
    expect(fire.mock.calls).toEqual([[tenant_id, 'person_created', data, '77']]);
  });

  it('refreshes the list for the person who asked', async () => {
    const refresh = vi.spyOn(ListsController.prototype, 'executeListRefresh').mockResolvedValue(undefined as never);
    await handleRefreshList({ type: 'refresh_list', tenant_id, list_id: '22', user_id: '33' });
    expect(refresh.mock.calls).toEqual([[tenant_id, '22', '33']]);
  });

  it('checks the limits and the payment collection of the workspace in the job', async () => {
    await handleCheckUsageLimits({ type: 'check_usage_limits', tenant_id }, db);
    expect(vi.mocked(usageLimits.checkTenantUsage).mock.calls).toEqual([[tenant_id, db]]);
    await handleSyncSubscriptionCollection({ type: 'sync_subscription_collection', tenant_id });
    expect(vi.mocked(subscriptionSync.syncSubscriptionCollection).mock.calls).toEqual([[tenant_id]]);
  });

  it('writes the statistics of the workspace that asked for new ones', async () => {
    await handleRefreshDashboardStatsTenant({ type: 'refresh_dashboard_stats_tenant', tenant_id }, db);
    expect(vi.mocked(dashboardStats.writeDashboardSnapshot).mock.calls).toEqual([[db, tenant_id]]);
  });

  it.each([
    [undefined, false],
    [true, true],
  ])('looks a company up, again only when that was asked for (force: %s)', async (force, expected) => {
    const enrich = vi
      .spyOn(CompaniesEnrichmentService.prototype, 'enrichCompany')
      .mockResolvedValue(undefined as never);
    await handleEnrichCompanyGoogle({ type: 'enrich_company_google', tenant_id, company_id: '44', force }, db);
    expect(enrich.mock.calls).toEqual([['44', tenant_id, expected]]);
  });

  it.each([
    ['one workspace, without planning a next run', tenant_id, [[tenant_id]], 0],
    ['every workspace, and plans the next run', undefined, [[undefined]], 1],
  ])('queues the company lookups of %s', async (_what, tenant, calls, nextRuns) => {
    const queue = vi
      .spyOn(CompaniesEnrichmentService.prototype, 'queueUnenrichedCompanies')
      .mockResolvedValue(undefined as never);
    await handleRefreshCompaniesGoogle({ type: 'refresh_companies_google', tenant_id: tenant }, db);
    expect(queue.mock.calls).toEqual(calls);
    expect(scheduleNextRun).toHaveBeenCalledTimes(nextRuns);
  });
});
