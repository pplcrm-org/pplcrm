import type { Kysely } from 'kysely';
import { z } from 'zod';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { logger } from '../../logger';
import { DAY_MS, HOUR_MS } from './reschedule';

/**
 * How far the daily check for missed Stripe and SendGrid events has come, and what it found.
 *
 * A source is one list at a provider: the platform's own Stripe account, a workspace's connected account,
 * or a SendGrid account. Each has one `ops_heartbeats` row. `beat_at` is when its last check ended, with
 * or without an answer; `details` holds the rest. The ops watchdog reads the rows that ended since its
 * last run (`describeMissedEvents`).
 */

const NAME_PREFIX = 'missed_events:';
/** A source is asked again only after this long. A little under a day, because the job runs once a day. */
const ASK_AGAIN_AFTER_MS = 20 * HOUR_MS;
/** An event younger than this may still be on its way, so it is left to the next run. */
const SETTLE_MS = HOUR_MS;
/** How far back a source is read that was never read before. Stripe keeps events for this long. */
export const FIRST_PERIOD_DAYS = 30;
/** A refusal lasts until somebody changes something, so it is reported again only after this long. */
const REPORT_REFUSAL_AGAIN_AFTER_MS = 7 * DAY_MS;
const LOST_MARGIN_MS = HOUR_MS;
/** After this many failures in a row that concern the whole provider, the others are not asked. */
const FAILURES_BEFORE_STOP = 3;
const NAMES_IN_REPORT = 3;

export type EventProvider = 'stripe' | 'sendgrid';

const PROVIDER_NAMES: Readonly<Record<EventProvider, string>> = { stripe: 'Stripe', sendgrid: 'SendGrid' };

/**
 * `unavailable`: the provider did not answer, or refused us altogether; other sources would fail as well.
 * `refused`: it does not let us read this source. `failed`: anything else.
 */
export type SourceFailure = { kind: 'unavailable' | 'refused' | 'failed'; message: string };

export interface EventSource {
  /** Unique within its provider, and shown to the operator. */
  name: string;
  /** False for a source that is expected to close one day, such as an account a workspace left. */
  reportRefusal: boolean;
  /** True when the provider forgets events after FIRST_PERIOD_DAYS. */
  forgets: boolean;
  /**
   * Applies what is missing in the period, oldest first. Calls `done` after each part, with the time up to
   * which everything is applied and how many were missing. Stops when `done` returns false.
   */
  recover(period: { from: Date; to: Date }, done: (until: Date, found: number) => Promise<boolean>): Promise<void>;
  explain(err: unknown): SourceFailure;
}

// details is untyped jsonb; any other shape counts as a source that was never read.
const detailsSchema = z
  .object({
    checked_until: z.string().optional(),
    /** The check ran out of time. The next run goes on, and adds to `found`. */
    unfinished: z.boolean().optional(),
    found: z.number().default(0),
    error: z.string().optional(),
    refusal_reported_at: z.string().optional(),
    /** Start of a time that the provider no longer has events of. It ends at `lost_until`. */
    lost_from: z.string().optional(),
    lost_until: z.string().optional(),
  })
  .catch({ found: 0 });

type CheckDetails = z.infer<typeof detailsSchema>;

interface Check {
  endedAt: Date | null;
  details: CheckDetails;
}

const rowName = (provider: EventProvider, source: string): string => `${NAME_PREFIX}${provider}:${source}`;

async function loadChecks(db: Kysely<Models>, provider: EventProvider): Promise<Map<string, Check>> {
  const rows = await db
    .selectFrom('ops_heartbeats')
    .select(['name', 'beat_at', 'details'])
    .where('name', 'like', `${NAME_PREFIX.replace('_', '\\_')}${provider}:%`)
    .execute();
  return new Map(
    rows.map((row) => [
      row.name,
      { endedAt: new Date(row.beat_at), details: detailsSchema.parse(row.details ?? {}) } satisfies Check,
    ]),
  );
}

/** Stores the state of a source. Without `endedAt` the check goes on, and the row keeps its time. */
async function saveCheck(db: Kysely<Models>, name: string, details: CheckDetails, endedAt?: Date): Promise<void> {
  const json = JSON.stringify(details);
  await db
    .insertInto('ops_heartbeats')
    .values({ name, beat_at: endedAt ?? new Date(0), details: json })
    .onConflict((oc) => oc.column('name').doUpdateSet({ details: json, ...(endedAt ? { beat_at: endedAt } : {}) }))
    .execute();
}

function isDue(check: Check | undefined, now: Date): boolean {
  if (!check?.endedAt || check.details.unfinished) return true;
  return now.getTime() - check.endedAt.getTime() >= ASK_AGAIN_AFTER_MS;
}

/** The end of one check that failed. A refusal that was reported lately gets no `error`, so it stays silent. */
function failedDetails(source: EventSource, details: CheckDetails, failure: SourceFailure, now: Date): CheckDetails {
  if (failure.kind !== 'refused') return { ...details, error: failure.message };
  const reportedAt = details.refusal_reported_at ? new Date(details.refusal_reported_at).getTime() : 0;
  if (!source.reportRefusal || now.getTime() - reportedAt < REPORT_REFUSAL_AGAIN_AFTER_MS) return details;
  return { ...details, error: failure.message, refusal_reported_at: now.toISOString() };
}

/** What a new check starts with. The findings of a check that ended belong to that one. */
function carriedOver(previous: Check | undefined): CheckDetails {
  if (!previous) return { found: 0 };
  const { checked_until, refusal_reported_at, unfinished, found, lost_from, lost_until } = previous.details;
  return { checked_until, refusal_reported_at, ...(unfinished ? { found, lost_from, lost_until } : { found: 0 }) };
}

/**
 * Checks one source. Never throws for a fault of the provider or of its data; an error of our own database
 * while the state is stored is thrown. Returns the failure, 'unfinished' when the time ran out, or null.
 */
async function checkSource(
  db: Kysely<Models>,
  name: string,
  source: EventSource,
  previous: Check | undefined,
  deadline: number,
): Promise<SourceFailure | 'unfinished' | null> {
  const now = new Date();
  const start = carriedOver(previous);
  const checkedUntil = start.checked_until ? new Date(start.checked_until) : null;
  const oldest = new Date(now.getTime() - FIRST_PERIOD_DAYS * DAY_MS);
  const from = checkedUntil === null || (source.forgets && checkedUntil < oldest) ? oldest : checkedUntil;
  const to = new Date(Math.floor((now.getTime() - SETTLE_MS) / 1000) * 1000);
  // The margin is for a first check that goes on in the next run: its start moves on in the meantime.
  const isLost = checkedUntil !== null && from.getTime() - checkedUntil.getTime() > LOST_MARGIN_MS;
  const lost = isLost ? { lost_from: checkedUntil.toISOString(), lost_until: from.toISOString() } : {};

  let details = start;
  let ranOut = false;
  try {
    if (from < to) {
      await source.recover({ from, to }, async (until, found) => {
        // Set only now, because a source that does not answer has not told us that anything is lost.
        details = { ...details, ...lost, checked_until: until.toISOString(), found: details.found + found };
        if (until >= to) return true;
        ranOut = Date.now() >= deadline;
        await saveCheck(db, name, { ...details, unfinished: true });
        return !ranOut;
      });
    }
  } catch (err) {
    const failure = source.explain(err);
    logger.warn({ err, source: name, kind: failure.kind }, 'Could not check a provider for missed events');
    await saveCheck(db, name, failedDetails(source, details, failure, now), new Date());
    return failure;
  }
  if (ranOut) return 'unfinished';
  await saveCheck(db, name, { ...details, refusal_reported_at: undefined }, new Date());
  if (details.found > 0) logger.warn({ source: name, found: details.found }, 'Applied events that were missed');
  return null;
}

/**
 * Checks every source that is due, one after another. One that fails does not stop the others, and is asked
 * about the same time again on the next day. Returns false when the time ran out before all were checked.
 */
export async function checkForMissedEvents(
  db: Kysely<Models>,
  provider: EventProvider,
  sources: readonly EventSource[],
  deadline: number,
): Promise<boolean> {
  if (sources.length === 0) return true;
  const checks = await loadChecks(db, provider);
  let failuresInARow = 0;
  for (const source of sources) {
    const name = rowName(provider, source.name);
    const previous = checks.get(name);
    if (!isDue(previous, new Date())) continue;
    if (failuresInARow >= FAILURES_BEFORE_STOP) {
      const message = `not asked, because ${PROVIDER_NAMES[provider]} did not answer for others`;
      await saveCheck(db, name, { ...carriedOver(previous), error: message }, new Date());
      continue;
    }
    if (Date.now() >= deadline) return false;
    const result = await checkSource(db, name, source, previous, deadline);
    if (result === 'unfinished') return false;
    failuresInARow = result?.kind === 'unavailable' ? failuresInARow + 1 : 0;
  }
  await forgetOldSources(db, checks, new Set(sources.map((source) => rowName(provider, source.name))));
  return true;
}

/** Removes the state of sources that no longer exist, such as the account of a deleted workspace. */
async function forgetOldSources(
  db: Kysely<Models>,
  checks: ReadonlyMap<string, Check>,
  current: ReadonlySet<string>,
): Promise<void> {
  const gone = [...checks.keys()].filter((name) => !current.has(name));
  if (gone.length > 0) await db.deleteFrom('ops_heartbeats').where('name', 'in', gone).execute();
}

function nameList(names: readonly string[]): string {
  const rest = names.length - NAMES_IN_REPORT;
  return names.slice(0, NAMES_IN_REPORT).join(', ') + (rest > 0 ? ` and ${rest} more` : '');
}

function describeProvider(
  provider: EventProvider,
  rows: readonly { source: string; details: CheckDetails }[],
): string[] {
  const providerName = PROVIDER_NAMES[provider];
  const lines: string[] = [];
  const withFound = rows.filter(({ details }) => details.found > 0);
  const found = withFound.reduce((sum, { details }) => sum + details.found, 0);
  if (found > 0) {
    const what =
      provider === 'stripe'
        ? 'events that had not reached pplCRM, stored for processing'
        : 'bounces and spam complaints that had not reached pplCRM, addresses suppressed now';
    lines.push(`${providerName} ${what}: ${found} (${nameList(withFound.map(({ source }) => source))}).`);
  }
  const failed = rows.filter(({ details }) => details.error);
  if (failed.length > 0) {
    lines.push(
      `${providerName} could not be asked for missed events (${nameList(failed.map(({ source }) => source))}). ` +
        `First error: ${failed[0]?.details.error}. The next daily check asks for the same time again.`,
    );
  }
  for (const { source, details } of rows.filter((row) => row.details.lost_from)) {
    lines.push(
      `${providerName} no longer has the events from ${details.lost_from} to ${details.lost_until} (${source}). ` +
        'Compare the payments of that time by hand: deploy/PROD-CHECKLIST.md, section 9.',
    );
  }
  return lines;
}

/** What the checks that ended since `since` have to tell the operator, or null when there is nothing. */
export async function describeMissedEvents(
  db: Kysely<Models>,
  since: Date,
): Promise<{ section: string; summary: string } | null> {
  const lines: string[] = [];
  for (const provider of ['stripe', 'sendgrid'] as const) {
    const checks = await loadChecks(db, provider);
    const rows = [...checks]
      .filter(([, check]) => check.endedAt !== null && check.endedAt > since)
      .map(([name, check]) => ({ source: name.slice(rowName(provider, '').length), details: check.details }))
      .sort((a, b) => a.source.localeCompare(b.source));
    lines.push(...describeProvider(provider, rows));
  }
  if (lines.length === 0) return null;
  return {
    section: `Missed Stripe and SendGrid events:\n${lines.map((line) => `  - ${line}`).join('\n')}`,
    summary: 'missed provider events',
  };
}
