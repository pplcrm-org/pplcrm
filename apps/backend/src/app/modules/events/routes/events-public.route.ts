import type { FastifyPluginCallback } from 'fastify';
import { TRPCError } from '@trpc/server';

import { EventsController } from '../controller';
import { previewTokenOf } from '../../../lib/preview-link';
import { resolveTenantById, resolveTenantFromRequest } from '../../../lib/public-tenant';
import { checkKeyedSubmissionRateLimit, tenantIdFromOptionalApiKey } from '../../../lib/validate-api-key';
import { checkRateLimit } from '../../../lib/rate-limiter';
import { submissionErrorMessageOf } from '../../../lib/public-route-errors';
import { AppError } from '../../../errors/app-errors';

const ctrl = new EventsController();

/** Shown when the event may exist but this request could not load it (too many requests, or our fault). */
const EVENT_LOAD_FAILED_MESSAGE = 'We couldn’t load this event. Try again in a few minutes.';

/** Read-only config fetch: high enough that a human refreshing never notices, low enough to scrape. */
const PUBLIC_EVENT_CONFIG_MAX = 60;
const PUBLIC_EVENT_CONFIG_WINDOW_MS = 60_000;

function getStatusFromError(err: unknown): number {
  if (err instanceof TRPCError) {
    switch (err.code) {
      case 'BAD_REQUEST':
        return 400;
      case 'UNAUTHORIZED':
        return 401;
      case 'NOT_FOUND':
        return 404;
      case 'CONFLICT':
        return 409;
      case 'TOO_MANY_REQUESTS':
        return 429;
      default:
        return 500;
    }
  }
  // AppError carries `status`; Fastify/HTTP errors carry `statusCode`. Reading only the latter
  // reported a thrown TooManyRequestsError as a 500.
  if (err instanceof AppError) return err.status;
  const statusCode = (err as { statusCode?: unknown })?.statusCode;
  return typeof statusCode === 'number' ? statusCode : 500;
}

/**
 * JSON API behind the public /e/:slug SPA page (registered outside the app shell, like /f/:slug).
 * The tenant is identified by its subdomain — the `?t=` param the SPA passes, or the Host header —
 * and every event lookup is tenant-scoped. The server-rendered HTML pages this file used to carry
 * are gone; the SPA owns presentation.
 */
const eventsPublicRoute: FastifyPluginCallback = (fastify, _, done) => {
  // Upcoming published events of the tenant, for a public listing such as its one-page site.
  fastify.get('/org', async (req, reply) => {
    try {
      checkRateLimit(`public-event-listing:${req.ip}`, PUBLIC_EVENT_CONFIG_MAX, PUBLIC_EVENT_CONFIG_WINDOW_MS);
      const tenant = await resolveTenantFromRequest(req);
      if (!tenant) {
        return reply.status(404).send({ error: 'Organization not found.' });
      }
      return reply.status(200).send(await ctrl.getPublicEventListing(tenant.id));
    } catch (err) {
      const status = getStatusFromError(err);
      if (status >= 500) fastify.log.error(err, 'Failed to load public events');
      return reply.status(status).send({ error: 'We couldn’t load the events. Try again in a few minutes.' });
    }
  });

  // Event config for the SPA page: event details + tickets + live capacity.
  fastify.get<{ Params: { slug: string } }>('/e/:slug', async (req, reply) => {
    const { slug } = req.params;
    try {
      // Every other public surface throttles; this one resolves a tenant from the subdomain and
      // runs an event + tickets + live-capacity query, so it was the one unthrottled way to make
      // the backend do real work anonymously. Generous enough that a page refresh never trips it.
      checkRateLimit(`public-event-config:${req.ip}`, PUBLIC_EVENT_CONFIG_MAX, PUBLIC_EVENT_CONFIG_WINDOW_MS);

      const tenant = await resolveTenantFromRequest(req);
      if (!tenant) {
        return reply.status(404).send({ error: 'We couldn’t find that event. It may have been deleted.' });
      }
      // A private preview link (`?preview=`) opens an unpublished event: never stored by a cache.
      const previewToken = previewTokenOf(req.query);
      if (previewToken !== null) void reply.header('Cache-Control', 'no-store').header('X-Robots-Tag', 'noindex');
      const result = await ctrl.getPublicEventConfig(tenant.id, String(slug), previewToken);
      return reply.status(200).send(result);
    } catch (err) {
      const status = getStatusFromError(err);
      // Never leak internal detail on a public endpoint; NOT_FOUND is the only expected miss.
      if (status >= 500) fastify.log.error(err, 'Failed to load public event');
      return reply.status(status).send({
        error: status === 404 ? 'We couldn’t find that event. It may have been deleted.' : EVENT_LOAD_FAILED_MESSAGE,
      });
    }
  });

  // RSVP submission from the SPA page (JSON body).
  fastify.post<{ Params: { slug: string }; Body: Record<string, string> }>('/rsvp/:slug', async (req, reply) => {
    const { slug } = req.params;
    // req.ip is derived from X-Forwarded-For per the trusted-proxy config; never
    // read the raw header, which a client can spoof to defeat rate limiting.
    const clientIp = req.ip;

    try {
      // Optional workspace API key (server-side integrations): the key identifies the tenant
      // and swaps the anonymous per-IP limit for a per-tenant one.
      const keyTenantId = await tenantIdFromOptionalApiKey(req);
      if (keyTenantId) checkKeyedSubmissionRateLimit(keyTenantId, 'rsvp');

      const tenant = keyTenantId ? await resolveTenantById(keyTenantId) : await resolveTenantFromRequest(req);
      if (!tenant) {
        return reply.status(404).send({ error: 'We couldn’t find that event. It may have been deleted.' });
      }
      await ctrl.rsvpPublic(tenant.id, String(slug), req.body || {}, clientIp, {
        skipIpRateLimit: keyTenantId != null,
      });
      return reply.status(200).send({ success: true });
    } catch (err) {
      fastify.log.error(err);
      const status = getStatusFromError(err);
      // Client errors carry user-actionable copy; 5xx detail must not leak to the public.
      // Gate on the error's TYPE, not just its status: a framework error with a sub-500
      // statusCode is not client copy.
      const message = submissionErrorMessageOf(err, status, {
        refused: 'Your registration wasn’t submitted. Check your answers and try again.',
        unconfirmed: 'We couldn’t confirm your registration. Check with the organizer before registering again.',
      });
      return reply.status(status).send({ error: message });
    }
  });

  done();
};

export default eventsPublicRoute;
