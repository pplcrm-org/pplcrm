import { logger } from '../logger';
import { exportFailureHook } from './handlers/export.handlers';
import { importFailureHook } from './handlers/import.handlers';
import { geocodeFailureHook } from './handlers/maintenance.handlers';
import { newsletterSendFailureHook } from './handlers/newsletter.handlers';
import { receiptPdfFailureHook, yearEndRunFailureHook } from './handlers/receipts.handlers';
import { googleSyncFailureHook, msSyncFailureHook } from './handlers/sync.handlers';
import { zapierTriggerFailureHook } from '../modules/zapier/zapier.service';
import type { JobFailureHook, PermanentJobFailure } from '../lib/jobs/job-failure-hook';

/** Every job type that has a record to update when its job is given up. */
export const JOB_FAILURE_HOOKS: readonly JobFailureHook[] = [
  importFailureHook,
  exportFailureHook,
  receiptPdfFailureHook,
  yearEndRunFailureHook,
  msSyncFailureHook,
  googleSyncFailureHook,
  geocodeFailureHook,
  newsletterSendFailureHook,
  zapierTriggerFailureHook,
];

/**
 * Run the hooks of a job that will never run again. One hook failing is logged and does not stop
 * the others, and never reaches the caller: the job row is already settled by then.
 */
export async function runPermanentFailureHooks(
  failure: PermanentJobFailure,
  hooks: readonly JobFailureHook[] = JOB_FAILURE_HOOKS,
): Promise<void> {
  for (const hook of hooks) {
    try {
      if (hook.requiresRowMarkedFailed && !failure.rowMarkedFailed) continue;
      if (!hook.matches(failure.payload)) continue;
      await hook.onPermanentFailure(failure);
    } catch (err) {
      logger.error(
        { err, hook: hook.name, jobId: failure.jobId, cause: failure.cause },
        'Failed to record a permanent job failure on the record the job belongs to',
      );
    }
  }
}
