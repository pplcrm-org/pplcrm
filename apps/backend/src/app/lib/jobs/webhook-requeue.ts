import type { Kysely } from 'kysely';
import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { STRIPE_EVENT_MAX_ATTEMPTS } from './webhook-retry-policy';

/**
 * Operator-only re-queue of stored Stripe events that used up their attempts.
 *
 * Cross-tenant on purpose, so it is reachable only from `requeue-webhook-events-cli.ts`, which needs
 * database credentials. Never expose it through tRPC or REST: a workspace admin must not be able to
 * see or re-run another workspace's payment events.
 */

/** No payload here: it holds donor names and addresses, which do not belong in a terminal. */
export interface FailedWebhookEvent {
  id: string;
  tenant_id: string | null;
  stripe_event_id: string;
  type: string;
  attempts: number;
  error: string | null;
}

export async function listFailedWebhookEvents(db: Kysely<Models>): Promise<FailedWebhookEvent[]> {
  return db
    .selectFrom('webhook_events')
    .select(['id', 'tenant_id', 'stripe_event_id', 'type', 'attempts', 'error'])
    .where('status', '=', 'failed')
    .orderBy('id', 'asc')
    .execute();
}

/**
 * Give the named events a fresh set of attempts, starting now. Returns the ids actually re-queued:
 * an id that is not currently 'failed' is left alone, so a pending, running or processed event
 * cannot be restarted by a mistyped id or by running the command twice.
 */
export async function requeueFailedWebhookEvents(db: Kysely<Models>, ids: readonly string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const now = new Date();
  const rows = await db
    .updateTable('webhook_events')
    .set({
      status: 'pending',
      attempts: 0,
      max_attempts: STRIPE_EVENT_MAX_ATTEMPTS,
      run_at: now,
      locked_at: null,
      locked_by: null,
      updated_at: now,
    })
    .where('id', 'in', ids)
    .where('status', '=', 'failed')
    .returning('id')
    .execute();
  return rows.map((row) => String(row.id));
}
