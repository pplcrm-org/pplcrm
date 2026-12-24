import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { logger } from '../../logger';

/**
 * Staleness guard for Stripe events that overwrite state.
 *
 * Stripe delivers webhooks at-least-once and retries failures, and our own worker reschedules an
 * event for up to several hours, so an OLDER event can be processed AFTER a newer one about the same
 * Stripe object. Without this check the older event would overwrite the newer state (pledge status,
 * tenant plan, a resolved dispute) with an out-of-date snapshot.
 *
 * Every Stripe event payload carries a top-level `created` (unix seconds) and the full payload is
 * stored as jsonb on `webhook_events`, so ordering can be decided from data we already have — no
 * schema change. An event is stale when a row with `status = 'processed'`, a type in the same
 * family, and the same `data.object.id` exists with a strictly greater `created`.
 *
 * One family names its object differently: a `refund.failed` event is about the refund and holds the
 * charge's id in `data.object.charge`. It makes an older `charge.refunded` for that charge out of
 * date, because handling the failure stored the charge's refund total as Stripe gave it then.
 *
 * Otherwise this covers only events about the same Stripe object. It does NOT order across
 * object types (e.g. an `invoice.payment_failed` vs a `customer.subscription.updated` for the
 * same subscription) — those carry different object ids and different state, and cross-type
 * ordering has no correct answer from `created` alone.
 */

/** Newer events that make an `invoice.payment_failed` for the same invoice out of date. */
const INVOICE_OUTCOME_TYPES = ['invoice.paid', 'invoice.payment_succeeded', 'invoice.payment_failed'];
/** Newer events that make a `charge.dispute.created` for the same dispute out of date. */
const DISPUTE_TYPES = ['charge.dispute.created', 'charge.dispute.closed'];
/** Events that mark a gift disputed. Out of date once a newer one of DISPUTE_TYPES was processed. */
const DISPUTE_OPENED_TYPES = ['charge.dispute.created', 'charge.dispute.funds_withdrawn'];
const REFUND_FAILED_TYPE = 'refund.failed';
const SUBSCRIPTION_TYPE_PREFIX = 'customer.subscription.';

type Superseding = { prefix: string } | { types: string[] } | { typeNamingCharge: string };

/**
 * Which event types can supersede the given one, or null when the event must always be applied.
 * `invoice.payment_succeeded` is deliberately absent: it records money and must never be skipped.
 */
function supersedingTypes(eventType: string): Superseding | null {
  if (eventType.startsWith(SUBSCRIPTION_TYPE_PREFIX)) return { prefix: SUBSCRIPTION_TYPE_PREFIX };
  if (eventType === 'invoice.payment_failed') return { types: INVOICE_OUTCOME_TYPES };
  if (DISPUTE_OPENED_TYPES.includes(eventType)) return { types: DISPUTE_TYPES };
  if (eventType === 'charge.refunded') return { typeNamingCharge: REFUND_FAILED_TYPE };
  return null;
}

export async function isStaleStripeEvent(
  db: Kysely<Models>,
  opts: {
    /** Stripe event id (`evt_...`) — only used for the skip log line. */
    stripeEventId: string;
    eventType: string;
    /** The Stripe object id (`data.object.id`) this event describes. */
    objectId: string;
    /** This event's top-level `created` timestamp (unix seconds). */
    createdUnix: number;
    /**
     * Tenant owning the webhook row, when the ingest path resolved one (Connect events).
     * Platform billing events have no tenant on the row, so `null` skips the filter — safe
     * because Stripe object ids are unique and the type/object-id match already pins
     * the exact object.
     */
    tenantId: string | null;
  },
): Promise<boolean> {
  const superseding = supersedingTypes(opts.eventType);
  if (!superseding) return false;
  // Without a usable `created` we cannot judge order — apply the event as before.
  if (!Number.isFinite(opts.createdUnix) || opts.createdUnix <= 0) return false;

  let query = db
    .selectFrom('webhook_events')
    .select('id')
    .where('status', '=', 'processed')
    .where(
      'typeNamingCharge' in superseding
        ? sql<boolean>`payload -> 'data' -> 'object' ->> 'charge' = ${opts.objectId}`
        : sql<boolean>`payload -> 'data' -> 'object' ->> 'id' = ${opts.objectId}`,
    )
    .where(sql<boolean>`(payload ->> 'created')::bigint > ${opts.createdUnix}`)
    .limit(1);
  if ('prefix' in superseding) query = query.where('type', 'like', `${superseding.prefix}%`);
  else if ('types' in superseding) query = query.where('type', 'in', superseding.types);
  else query = query.where('type', '=', superseding.typeNamingCharge);
  if (opts.tenantId !== null) {
    query = query.where('tenant_id', '=', opts.tenantId);
  }
  const newerProcessed = await query.executeTakeFirst();

  if (!newerProcessed) return false;

  logger.info(
    {
      stripeEventId: opts.stripeEventId,
      type: opts.eventType,
      objectId: opts.objectId,
      createdUnix: opts.createdUnix,
    },
    'Skipping stale Stripe event: a newer event for the same object was already processed',
  );
  return true;
}
