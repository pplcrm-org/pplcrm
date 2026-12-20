import { setJobRuntimeLoader } from '../app/lib/jobs/job-runtime';

// Specs construct the worker directly, without `main.ts`. Give it the same job handlers the server
// gives it. They are loaded when a spec first processes a job, so a spec that replaces
// `jobs/job-handlers` with `vi.mock` gets its replacement.
setJobRuntimeLoader(() => import('../app/jobs/runtime'));
