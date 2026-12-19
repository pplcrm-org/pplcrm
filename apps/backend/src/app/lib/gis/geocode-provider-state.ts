import * as Sentry from '@sentry/node';
import type { Transaction } from 'kysely';
import { sql } from 'kysely';
import { z } from 'zod';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { logger } from '../../logger';
import { BaseRepository } from '../base.repo';

/**
 * Whether Google's Geocoding API is answering, shared by every worker.
 *
 * When Google refuses our requests (a wrong key, billing switched off) or fails several times in a
 * row, the next address would get the same result. So requests stop for a while instead of using up
 * each household's attempts, and the problem is reported once instead of once per address.
 *
 * The state is one `ops_heartbeats` row. It is read and written outside any caller's transaction.
 */

const STATE_NAME = 'google_geocoding';
const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** Failures in a row, over all workspaces, after which requests stop. */
export const FAILURES_BEFORE_PAUSE = 5;
/** The first stop after repeated failures. Each further one is twice as long, up to the longest. */
const FIRST_OUTAGE_PAUSE_MS = 15 * MINUTE_MS;
const LONGEST_OUTAGE_PAUSE_MS = 2 * 60 * MINUTE_MS;
/** A refusal lasts until someone changes the key or the Google account. */
const REFUSED_PAUSE_MS = 60 * MINUTE_MS;

/** 'refused': Google rejects our key or account. 'failing': no usable answer. */
export type GeocodeProblem = 'refused' | 'failing';

// details is untyped jsonb; any other shape counts as no problem recorded.
const stateSchema = z
  .object({
    failures: z.number().default(0),
    pauses: z.number().default(0),
    paused_until: z.string().nullish(),
    reported: z.enum(['refused', 'failing']).nullish(),
    reported_at: z.string().nullish(),
  })
  .catch({ failures: 0, pauses: 0 });

type ProviderState = z.infer<typeof stateSchema>;

async function readState(db: Transaction<Models> | typeof BaseRepository.dbInstance): Promise<ProviderState> {
  const row = await db.selectFrom('ops_heartbeats').select('details').where('name', '=', STATE_NAME).executeTakeFirst();
  return stateSchema.parse(row?.details ?? {});
}

/** Change the state under a lock, so workers failing at the same moment count and report once. */
async function changeState<R>(
  now: Date,
  change: (state: ProviderState) => { next: ProviderState; result: R },
): Promise<R> {
  return BaseRepository.dbInstance.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtext(${STATE_NAME}))`.execute(trx);
    const { next, result } = change(await readState(trx));
    const details = JSON.stringify(next);
    await trx
      .insertInto('ops_heartbeats')
      .values({ name: STATE_NAME, beat_at: now, details })
      .onConflict((oc) => oc.column('name').doUpdateSet({ beat_at: now, details }))
      .execute();
    return result;
  });
}

function activePause(state: ProviderState, now: Date): Date | null {
  if (!state.paused_until) return null;
  const until = new Date(state.paused_until);
  return until > now ? until : null;
}

/** Until when requests are stopped (null: not stopped), and whether a problem is on record. */
export async function geocodeProviderStatus(now: Date = new Date()): Promise<{
  pausedUntil: Date | null;
  hasProblem: boolean;
}> {
  const state = await readState(BaseRepository.dbInstance);
  return { pausedUntil: activePause(state, now), hasProblem: state.failures > 0 || state.paused_until != null };
}

/**
 * Record that Google refused a request or failed to answer one. Returns until when requests are now
 * stopped, or null when they may go on.
 *
 * The same kind of problem is reported at most once a day, so a wrong key that nobody corrects is
 * mentioned again the next day.
 */
export async function recordGeocodeProblem(
  problem: GeocodeProblem,
  detail: string,
  now: Date = new Date(),
): Promise<Date | null> {
  const { pausedUntil, report } = await changeState(now, (state) => {
    const failures = state.failures + 1;
    let pauses = state.pauses;
    let until = activePause(state, now);
    // An active pause stays as it is: these are requests that were already under way when it began.
    if (!until && (problem === 'refused' || failures >= FAILURES_BEFORE_PAUSE)) {
      const outagePauseMs = Math.min(FIRST_OUTAGE_PAUSE_MS * 2 ** Math.min(pauses, 10), LONGEST_OUTAGE_PAUSE_MS);
      until = new Date(now.getTime() + (problem === 'refused' ? REFUSED_PAUSE_MS : outagePauseMs));
      pauses += 1;
    }
    const reportedRecently =
      state.reported === problem &&
      state.reported_at != null &&
      now.getTime() - new Date(state.reported_at).getTime() < DAY_MS;
    const shouldReport = until != null && !reportedRecently;
    return {
      next: {
        failures,
        pauses,
        paused_until: until?.toISOString() ?? null,
        reported: shouldReport ? problem : state.reported,
        reported_at: shouldReport ? now.toISOString() : state.reported_at,
      },
      result: { pausedUntil: until, report: shouldReport },
    };
  });

  if (report) {
    const message =
      problem === 'refused'
        ? 'Google refuses our address lookups. Check the Geocoding API key and billing.'
        : 'Google address lookups keep failing.';
    logger.error({ detail, pausedUntil }, message);
    Sentry.captureMessage(message, { level: 'error', tags: { service: STATE_NAME }, extra: { detail } });
  } else {
    logger.warn({ problem, detail, pausedUntil }, 'Google address lookup failed');
  }
  return pausedUntil;
}

/** Google answered again: start counting failures from zero. Keeps when the problem was reported. */
export async function clearGeocodeProblem(now: Date = new Date()): Promise<void> {
  await changeState(now, (state) => ({
    next: { failures: 0, pauses: 0, reported: state.reported, reported_at: state.reported_at },
    result: undefined,
  }));
  logger.info('Google address lookups work again');
}
