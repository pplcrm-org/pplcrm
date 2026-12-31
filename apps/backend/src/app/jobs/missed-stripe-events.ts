import type { Kysely } from 'kysely';
import type Stripe from 'stripe';

import type { Models } from '../../../../../libs/common/src/lib/kysely.models';
import { env } from '../../env';
import type { EventSource, SourceFailure } from '../lib/jobs/missed-event-checks';
import { markRecovered } from '../lib/jobs/stripe-recovered-event';
import { STRIPE_EVENT_MAX_ATTEMPTS } from '../lib/jobs/webhook-retry-policy';
import { isTemporaryStripeFailure } from '../lib/stripe-errors';
import { getStripe, isMockMode } from '../lib/stripe-platform-client';
import { logger } from '../logger';
import {
  isAccountAccessLost,
  listStripeAccounts,
  resolveStripeAccountTenant,
} from '../modules/donations/stripe-connect';

/**
 * Stripe tries to deliver an event for three days, and keeps it for 30. This finds the events that no
 * delivery brought and stores them in `webhook_events` as the two webhook routes do, so the webhook worker
 * applies them. An event is stored once: `stripe_event_id` is unique, and `webhook_events` keeps a
 * processed event for longer than Stripe lists it (`prune_retention`).
 *
 * Both lists of types are the ones the endpoints subscribe to (deploy/PROD-CHECKLIST.md and
 * GO-LIVE-CHECKLIST.md) and the worker handles. Stripe takes at most 20 types in a request.
 */
export const PLATFORM_EVENT_TYPES = [
  'checkout.session.completed',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'invoice.paid',
  'invoice.payment_failed',
] as const;

export const CONNECTED_EVENT_TYPES = [
  'checkout.session.completed',
  'invoice.payment_succeeded',
  'invoice.payment_failed',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'charge.refunded',
  'refund.failed',
  'charge.dispute.created',
  'charge.dispute.funds_withdrawn',
  'charge.dispute.closed',
  'account.updated',
] as const;

const PAGE_SIZE = 100;
const PLATFORM_SOURCE = 'platform';

/** The accounts to ask: the platform's own, and every one a workspace has or had. None without real keys. */
export async function missedStripeEventSources(db: Kysely<Models>): Promise<EventSource[]> {
  if (isMockMode) return [];
  // Without its secret a route takes no events, so this takes none either.
  const accounts = env.stripeConnectWebhookSecret ? await listStripeAccounts() : [];
  return [
    ...(env.stripeWebhookSecret ? [source(db, PLATFORM_SOURCE, true, PLATFORM_EVENT_TYPES)] : []),
    ...accounts.map(({ id, current }) => source(db, id, current, CONNECTED_EVENT_TYPES, id)),
  ];
}

function source(
  db: Kysely<Models>,
  name: string,
  reportRefusal: boolean,
  types: readonly string[],
  accountId?: string,
): EventSource {
  return {
    name,
    reportRefusal,
    forgets: true,
    explain,
    recover: async ({ from, to }, done) => {
      // Stripe counts in whole seconds. An event of the first second may be listed twice; it is stored once.
      await recoverPeriod(
        { from: Math.floor(from.getTime() / 1000), to: Math.floor(to.getTime() / 1000) },
        {
          list: (created, after) => listEvents(types, created, accountId, after),
          store: (events) => storeMissing(db, events, accountId),
        },
        done,
      );
    },
  };
}

function listEvents(
  types: readonly string[],
  created: { gte: number; lt: number },
  accountId: string | undefined,
  startingAfter: string | undefined,
): Promise<Stripe.ApiList<Stripe.Event>> {
  return getStripe().events.list(
    { types: [...types], created, limit: PAGE_SIZE, ...(startingAfter ? { starting_after: startingAfter } : {}) },
    accountId ? { stripeAccount: accountId } : undefined,
  );
}

interface PeriodAccess {
  list(created: { gte: number; lt: number }, startingAfter?: string): Promise<Stripe.ApiList<Stripe.Event>>;
  store(events: readonly Stripe.Event[]): Promise<number>;
}

/**
 * Stripe lists the newest event first, but the worker applies events in the order they are stored. So a
 * period with more than one page is halved until each part fits in one, and the older half goes first. At
 * most a page of events is in memory, except when more than that happened in one second. Returns false when
 * `done` asked to stop.
 */
async function recoverPeriod(
  { from, to }: { from: number; to: number },
  access: PeriodAccess,
  done: (until: Date, found: number) => Promise<boolean>,
): Promise<boolean> {
  const page = await access.list({ gte: from, lt: to });
  if (page.has_more && to - from > 1) {
    const middle = Math.floor((from + to) / 2);
    return (
      (await recoverPeriod({ from, to: middle }, access, done)) &&
      (await recoverPeriod({ from: middle, to }, access, done))
    );
  }
  const events = [...page.data];
  let hasMore = page.has_more;
  while (hasMore) {
    const next = await access.list({ gte: from, lt: to }, events[events.length - 1]?.id);
    events.push(...next.data);
    hasMore = next.has_more && next.data.length > 0;
  }
  return done(new Date(to * 1000), await access.store(events.reverse()));
}

/** Stores the events that are not stored yet, in the given order. Returns how many there were. */
async function storeMissing(
  db: Kysely<Models>,
  events: readonly Stripe.Event[],
  accountId: string | undefined,
): Promise<number> {
  if (events.length === 0) return 0;
  const stored = await db
    .selectFrom('webhook_events')
    .select('stripe_event_id')
    .where(
      'stripe_event_id',
      'in',
      events.map((event) => event.id),
    )
    .execute();
  const known = new Set(stored.map((row) => row.stripe_event_id));
  const missing = events.filter((event) => !known.has(event.id));
  if (missing.length === 0) return 0;

  // Read now and not when the accounts were listed: the workspace can have been deleted since.
  const tenantId = accountId ? await resolveStripeAccountTenant(accountId) : null;
  if (tenantId === undefined) {
    logger.warn({ accountId, count: missing.length }, '[MissedStripeEvents] No workspace for this account; skipped');
    return 0;
  }
  const added = await db
    .insertInto('webhook_events')
    .values(
      missing.map((event) => ({
        tenant_id: tenantId,
        stripe_event_id: event.id,
        type: event.type,
        // The worker tells a gift from a plan payment by `account`. A listed event need not carry it.
        payload: JSON.stringify(markRecovered(accountId ? { ...event, account: accountId } : event)),
        status: 'pending',
        max_attempts: STRIPE_EVENT_MAX_ATTEMPTS,
      })),
    )
    .onConflict((oc) => oc.column('stripe_event_id').doNothing())
    .returning('id')
    .execute();
  return added.length;
}

function explain(err: unknown): SourceFailure {
  const message = err instanceof Error ? err.message : String(err);
  const type = typeof err === 'object' && err !== null && 'type' in err ? String(err.type) : '';
  // A wrong key is refused for every account.
  if (isTemporaryStripeFailure(err) || type === 'StripeAuthenticationError') return { kind: 'unavailable', message };
  if (isAccountAccessLost(err)) return { kind: 'refused', message };
  // The message of a database error can hold what was being stored.
  return {
    kind: 'failed',
    message: type.startsWith('Stripe') ? message : 'the events could not be stored, see the log',
  };
}
