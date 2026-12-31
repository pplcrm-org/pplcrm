import type { JobType } from './job-payloads';
import { DAY_MS, FIVE_MINUTES_MS, HOUR_MS, TEN_MINUTES_MS } from './reschedule';

/**
 * Single source of truth for every self-rescheduling (cron-style) background job.
 *
 * Consumed in three places so the set can never drift again:
 *  - worker.start() seeds one pending row per entry at boot;
 *  - each handler's end-of-run scheduleNextRun() pulls its interval from here;
 *  - the worker's permanent-failure path re-seeds the cron at the same interval,
 *    so a cron chain can never silently die between deploys.
 *
 * Adding a recurring job = add its entry here; the seed loop and the failure
 * reschedule pick it up automatically.
 */
export const CRON_JOBS = {
  ops_watchdog: FIVE_MINUTES_MS,
  process_scheduled_newsletters: FIVE_MINUTES_MS,
  process_drip_workflows: TEN_MINUTES_MS,
  schedule_sync_jobs: TEN_MINUTES_MS,
  detect_task_sla_breaches: HOUR_MS,
  // Hourly, because the day begins at another hour in each workspace's time zone.
  detect_date_arrivals: HOUR_MS,
  check_all_usage_limits: DAY_MS,
  check_due_tasks: DAY_MS,
  cleanup_activities: DAY_MS,
  detect_lapsed_supporters: DAY_MS,
  perform_scheduled_deletions: DAY_MS,
  prune_newsletter_events: DAY_MS,
  purge_downgraded_inboxes: DAY_MS,
  prune_retention: DAY_MS,
  // Fetches the Stripe events and SendGrid bounces that no webhook delivery brought.
  recover_missed_events: DAY_MS,
  recompute_address_fingerprints: DAY_MS,
  recompute_all_duplicates: DAY_MS,
  // One dashboard-statistics snapshot per tenant per day; the dashboard's Refresh button covers
  // "I need it fresher than nightly" without any view-triggered recompute.
  refresh_dashboard_stats: DAY_MS,
  refresh_companies_google: DAY_MS,
  // The Live-tab privacy contract: canvassing location pings are today-only. Hourly rather
  // than nightly because "midnight" is each workspace's own local midnight — every run
  // purges only the tenants whose midnight has passed, so coordinates live at most one
  // hour past it regardless of timezone.
  purge_canvass_pings: HOUR_MS,
  // Re-matches households that hold no boundary row yet — ones geocoded before a map existed, or
  // imported with coordinates and no district columns. Pure processor work with no external call,
  // so it is safe to run over every workspace nightly. There is deliberately NO companion
  // `sweep_pending_geocodes` entry: geocoding costs money, and lookups over a daily limit keep
  // their own job, which runs on a later day (lib/gis/geocode-queue.ts).
  sweep_unmatched_boundaries: DAY_MS,
  // Removes newsletter images that were never sent, are 30+ days old and appear in no saved
  // newsletter, template or automation step. A sent image is never removed (it is in inboxes).
  sweep_newsletter_images: DAY_MS,
} as const satisfies Partial<Record<JobType, number>>;

export type CronJobType = keyof typeof CRON_JOBS;

export function isCronJobType(type: string): type is CronJobType {
  return Object.hasOwn(CRON_JOBS, type);
}

/**
 * Wall-clock caps for a single job execution. A handler that exceeds its cap is
 * treated as failed; because the timed-out promise cannot be cancelled and may
 * still be writing, the worker defers the retry long enough for the zombie to
 * finish or die before the retry could overlap it.
 */
export const DEFAULT_JOB_TIMEOUT_MS = 15 * 60 * 1000;
export const LONG_JOB_TIMEOUT_MS = 60 * 60 * 1000;

// Long-runners: bulk sends, whole-table exports, mailbox syncs, tenant wipes.
const JOB_TIMEOUT_OVERRIDES = {
  'send-newsletter': LONG_JOB_TIMEOUT_MS,
  export_csv: LONG_JOB_TIMEOUT_MS,
  google_sync: LONG_JOB_TIMEOUT_MS,
  ms_sync: LONG_JOB_TIMEOUT_MS,
  perform_scheduled_deletions: LONG_JOB_TIMEOUT_MS,
  purge_downgraded_inboxes: LONG_JOB_TIMEOUT_MS,
  // Every workspace in one sequential pass, two 90-day aggregate scans each — 15 minutes is
  // plausible to exceed at scale, and a timeout restarts the whole sweep from tenant one
  // (REVIEW7 A3).
  refresh_dashboard_stats: LONG_JOB_TIMEOUT_MS,
  // Enrolls every member of the chosen lists, each in a transaction of its own.
  detect_date_arrivals: LONG_JOB_TIMEOUT_MS,
} as const satisfies Partial<Record<JobType, number>>;

export function jobTimeoutMs(type: string | undefined): number {
  // Legacy CSV imports carry no `type` on their payload; they process whole
  // uploaded files, so they get the long cap rather than the default.
  if (type == null) return LONG_JOB_TIMEOUT_MS;
  const overrides: Partial<Record<string, number>> = JOB_TIMEOUT_OVERRIDES;
  return overrides[type] ?? DEFAULT_JOB_TIMEOUT_MS;
}
