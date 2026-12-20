import type { Kysely } from 'kysely';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import type { PermanentJobFailure } from './job-failure-hook';

/**
 * What the worker needs from the job handlers: run a job, and tell a job's record that the job was
 * given up.
 *
 * The handlers live in `app/jobs/` and import the feature modules. The worker lives here in `lib`
 * and must not, so it does not import them: the process hands it a loader at startup (`main.ts`,
 * and `src/test-setup/job-runtime.ts` for specs). The loader is called when the first job is
 * processed, not at startup, so a process or spec that never runs a job never loads the handlers.
 */
export interface JobRuntime {
  executeJob(payload: unknown, db: Kysely<Models>, jobId?: string, workerId?: string): Promise<void>;
  runPermanentFailureHooks(failure: PermanentJobFailure): Promise<void>;
}

let loader: (() => Promise<JobRuntime>) | undefined;

export function setJobRuntimeLoader(load: () => Promise<JobRuntime>): void {
  loader = load;
}

export function loadJobRuntime(): Promise<JobRuntime> {
  if (!loader) {
    return Promise.reject(
      new Error('loadJobRuntime: no job runtime is installed. Call setJobRuntimeLoader() at startup.'),
    );
  }
  return loader();
}
