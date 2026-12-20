import { createPublicKey, createVerify } from 'crypto';
import type { FastifyPluginCallback, FastifyRequest } from 'fastify';
import { BaseRepository } from '../../../lib/base.repo';
import { runWithTenant } from '../../../lib/tenant-context';
import { CampaignSubscriptionsRepo } from '../../campaigns/repositories/campaign-subscriptions.repo';
import { applyAutomationTripwires, applyEngagementTripwires } from '../send-guards';
import { env } from '../../../../env';
import { logger } from '../../../logger';
import { sql, type Insertable, type Transaction } from 'kysely';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';

const db = new BaseRepository('newsletters').db;
const subscriptions = new CampaignSubscriptionsRepo();

/**
 * SendGrid posts a batch of events at once, and a busy send exceeds the server-wide 1 MiB. Applies
 * to this route only.
 */
const WEBHOOK_BODY_LIMIT_BYTES = 5 * 1024 * 1024;

/**
 * After this many failures a retry can cure, the rest of the batch is left for the redelivery: when
 * the database is down, waiting for every event to fail would hold the request open for minutes.
 */
const MAX_RETRYABLE_FAILURES = 5;

/**
 * Postgres error classes caused by the event itself: data exception (22), constraint violation (23),
 * program limit exceeded (54). The same event would fail the same way on every redelivery. Anything
 * else (connection, timeout, deadlock, missing column) can succeed later.
 */
const PERMANENT_SQLSTATE = /^(22|23|54)/;

function isPermanentFailure(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    typeof err.code === 'string' &&
    PERMANENT_SQLSTATE.test(err.code)
  );
}

const CONSENT_EVENTS = new Set(['unsubscribe', 'group_unsubscribe', 'bounce', 'spamreport']);

/**
 * Consent/suppression side-effects of a SendGrid event (§15):
 *  - unsubscribe → unsubscribed in the CAMPAIGN whose newsletter carried the link
 *  - bounce → global hard_bounce suppression (address is dead everywhere)
 *  - spamreport → global spam_complaint suppression
 */
async function applyConsentSideEffects(
  trx: Transaction<Models>,
  input: {
    tenantId: string;
    campaignId: string | null;
    eventType: string;
    email: string;
    occurredAt: Date;
    bounceType: string | null;
  },
): Promise<void> {
  const { tenantId, campaignId, eventType, email, occurredAt, bounceType } = input;
  if (!email) return;
  if (eventType === 'unsubscribe' || eventType === 'group_unsubscribe') {
    if (campaignId) {
      const changed = await subscriptions.unsubscribeByEmail(
        { tenant_id: tenantId, campaign_id: campaignId, email },
        trx,
      );
      // Normal when they had already unsubscribed another way; otherwise their consent is not on file.
      if (changed === 0) logger.warn({ tenantId, campaignId }, 'Unsubscribe event changed no subscription');
    }
  } else if (eventType === 'bounce' || eventType === 'spamreport') {
    // A SendGrid `bounce` with type 'blocked' is a SOFT failure (greylisting, transient reputation),
    // not a dead address — permanently suppressing it would silently shrink every future send off a
    // one-off incident. Only hard bounces and spam complaints suppress.
    if (eventType === 'bounce' && bounceType === 'blocked') return;
    const reason = eventType === 'bounce' ? 'hard_bounce' : 'spam_complaint';
    await trx
      .insertInto('email_suppressions')
      // Store the address lowercased so suppression checks (which compare case-insensitively) match
      // persons stored with mixed-case addresses.
      .values({ tenant_id: tenantId, email: email.toLowerCase(), reason, occurred_at: occurredAt })
      .onConflict((oc) => oc.columns(['tenant_id', 'email', 'reason']).doNothing())
      .execute();
  }
}

/** Marks a failure as coming from the consent step, so it is not logged as a failed insert. */
class ConsentStepError extends Error {
  constructor(cause: unknown) {
    super('Applying the unsubscribe or suppression failed', { cause });
  }
}

/**
 * Store one newsletter event and apply its consent effects in one transaction. A failed consent step
 * takes the event row back out, so the redelivery does both again; an event that is already stored
 * had its effects applied, so a redelivery skips them (the person may have subscribed again since).
 */
async function recordNewsletterEvent(
  row: Insertable<Models['newsletter_events']>,
  consent: Parameters<typeof applyConsentSideEffects>[1],
): Promise<void> {
  const insert = (conn: typeof db) =>
    conn
      .insertInto('newsletter_events')
      .values(row)
      .onConflict((oc) => oc.column('sg_event_id').doNothing())
      .returning('id')
      .executeTakeFirst();

  if (!CONSENT_EVENTS.has(consent.eventType)) {
    await insert(db);
    return;
  }
  await db.transaction().execute(async (trx) => {
    if (!(await insert(trx))) return;
    try {
      await applyConsentSideEffects(trx, consent);
    } catch (err) {
      throw new ConsentStepError(err);
    }
  });
}

const SIGNATURE_HEADER = 'x-twilio-email-event-webhook-signature';
const TIMESTAMP_HEADER = 'x-twilio-email-event-webhook-timestamp';

/**
 * How far the signed timestamp may be from our clock. A signature stays valid forever, so without
 * a freshness window a single captured delivery can be replayed indefinitely. Newsletter events
 * dedupe on `sg_event_id`, consent side effects included, but the automation suppressions and
 * `workflow_runs` stamping re-run on every replay. Wide enough to absorb clock skew and SendGrid's
 * own retry backoff.
 */
const SIGNATURE_MAX_AGE_MS = 10 * 60 * 1000;

/** The age the delivery claims, or null without a numeric timestamp. Not verified: for the log only. */
function signedAgoSeconds(timestamp?: string): number | null {
  const signedAt = Number(timestamp);
  return timestamp && Number.isFinite(signedAt) ? Math.round(Date.now() / 1000 - signedAt) : null;
}

/**
 * Verifies a SendGrid Signed Event Webhook request.
 * SendGrid signs `timestamp + rawBody` with an ECDSA (P-256) key; we verify it
 * against the base64-DER public verification key configured in the dashboard.
 */
function verifySendGridSignature(rawBody: string, signature?: string, timestamp?: string): boolean {
  const verificationKey = env.sendgridWebhookVerificationKey;
  if (!verificationKey || !signature || !timestamp) {
    return false;
  }

  // Freshness first: reject a stale (replayed) delivery before spending a signature verification.
  // SendGrid sends seconds since the epoch.
  const signedAtMs = Number(timestamp) * 1000;
  if (!Number.isFinite(signedAtMs) || Math.abs(Date.now() - signedAtMs) > SIGNATURE_MAX_AGE_MS) {
    return false;
  }

  try {
    const publicKey = createPublicKey({
      key: Buffer.from(verificationKey, 'base64'),
      format: 'der',
      type: 'spki',
    });
    const verifier = createVerify('sha256');
    verifier.update(timestamp + rawBody);
    verifier.end();
    return verifier.verify(publicKey, Buffer.from(signature, 'base64'));
  } catch {
    return false;
  }
}

/** Shape of a single SendGrid Event Webhook payload entry (all fields optional — inbound/untrusted). */
interface SendGridEvent {
  newsletter_id?: string;
  tenant_id?: string;
  /** Present on automation send_email deliveries — engagement stamps onto this run. */
  workflow_run_id?: string;
  sg_event_id?: string;
  sg_message_id?: string;
  event?: string;
  email?: string;
  url?: string;
  ip?: string;
  useragent?: string;
  reason?: string;
  type?: string;
  timestamp?: number;
}

const NUMERIC_ID = /^\d+$/;

/** True when the fields the route relies on have the types it relies on. */
function isWellFormed(ev: SendGridEvent): boolean {
  const ids: unknown[] = [ev.tenant_id, ev.newsletter_id, ev.workflow_run_id];
  const texts: unknown[] = [ev.sg_event_id, ev.event, ev.email];
  return (
    ids.every((id) => !id || NUMERIC_ID.test(String(id))) &&
    texts.every((text) => !text || typeof text === 'string') &&
    (!ev.timestamp || !Number.isNaN(new Date(ev.timestamp * 1000).getTime()))
  );
}

/**
 * Automation-email events carry workflow_run_id (no newsletter_id). Opens/clicks stamp the run
 * row — that's what step conditions ("only if the previous email wasn't opened") and sequence
 * exit goals read — and bounces/complaints suppress the address exactly like newsletter events.
 * COALESCE keeps the stamp idempotent (first engagement wins), and the tenant_id filter keeps a
 * forged/mismatched event from touching another tenant's runs. A click also stamps the open:
 * clicks are the reliable signal (Apple Mail Privacy Protection auto-opens make opens noisy).
 */
async function applyAutomationEvent(ev: SendGridEvent): Promise<void> {
  const tenantId = String(ev.tenant_id);
  const runId = String(ev.workflow_run_id);
  const eventType = ev.event || '';
  const occurredAt = ev.timestamp ? new Date(ev.timestamp * 1000) : new Date();

  if (eventType === 'open' || eventType === 'click') {
    await db
      .updateTable('workflow_runs')
      .set(
        eventType === 'click'
          ? {
              clicked_at: sql`COALESCE(clicked_at, ${occurredAt})`,
              opened_at: sql`COALESCE(opened_at, ${occurredAt})`,
            }
          : { opened_at: sql`COALESCE(opened_at, ${occurredAt})` },
      )
      .where('tenant_id', '=', tenantId)
      .where('id', '=', runId)
      .execute();
  } else if ((eventType === 'bounce' || eventType === 'spamreport') && ev.email) {
    // A SendGrid `bounce` with type 'blocked' is a SOFT failure (greylisting, transient reputation),
    // not a dead address — permanently suppressing it would silently shrink every future send off a
    // one-off incident. Only hard bounces and spam complaints suppress and stamp the tripwire.
    const isHardBounce = eventType === 'bounce' && ev.type !== 'blocked';
    if (eventType === 'spamreport' || isHardBounce) {
      const reason = eventType === 'bounce' ? 'hard_bounce' : 'spam_complaint';
      await db
        .insertInto('email_suppressions')
        // Store the address lowercased so suppression checks (which compare case-insensitively) match
        // persons stored with mixed-case addresses.
        .values({ tenant_id: tenantId, email: ev.email.toLowerCase(), reason, occurred_at: occurredAt })
        .onConflict((oc) => oc.columns(['tenant_id', 'email', 'reason']).doNothing())
        .execute();

      // Stamp the run for the automation abuse tripwires. COALESCE keeps the stamp idempotent.
      await db
        .updateTable('workflow_runs')
        .set(
          eventType === 'spamreport'
            ? { spam_reported_at: sql`COALESCE(spam_reported_at, ${occurredAt})` }
            : { bounced_at: sql`COALESCE(bounced_at, ${occurredAt})` },
        )
        .where('tenant_id', '=', tenantId)
        .where('id', '=', runId)
        .execute();
    }
  }
}

const newslettersWebhookRoute: FastifyPluginCallback = (fastify, _opts, done) => {
  fastify.post('/webhook', { bodyLimit: WEBHOOK_BODY_LIMIT_BYTES }, async (req: FastifyRequest, reply) => {
    // req.body is the raw string (see content-type parser in fastify.server.ts)
    const rawBody = typeof req.body === 'string' ? req.body : '';
    const signature = req.headers[SIGNATURE_HEADER] as string | undefined;
    const timestamp = req.headers[TIMESTAMP_HEADER] as string | undefined;

    if (!verifySendGridSignature(rawBody, signature, timestamp)) {
      // Shows whether SendGrid keeps the first timestamp when it retries: those would end up here.
      req.log.warn({ signedAgoSeconds: signedAgoSeconds(timestamp) }, 'Refused a SendGrid event delivery');
      return reply.code(401).send({ error: 'Unauthorized' });
    }

    let parsedBody: unknown;
    try {
      parsedBody = JSON.parse(rawBody);
    } catch {
      return reply.code(400).send({ error: 'Invalid payload' });
    }

    const events: SendGridEvent[] = Array.isArray(parsedBody) ? parsedBody : [parsedBody as SendGridEvent];

    try {
      const processedNewsletters = new Set<string>();
      // Tenants whose automation sends took a bounce/complaint in this batch — the automation
      // tripwires re-evaluate for each after all events are applied.
      const automationTripwireTenants = new Set<string>();
      const newsletters = new Map<string, { campaignId: string | null } | null>();

      // Any failure that a retry can cure makes the answer 503, and SendGrid sends the batch again.
      let retryableFailures = 0;
      const noteFailure = (err: unknown, message: string): void => {
        const permanent = isPermanentFailure(err);
        if (!permanent) retryableFailures++;
        req.log.error(err, `${message} (${permanent ? 'skipped' : 'asking SendGrid to retry'})`);
      };

      /** The newsletter an event names, or null when this tenant has no such newsletter. */
      const findNewsletter = async (tenantId: string, newsletterId: string) => {
        const key = `${tenantId}:${newsletterId}`;
        const known = newsletters.get(key);
        if (known !== undefined) return known;
        const row = await db
          .selectFrom('newsletters')
          .select(['campaign_id'])
          .where('tenant_id', '=', tenantId)
          .where('id', '=', newsletterId)
          .executeTakeFirst();
        const found = row ? { campaignId: row.campaign_id ? String(row.campaign_id) : null } : null;
        newsletters.set(key, found);
        return found;
      };

      // Insert all events that have newsletter_id and tenant_id
      for (const ev of events) {
        if (retryableFailures >= MAX_RETRYABLE_FAILURES) break;
        if (!ev || !ev.tenant_id || !ev.sg_event_id) {
          continue;
        }
        if (!isWellFormed(ev)) {
          req.log.warn({ sgEventId: ev.sg_event_id }, 'Skipped a malformed SendGrid event');
          continue;
        }

        // Automation emails: stamp engagement on the workflow run instead of newsletter stats.
        if (!ev.newsletter_id && ev.workflow_run_id) {
          try {
            await runWithTenant(String(ev.tenant_id), () => applyAutomationEvent(ev));
            if (ev.event === 'bounce' || ev.event === 'spamreport') {
              automationTripwireTenants.add(String(ev.tenant_id));
            }
          } catch (automationErr) {
            noteFailure(automationErr, `Failed to apply automation event ${ev.sg_event_id}`);
          }
          continue;
        }
        if (!ev.newsletter_id) {
          continue;
        }

        const newsletterId = String(ev.newsletter_id);
        const tenantId = String(ev.tenant_id);
        const eventType = ev.event || '';
        // Stored in lowercase, so reports and engagement rules see one address as one person.
        const email = (ev.email || '').trim().toLowerCase();
        const sgEventId = ev.sg_event_id;
        const sgMessageId = ev.sg_message_id || null;
        const url = ev.url || null;
        const ip = ev.ip || null;
        const userAgent = ev.useragent || null;
        // Bounce diagnostics for the report: reason ("Mailbox does not exist")
        // on bounce/dropped events, type 'bounce' (hard) / 'blocked' (soft) on bounces.
        const reason = typeof ev.reason === 'string' && ev.reason ? ev.reason : null;
        const bounceType = eventType === 'bounce' && typeof ev.type === 'string' && ev.type ? ev.type : null;
        const timestamp = ev.timestamp ? new Date(ev.timestamp * 1000) : new Date();

        try {
          const newsletter = await runWithTenant(tenantId, () => findNewsletter(tenantId, newsletterId));
          if (!newsletter) {
            req.log.warn({ sgEventId, tenantId, newsletterId }, 'Skipped a SendGrid event for an unknown newsletter');
            continue;
          }

          await runWithTenant(tenantId, () =>
            recordNewsletterEvent(
              {
                tenant_id: tenantId,
                newsletter_id: newsletterId,
                email,
                event_type: eventType,
                sg_event_id: sgEventId,
                sg_message_id: sgMessageId,
                url,
                ip,
                user_agent: userAgent,
                reason,
                bounce_type: bounceType,
                timestamp,
                created_at: new Date(),
              },
              { tenantId, campaignId: newsletter.campaignId, eventType, email, occurredAt: timestamp, bounceType },
            ),
          );
          // Also for an event that was already stored: the delivery that stored it may have failed
          // before the recompute below.
          processedNewsletters.add(`${tenantId}:${newsletterId}`);
        } catch (err) {
          if (err instanceof ConsentStepError) {
            noteFailure(err.cause, `Failed to apply the unsubscribe or suppression of webhook event ${sgEventId}`);
          } else {
            noteFailure(err, `Failed to insert webhook event ${sgEventId}`);
          }
        }
      }

      // Recompute aggregates for each processed newsletter
      for (const key of processedNewsletters) {
        const [tenantId, newsletterId] = key.split(':') as [string, string];

        const recompute = runWithTenant(tenantId, () =>
          db.transaction().execute(async (trx) => {
            // 1. Fetch aggregates
            const stats = await trx
              .selectFrom('newsletter_events')
              .select([
                sql<number>`COUNT(id) FILTER (WHERE event_type = 'delivered')`.as('delivered'),
                sql<number>`COUNT(id) FILTER (WHERE event_type IN ('bounce', 'dropped'))`.as('bounced'),
                sql<number>`COUNT(DISTINCT lower(email)) FILTER (WHERE event_type = 'open')`.as('unique_opens'),
                sql<number>`COUNT(DISTINCT lower(email)) FILTER (WHERE event_type = 'click')`.as('unique_clicks'),
                sql<number>`COUNT(id) FILTER (WHERE event_type = 'unsubscribe')`.as('unsubscribes'),
                sql<number>`COUNT(id) FILTER (WHERE event_type = 'spamreport')`.as('spamreports'),
                sql<Date | null>`MAX(timestamp) FILTER (WHERE event_type IN ('open', 'click'))`.as('last_engagement'),
              ])
              .where('newsletter_id', '=', newsletterId)
              .where('tenant_id', '=', tenantId)
              .executeTakeFirst();

            // 2. Fetch top links clicked
            const topLinksResult = await trx
              .selectFrom('newsletter_events')
              .select(['url'])
              .select(({ fn }) => fn.count<number>('id').as('clicks'))
              .where('newsletter_id', '=', newsletterId)
              .where('tenant_id', '=', tenantId)
              .where('event_type', '=', 'click')
              .where('url', 'is not', null)
              .groupBy('url')
              .orderBy('clicks', 'desc')
              .execute();

            const topLinks = topLinksResult.map((l) => ({
              url: l.url,
              clicks: Number(l.clicks),
            }));

            // 3. Update the newsletters table row
            const newsletter = await trx
              .selectFrom('newsletters')
              .select(['total_recipients'])
              .where('id', '=', newsletterId)
              .where('tenant_id', '=', tenantId)
              .executeTakeFirst();

            const totalRecipients = Number(newsletter?.total_recipients ?? 0);
            const uniqueOpens = Number(stats?.unique_opens ?? 0);
            const uniqueClicks = Number(stats?.unique_clicks ?? 0);

            const openRate = totalRecipients > 0 ? (uniqueOpens / totalRecipients) * 100 : 0;
            const clickRate = totalRecipients > 0 ? (uniqueClicks / totalRecipients) * 100 : 0;

            await trx
              .updateTable('newsletters')
              .set({
                delivered_count: Number(stats?.delivered ?? 0),
                bounce_count: Number(stats?.bounced ?? 0),
                unique_opens: uniqueOpens,
                unique_clicks: uniqueClicks,
                unsubscribe_count: Number(stats?.unsubscribes ?? 0),
                spam_complaint_count: Number(stats?.spamreports ?? 0),
                last_engagement_at: stats?.last_engagement || null,
                open_rate: openRate,
                click_rate: clickRate,
                top_links: JSON.stringify(topLinks),
                updated_at: new Date(),
              })
              .where('id', '=', newsletterId)
              .where('tenant_id', '=', tenantId)
              .execute();
          }),
        );
        await recompute.catch((err: unknown) =>
          noteFailure(err, `Failed to recompute the statistics of newsletter ${newsletterId}`),
        );

        // Abuse tripwires (§ anti-spam): a high hard-bounce rate pauses the tenant's sending, a
        // high spam-complaint rate suspends the account pending human review. Runs after the
        // aggregates so an in-flight send's worker loop sees the flag on its next batch.
        await runWithTenant(tenantId, () => applyEngagementTripwires(db, tenantId, newsletterId));
      }

      // Same tripwires for automation volume: newsletters and automation emails alike are
      // covered — a bad list drip-fed through workflows pauses/suspends just like a blast.
      for (const tenantId of automationTripwireTenants) {
        await runWithTenant(tenantId, () => applyAutomationTripwires(db, tenantId));
      }

      if (retryableFailures > 0) {
        return reply.code(503).send({ error: 'Some events were not processed' });
      }
      return reply.code(200).send({ success: true, processedCount: processedNewsletters.size });
    } catch (err) {
      req.log.error(err, 'SendGrid webhook processing error');
      return reply.code(500).send({ error: 'Webhook processing failed' });
    }
  });

  done();
};

export default newslettersWebhookRoute;
