import type { Kysely } from 'kysely';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { CRON_JOBS } from '../../lib/jobs/cron-registry';
import { checkForMissedEvents } from '../../lib/jobs/missed-event-checks';
import { scheduleNextRun } from '../../lib/jobs/reschedule';
import { missedStripeEventSources } from '../missed-stripe-events';
import { missedSendGridEventSources } from '../missed-sendgrid-events';

const MINUTE_MS = 60 * 1000;
/** How long one run may start new requests. Well under the limit of a job (DEFAULT_JOB_TIMEOUT_MS). */
const RUN_BUDGET_MS = 8 * MINUTE_MS;
/** After a run that did not get through all accounts, the next one goes on where it stopped. */
const CONTINUE_AFTER_MS = MINUTE_MS;

/**
 * Finds the Stripe events and SendGrid bounces that never reached the webhook routes: after an outage longer
 * than the providers try, or when a route refused them because of a wrong secret. No database transaction is
 * open while a provider is asked. The ops watchdog reports the result.
 *
 * Running it twice changes nothing: an account that was just checked is skipped, and an event or a
 * suppression is stored once.
 */
export async function handleRecoverMissedEvents(db: Kysely<Models>): Promise<void> {
  let isComplete = true;
  try {
    const deadline = Date.now() + RUN_BUDGET_MS;
    isComplete =
      (await checkForMissedEvents(db, 'stripe', await missedStripeEventSources(db), deadline)) &&
      (await checkForMissedEvents(db, 'sendgrid', await missedSendGridEventSources(db), deadline));
  } finally {
    // In a finally so a failing run still seeds its successor.
    await scheduleNextRun(
      db,
      'recover_missed_events',
      isComplete ? CRON_JOBS.recover_missed_events : CONTINUE_AFTER_MS,
    );
  }
}
