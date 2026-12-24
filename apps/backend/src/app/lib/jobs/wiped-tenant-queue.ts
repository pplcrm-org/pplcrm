import type { Transaction } from 'kysely';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { isMockMode } from '../stripe-platform-client';
import { OUTSIDE_SERVICE_MAX_ATTEMPTS } from './job-errors';
import type { JobPayloadOf } from './job-payloads';

type CleanupPayload =
  | JobPayloadOf<'cancel-wiped-tenant-subscription'>
  | JobPayloadOf<'close-wiped-tenant-gifts'>
  | JobPayloadOf<'delete-wiped-tenant-files'>;

/** What a wiped workspace leaves behind outside the database. Read before the wipe deletes the rows. */
export interface WipedTenantLeftovers {
  tenantId: string;
  /** Its own subscription to pplCRM. */
  subscriptionId: string | null;
  /** Its connected Stripe account, which charges the donors' monthly gifts. */
  accountId: string | null;
  /** Subscriptions of the monthly gifts that are not cancelled. */
  giftSubscriptionIds: string[];
  fileKeys: string[];
}

/** Files one job deletes. A workspace can own hundreds of thousands. */
const FILES_PER_JOB = 500;

/** Job rows written by one statement. */
const ROWS_PER_INSERT = 500;

/** Ids and accounts that mock mode made up. Stripe does not know them. */
const isRealStripeId = (id: string): boolean => !/^(sub|acct)_mock_/.test(id);

/**
 * Stores the jobs that clean up outside the database after a workspace is wiped. Pass the transaction
 * of the wipe: either the workspace is gone and the jobs exist, or neither.
 *
 * Their `tenant_id` column stays empty. A job that names the workspace there is deleted together with
 * it. The payload has the id as `wiped_tenant_id`, which the worker does not take for a workspace to
 * run in.
 */
export async function enqueueWipedTenantCleanup(trx: Transaction<Models>, left: WipedTenantLeftovers): Promise<void> {
  const payloads: CleanupPayload[] = [];
  const wiped_tenant_id = left.tenantId;

  if (!isMockMode) {
    const cancel = (subscription_id: string, account_id: string | null): void => {
      if (!isRealStripeId(subscription_id)) return;
      payloads.push({ type: 'cancel-wiped-tenant-subscription', wiped_tenant_id, subscription_id, account_id });
    };
    if (left.subscriptionId != null) cancel(left.subscriptionId, null);
    if (left.accountId != null && isRealStripeId(left.accountId)) {
      for (const id of new Set(left.giftSubscriptionIds)) cancel(id, left.accountId);
      payloads.push({ type: 'close-wiped-tenant-gifts', wiped_tenant_id, account_id: left.accountId });
    }
  }

  for (let i = 0; i < left.fileKeys.length; i += FILES_PER_JOB) {
    const keys = left.fileKeys.slice(i, i + FILES_PER_JOB);
    payloads.push({ type: 'delete-wiped-tenant-files', wiped_tenant_id, keys });
  }

  const run_at = new Date();
  for (let i = 0; i < payloads.length; i += ROWS_PER_INSERT) {
    await trx
      .insertInto('background_jobs')
      .values(
        payloads.slice(i, i + ROWS_PER_INSERT).map((payload) => ({
          tenant_id: null,
          queue: 'default',
          status: 'pending',
          payload: JSON.stringify(payload),
          run_at,
          max_attempts: OUTSIDE_SERVICE_MAX_ATTEMPTS,
        })),
      )
      .execute();
  }
}
