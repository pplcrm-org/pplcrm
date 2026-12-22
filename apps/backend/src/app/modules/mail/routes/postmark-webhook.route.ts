import { timingSafeEqual } from 'crypto';
import type { FastifyPluginCallback } from 'fastify';

import { BaseRepository } from '../../../lib/base.repo';
import { runWithTenant } from '../../../lib/tenant-context';
import { env } from '../../../../env';

const db = new BaseRepository('tenants').db;

const TOKEN_HEADER = 'x-postmark-webhook-token';

/** Hard-failure bounce types — the address is dead, not temporarily unavailable. */
const HARD_BOUNCE_TYPES = new Set(['HardBounce', 'BadEmailAddress']);

/**
 * Postgres error classes caused by the event itself: data exception (22), constraint violation (23).
 * Postmark sending it again would fail the same way. Anything else (connection, timeout) can pass.
 */
const PERMANENT_SQLSTATE = /^(22|23)/;

function isPermanentFailure(err: unknown): boolean {
  return err instanceof Error && 'code' in err && PERMANENT_SQLSTATE.test(String(err.code));
}

/** Shape of a Postmark bounce/spam webhook payload (inbound/untrusted — all optional). */
interface PostmarkEvent {
  RecordType?: string;
  Type?: string;
  Email?: string;
  BouncedAt?: string;
  Metadata?: Record<string, unknown>;
}

function tokenMatches(header: string | undefined): boolean {
  const expected = env.postmarkWebhookToken;
  if (!expected || !header) return false;
  const a = Buffer.from(header);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Postmark bounce/spam-complaint webhook for the transactional (Postmark) mail stream.
 * Authenticated with a shared token Postmark is configured to send in a custom header
 * (POSTMARK_WEBHOOK_TOKEN). Sends carry `Metadata.tenant_id` (transactional-mail.service), so a
 * hard bounce or complaint suppresses the address for that tenant — the same
 * `email_suppressions` list the newsletter sendability query honours.
 */
const postmarkWebhookRoute: FastifyPluginCallback = (fastify, _opts, done) => {
  fastify.post('/webhook', async (req, reply) => {
    if (!tokenMatches(req.headers[TOKEN_HEADER] as string | undefined)) {
      return reply.code(401).send({ error: 'Unauthorized' });
    }

    const body = req.body as PostmarkEvent | PostmarkEvent[] | null;
    const events = Array.isArray(body) ? body : body ? [body] : [];

    let processed = 0;
    let retryableFailures = 0;
    for (const ev of events) {
      const recordType = ev?.RecordType ?? '';
      const email = (ev?.Email ?? '').toLowerCase().trim();
      if (!email) continue;

      const isHardBounce = recordType === 'Bounce' && HARD_BOUNCE_TYPES.has(ev?.Type ?? '');
      const isSpamComplaint = recordType === 'SpamComplaint';
      if (!isHardBounce && !isSpamComplaint) continue;

      const reason = isSpamComplaint ? 'spam_complaint' : 'hard_bounce';
      const occurredAt = ev?.BouncedAt ? new Date(ev.BouncedAt) : new Date();
      const tenantId = ev?.Metadata?.['tenant_id'] != null ? String(ev.Metadata['tenant_id']) : null;

      req.log.warn({ email, reason, tenantId, postmarkType: ev?.Type }, 'Postmark delivery failure event');

      if (!tenantId || !/^\d+$/.test(tenantId)) continue; // no tenant context — logged above, nothing to suppress

      try {
        await runWithTenant(tenantId, () =>
          db
            .insertInto('email_suppressions')
            // Addresses are stored in lowercase, and suppression checks compare them exactly.
            .values({ tenant_id: tenantId, email: email.toLowerCase(), reason, occurred_at: occurredAt })
            .onConflict((oc) => oc.columns(['tenant_id', 'email', 'reason']).doNothing())
            .execute(),
        );
        processed++;
      } catch (err) {
        const permanent = isPermanentFailure(err);
        if (!permanent) retryableFailures++;
        req.log.error(err, `Failed to record a Postmark suppression (${permanent ? 'skipped' : 'asking for a retry'})`);
      }
    }

    // Postmark sends the event again after any answer but 200. Storing a suppression twice is harmless.
    if (retryableFailures > 0) return reply.code(503).send({ error: 'Some events were not processed' });

    return reply.code(200).send({ success: true, processed });
  });

  done();
};

export default postmarkWebhookRoute;
