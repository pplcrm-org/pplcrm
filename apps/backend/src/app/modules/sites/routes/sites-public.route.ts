import type { FastifyPluginCallback } from 'fastify';

import { AppError } from '../../../errors/app-errors';
import { resolveTenantFromRequest } from '../../../lib/public-tenant';
import { checkRateLimit } from '../../../lib/rate-limiter';
import { SitesController } from '../controller';

const ctrl = new SitesController();

/** A page load: high enough that a person refreshing never notices. */
const PUBLIC_READ_MAX = 60;
const PUBLIC_READ_WINDOW_MS = 60_000;

/** One answer for every miss, so the route does not say which organizations have a site. */
const NOT_FOUND = { error: 'There is no website at this address.' };

/**
 * JSON behind the one-page website at the root of an organization's public address. The tenant comes
 * from its subdomain (`?t=` from the page, or the Host header). Only a published site is returned.
 */
const sitesPublicRoute: FastifyPluginCallback = (fastify, _, done) => {
  fastify.get('/', async (req, reply) => {
    try {
      checkRateLimit(`public-site:${req.ip}`, PUBLIC_READ_MAX, PUBLIC_READ_WINDOW_MS);
      const tenant = await resolveTenantFromRequest(req);
      const site = tenant ? await ctrl.getPublic(tenant) : null;
      if (!site) return reply.status(404).send(NOT_FOUND);
      return reply.status(200).send(site);
    } catch (err) {
      const status = err instanceof AppError ? err.status : 500;
      if (status >= 500) fastify.log.error(err, 'Failed to load a public site');
      return reply.status(status).send({ error: 'We couldn’t load this page. Try again in a few minutes.' });
    }
  });
  done();
};

export default sitesPublicRoute;
