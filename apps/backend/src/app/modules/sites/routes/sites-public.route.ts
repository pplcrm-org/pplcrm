import type { FastifyPluginCallback } from 'fastify';

import { SITE_PREVIEW_PARAM } from '../../../../../../../libs/common/src';
import { AppError } from '../../../errors/app-errors';
import { resolveTenantFromRequest } from '../../../lib/public-tenant';
import { checkRateLimit } from '../../../lib/rate-limiter';
import { SitesController } from '../controller';

const ctrl = new SitesController();

/** A page load: high enough that a person refreshing never notices. */
const PUBLIC_READ_MAX = 60;
const PUBLIC_READ_WINDOW_MS = 60_000;
/** Longer than any word the server makes; a longer one is not looked up. */
const MAX_TOKEN_LENGTH = 128;

/** One answer for every miss, so the route does not say which organizations have a site. */
const NOT_FOUND = { error: 'There is no website at this address.' };

/** The word of a private preview link (`?preview=`), or null when the request carries none. */
function previewToken(query: unknown): string | null {
  if (typeof query !== 'object' || query === null) return null;
  const value: unknown = Reflect.get(query, SITE_PREVIEW_PARAM);
  return typeof value === 'string' && value !== '' && value.length <= MAX_TOKEN_LENGTH ? value : null;
}

/**
 * JSON behind the one-page website at the root of an organization's public address. The tenant comes
 * from its subdomain (`?t=` from the page, or the Host header). Only a published site is returned,
 * unless the request carries the word of the site's private preview link (`?preview=`).
 */
const sitesPublicRoute: FastifyPluginCallback = (fastify, _, done) => {
  fastify.get('/', async (req, reply) => {
    try {
      checkRateLimit(`public-site:${req.ip}`, PUBLIC_READ_MAX, PUBLIC_READ_WINDOW_MS);
      const tenant = await resolveTenantFromRequest(req);
      const token = previewToken(req.query);
      if (token !== null) {
        // A private preview is for whoever holds the link: never stored by a cache, never listed.
        void reply.header('Cache-Control', 'no-store').header('X-Robots-Tag', 'noindex');
        const preview = tenant ? await ctrl.getPreview(tenant, token) : null;
        if (!preview) return reply.status(404).send(NOT_FOUND);
        return reply.status(200).send(preview);
      }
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
