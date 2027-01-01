import type { Kysely } from 'kysely';
import { sql } from 'kysely';
import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { ConflictError } from '../../errors/app-errors';
import { tenantMayUseApi } from '../../lib/api-access';
import { BaseRepository } from '../../lib/base.repo';
import { OutsideServiceError } from '../../lib/jobs/job-errors';
import type { JobFailureHook } from '../../lib/jobs/job-failure-hook';
import { findStaffAlertRecipient } from '../../lib/tenant-members';
import { runWithTenant } from '../../lib/tenant-context';
import { logger } from '../../logger';
import { assertSafeOutboundUrl, resolveSafeOutboundHost } from '../../lib/outbound-url-guard';

/** Webhooks one workspace may have, over all events. */
export const MAX_SUBSCRIPTIONS_PER_TENANT = 100;
const HTTP_GONE = 410;
/** See `ZapierService.removeIfDead`. */
const DEAD_WEBHOOK_FAILED_EVENTS = 5;
const DEAD_WEBHOOK_MIN_AGE_MS = 3 * 24 * 60 * 60 * 1000;
const DEAD_WEBHOOK_WINDOW_MS = 6 * 24 * 60 * 60 * 1000;

export const ZAPIER_EVENT_TYPES = [
  'person_created',
  'person_updated',
  'person_deleted',
  'person_tag_added',
  'person_tag_removed',
  'donation_received',
  'form_submitted',
  'event_registered',
] as const;

export type ZapierEventType = (typeof ZAPIER_EVENT_TYPES)[number];

function pickPersonFields(p: Record<string, unknown>): Record<string, unknown> {
  if (!p) return {};
  return {
    id: p['id'] ? String(p['id']) : null,
    first_name: p['first_name'] ?? null,
    last_name: p['last_name'] ?? null,
    email: p['email'] ?? null,
    email2: p['email2'] ?? null,
    mobile: p['mobile'] ?? null,
    home_phone: p['home_phone'] ?? null,
    linkedin: p['linkedin'] ?? null,
    twitter: p['twitter'] ?? null,
    facebook: p['facebook'] ?? null,
    instagram: p['instagram'] ?? null,
    notes: p['notes'] ?? null,
    created_at: p['created_at'] ?? null,
    updated_at: p['updated_at'] ?? null,
  };
}

export { pickPersonFields };

/** Rows per INSERT. A statement may carry 65,535 values, and one job uses six. */
const DELIVERY_INSERT_BATCH = 1_000;

export async function queueZapierTrigger(
  db: Kysely<Models>,
  tenant_id: string,
  event_type: ZapierEventType,
  data: Record<string, unknown>,
): Promise<void> {
  await queueZapierTriggers(db, tenant_id, event_type, [data]);
}

/**
 * The same event for many records: the webhooks are read once, and the jobs are inserted in batches.
 * Nothing is queued for a workspace that may not use the API now. Its webhooks are kept, and are called
 * again for events after it regains the API.
 */
export async function queueZapierTriggers(
  db: Kysely<Models>,
  tenant_id: string,
  event_type: ZapierEventType,
  records: Record<string, unknown>[],
): Promise<void> {
  if (records.length === 0) return;
  const subs = await db
    .selectFrom('zapier_subscriptions')
    .select('id')
    .where('tenant_id', '=', tenant_id)
    .where('event_type', '=', event_type)
    .execute();
  if (subs.length === 0) return;
  if (!(await tenantMayUseApi(db, tenant_id))) return;

  // One job per webhook and record, so that each is retried on its own and one that fails cannot
  // make the others receive the event twice.
  const deliveries = records.flatMap((data) => subs.map((sub) => ({ data, subscription_id: String(sub.id) })));
  for (let i = 0; i < deliveries.length; i += DELIVERY_INSERT_BATCH) {
    await insertDeliveryJobs(db, tenant_id, event_type, deliveries.slice(i, i + DELIVERY_INSERT_BATCH));
  }
}

async function insertDeliveryJobs(
  db: Kysely<Models>,
  tenant_id: string,
  event_type: ZapierEventType,
  deliveries: Array<{ data: Record<string, unknown>; subscription_id: string }>,
): Promise<void> {
  if (deliveries.length === 0) return;
  await db
    .insertInto('background_jobs')
    .values(
      deliveries.map(({ data, subscription_id }) => ({
        tenant_id,
        queue: 'default',
        status: 'pending' as const,
        payload: JSON.stringify({ type: 'zapier_trigger', tenant_id, event_type, data, subscription_id }),
        run_at: new Date(),
        max_attempts: 5,
      })),
    )
    .execute();
}

export class ZapierService {
  private get db() {
    return BaseRepository.dbInstance;
  }

  async getSubscriptions(tenant_id: string) {
    return this.db
      .selectFrom('zapier_subscriptions')
      .select(['id', 'event_type', 'webhook_url', 'created_at', 'updated_at'])
      .where('tenant_id', '=', tenant_id)
      .execute();
  }

  /**
   * Register one webhook for one event and return the subscription id — the REST-hooks
   * contract: Zapier stores the id at subscribe time and later unsubscribes with it.
   * Several subscriptions per (tenant, event) are allowed (one per Zap); only the exact
   * same URL dedupes, via uq_zapier_subscriptions_tenant_event_url.
   */
  async subscribe(tenant_id: string, event_type: ZapierEventType, webhook_url: string): Promise<{ id: string }> {
    // SSRF (H1): the backend POSTs to this URL from inside the Azure network, so a
    // tenant could otherwise aim it at the cloud metadata endpoint or a loopback port.
    // Rejected here for a clear error; re-checked at request time against DNS rebinding.
    assertSafeOutboundUrl(webhook_url);
    // Subscribing the same URL to the same event again is always allowed: it adds nothing.
    const existing = await this.getSubscriptions(tenant_id);
    const isNew = !existing.some((sub) => sub.event_type === event_type && sub.webhook_url === webhook_url);
    if (isNew && existing.length >= MAX_SUBSCRIPTIONS_PER_TENANT) {
      throw new ConflictError(
        `This workspace already has ${MAX_SUBSCRIPTIONS_PER_TENANT} webhooks, which is the limit. ` +
          `Remove one you no longer use, then try again.`,
      );
    }
    const row = await this.db
      .insertInto('zapier_subscriptions')
      .values({ tenant_id, event_type, webhook_url })
      .onConflict((oc) =>
        oc.columns(['tenant_id', 'event_type', 'webhook_url']).doUpdateSet({ updated_at: new Date() }),
      )
      .returning('id')
      .executeTakeFirstOrThrow();
    return { id: String(row.id) };
  }

  /** Remove every webhook for an event type (the in-app/tRPC "disconnect this event" action). */
  async unsubscribe(tenant_id: string, event_type: ZapierEventType): Promise<void> {
    await this.db
      .deleteFrom('zapier_subscriptions')
      .where('tenant_id', '=', tenant_id)
      .where('event_type', '=', event_type)
      .execute();
  }

  /** Remove one subscription by id. Tenant-scoped; deleting an id that is missing or belongs
   *  to another tenant removes nothing, so the REST route can stay idempotent. */
  async unsubscribeById(tenant_id: string, id: string): Promise<void> {
    await this.db.deleteFrom('zapier_subscriptions').where('tenant_id', '=', tenant_id).where('id', '=', id).execute();
  }

  /**
   * Send one event to one webhook. Throws an `OutsideServiceError` when it was not accepted, so the
   * job is tried again over about 8.5 hours. A 410 answer means the webhook is gone for good (the
   * REST-hooks contract), so the subscription is removed.
   */
  async fireTrigger(
    tenant_id: string,
    event_type: ZapierEventType,
    data: Record<string, unknown>,
    subscription_id?: string,
  ): Promise<void> {
    if (subscription_id === undefined) {
      // A job queued before each webhook had its own.
      await queueZapierTrigger(this.db, tenant_id, event_type, data);
      return;
    }

    const sub = await this.db
      .selectFrom('zapier_subscriptions')
      .select('webhook_url')
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', subscription_id)
      .executeTakeFirst();
    if (!sub) return; // Unsubscribed since the event.

    // The URL is a bearer secret (anyone holding a Zapier/Make hook URL can post to it), so log the
    // tenant, event and subscription, never the target. See finding M9.
    const context = { tenant_id, event_type, subscription_id };
    let status: number;
    try {
      // Re-resolve immediately before the request: a hostname that was public when
      // subscribed can be re-pointed at an internal address afterwards.
      await resolveSafeOutboundHost(sub.webhook_url);
      const response = await fetch(sub.webhook_url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
        // Never follow a redirect — a public URL that 302s to 169.254.169.254 would
        // otherwise walk straight past the checks above.
        redirect: 'manual',
        signal: AbortSignal.timeout(15000),
      });
      status = response.status;
    } catch (err: unknown) {
      logger.warn({ ...context, err }, '[ZapierTrigger] POST error');
      throw new OutsideServiceError('The webhook could not be reached');
    }

    if (status >= 200 && status < 300) return;
    if (status === HTTP_GONE) {
      logger.info(context, '[ZapierTrigger] Webhook answered 410 Gone — removing the subscription');
      await this.unsubscribeById(tenant_id, subscription_id);
      return;
    }
    logger.warn({ ...context, status }, '[ZapierTrigger] POST failed');
    throw new OutsideServiceError(`The webhook answered with status ${status}`);
  }

  /**
   * Called when one event could not be delivered in all its attempts. Removes the webhook, and tells
   * the workspace, once at least DEAD_WEBHOOK_FAILED_EVENTS events were given up with none delivered
   * since the first of them, and the first was given up at least DEAD_WEBHOOK_MIN_AGE_MS ago.
   */
  async removeIfDead(tenant_id: string, subscription_id: string): Promise<void> {
    const jobs = (status: 'completed' | 'failed') =>
      this.db
        .selectFrom('background_jobs')
        .where('tenant_id', '=', tenant_id)
        .where('status', '=', status)
        .where(sql`payload->>'type'`, '=', 'zapier_trigger')
        .where(sql`payload->>'subscription_id'`, '=', subscription_id);

    const lastDelivered = await jobs('completed')
      .select((eb) => eb.fn.max('updated_at').as('at'))
      .executeTakeFirst();
    // Finished jobs are deleted after 7 days, so an older failure may have been followed by a delivery
    // that no longer shows.
    const windowStart = Date.now() - DEAD_WEBHOOK_WINDOW_MS;
    const since = new Date(Math.max(windowStart, lastDelivered?.at ? new Date(lastDelivered.at).getTime() : 0));
    const failures = await jobs('failed')
      .select((eb) => [eb.fn.countAll<string>().as('count'), eb.fn.min('updated_at').as('first')])
      .where('updated_at', '>', since)
      .executeTakeFirst();
    if (Number(failures?.count ?? 0) < DEAD_WEBHOOK_FAILED_EVENTS || !failures?.first) return;
    if (Date.now() - new Date(failures.first).getTime() < DEAD_WEBHOOK_MIN_AGE_MS) return;

    await this.db.transaction().execute(async (trx) => {
      const removed = await trx
        .deleteFrom('zapier_subscriptions')
        .where('tenant_id', '=', tenant_id)
        .where('id', '=', subscription_id)
        .returning('event_type')
        .executeTakeFirst();
      if (!removed) return;
      logger.warn({ tenant_id, subscription_id }, '[ZapierTrigger] Webhook removed after repeated failures');
      const user = await findStaffAlertRecipient(trx, tenant_id);
      if (!user) return;
      await trx
        .insertInto('notifications')
        .values({
          tenant_id,
          user_id: user.id,
          title: 'A webhook was switched off',
          message:
            `A Zapier or webhook connection for the event "${removed.event_type}" stopped accepting data, ` +
            `so pplCRM no longer calls it. To start it again, switch the Zap off and on, or subscribe the webhook again.`,
          type: 'warning',
          read: false,
        })
        .execute();
    });
  }
}

/** Removes a webhook that keeps failing. See `ZapierService.removeIfDead`. */
export const zapierTriggerFailureHook: JobFailureHook = {
  name: 'zapier-trigger',
  requiresRowMarkedFailed: true,
  matches: (payload) => payload['type'] === 'zapier_trigger' && payload['subscription_id'] != null,
  async onPermanentFailure({ payload }) {
    const tenantId = String(payload['tenant_id']);
    const subscriptionId = String(payload['subscription_id']);
    await runWithTenant(tenantId, () => new ZapierService().removeIfDead(tenantId, subscriptionId));
  },
};
