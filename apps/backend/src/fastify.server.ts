import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import sensible from '@fastify/sensible';
import * as Sentry from '@sentry/node';
import { fastifyTRPCPlugin } from '@trpc/server/adapters/fastify';

import fastify from 'fastify';

import { applyEdgeVisitorAddress } from './app/lib/edge-visitor';
import { echoRequestId, requestIdFor } from './app/lib/request-id';
import { requestLogging } from './app/lib/request-logging';
import { trackRequestScope } from './app/lib/request-scope';
import { toFastifyTrustProxy } from './app/lib/trust-proxy';
import { trpcRouter } from './app/modules/trpc';
import jsendPlugin from './app/plugins/jsend-error-handler.plugin';
import { helmetOptions } from './app/plugins/security-headers';
import { routes } from './app/routes';
import { createContext } from './context';
import { env } from './env';

/**
 * Webhook paths whose body must reach the handler unparsed, because the signature is
 * computed over the exact bytes. Exact matches only — see the content-type parser below.
 */
const RAW_BODY_WEBHOOK_PATHS = new Set(['/api/billing/webhook', '/api/donations/webhook', '/api/newsletters/webhook']);

/** Two hours, the longest time Chrome accepts. */
const PREFLIGHT_CACHE_SECONDS = 7200;

export class FastifyServer {
  private readonly server;

  constructor(opts: object = {}) {
    // Create Fastify instance with logging and common config.
    this.server = fastify({
      ...requestLogging(),
      // One id per request, on every line of the request log (`reqId`), on the tRPC error lines, in
      // the `x-request-id` response header and in the data of a tRPC error. See request-id.ts.
      genReqId: requestIdFor,
      // Derive req.ip from X-Forwarded-For only for the proxy hops we actually trust
      // (configurable via TRUST_PROXY). Security decisions must use req.ip, never the
      // raw header, which any client can spoof. Fastify itself no longer honours a hop count, so
      // it must go through toFastifyTrustProxy: passing the number directly trusts no proxy.
      trustProxy: toFastifyTrustProxy(env.trustProxy),
      // Runs before Fastify reads the request, so req.ip and the request log both get the visitor's
      // address for requests that came through our Workers. The URL itself is not changed.
      rewriteUrl: (req) => {
        applyEdgeVisitorAddress(req.headers, env.edgeProxySecret);
        return req.url ?? '/';
      },
      routerOptions: {
        ignoreTrailingSlash: true,
        // find-my-way's default is 100 chars, silently 404ing any longer path param. The
        // unsubscribe token (base64url JSON payload + HMAC, /api/unsubscribe/:token) runs
        // ~140-490 chars depending on email length — 1024 leaves comfortable headroom.
        maxParamLength: 1024,
      },
      exposeHeadRoutes: false,
      // Explicit rather than inherited (finding M2). Fastify's default happens to be 1 MiB,
      // and CSV imports were bounded only by that accident — `rows` arrays carry no .max(),
      // so raising this for any unrelated reason would silently open an unbounded import.
      // Keep the two facts together: if this grows, cap the import arrays first.
      bodyLimit: 1 * 1024 * 1024,
    });

    // Report unhandled route errors to Sentry (no-op when SENTRY_DSN is unset — see instrument.ts).
    // tRPC errors don't reach Fastify's error handler; those are captured in trpc.ts instead.
    Sentry.setupFastifyErrorHandler(this.server);

    // Globally serialize BigInt properties as strings in responses
    this.server.setReplySerializer((payload) =>
      JSON.stringify(payload, (_, value) => (typeof value === 'bigint' ? value.toString() : value)),
    );

    // Before any plugin or route, so it applies to all of them.
    trackRequestScope(this.server);
    echoRequestId(this.server);

    // Register core Fastify plugins.
    // Restrict cross-origin requests to the SPA origin and allow credentials so the browser sends
    // the HttpOnly refresh cookie on same-site XHR (SECURITY-REVIEW 2.1). `origin`/`credentials`
    // are forced AFTER the opts spread so a caller can't accidentally widen them to a wildcard —
    // credentialed CORS with `*` is rejected by browsers anyway, and a wildcard origin would let any
    // site drive the API on behalf of a user whose bearer token it has (SECURITY-REVIEW 4.4).
    // This plugin's onRequest hook answers every preflight, whatever the path. `maxAge` lets the
    // browser reuse that answer for the same URL instead of asking again before each call.
    this.server.register(cors, {
      ...opts,
      origin: env.appUrl,
      credentials: true,
      maxAge: PREFLIGHT_CACHE_SECONDS,
    });
    // Parse/serialize cookies (refresh-token cookie). Registered before routes/tRPC so req.cookies
    // and reply.setCookie are available in handlers and the tRPC context.
    this.server.register(cookie);
    // Security headers (CSP, HSTS, nosniff, frame-ancestors, referrer-policy). See
    // security-headers.ts for why each directive is set the way it is.
    this.server.register(helmet, helmetOptions);
    this.server.register(sensible);
    this.server.register(multipart, {
      limits: {
        fileSize: 50 * 1024 * 1024, // 50MB
        // Bound the shape of the upload too, not just each file's size: without these a
        // single request could carry thousands of parts and be parsed before any handler
        // sees it (finding M2).
        files: 10,
        fields: 50,
        parts: 100,
      },
    });
    this.server.register(jsendPlugin);

    // Register a content type parser for application/json that keeps raw body if path is webhook
    this.server.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
      // Match the PATH exactly. This used to be `req.url.includes(...)`, so any request
      // whose URL merely contained the string (a query parameter, a longer path) skipped
      // JSON parsing and was handed the raw body (finding M13).
      const path = req.url.split('?')[0]?.replace(/\/+$/, '') ?? '';
      if (RAW_BODY_WEBHOOK_PATHS.has(path)) {
        done(null, body);
      } else {
        try {
          done(null, JSON.parse(body as string));
        } catch (err) {
          done(err as Error, null);
        }
      }
    });

    // Register REST routes
    this.server.register(routes);

    // Register tRPC plugin for RPC-based APIs
    this.server.register(fastifyTRPCPlugin, {
      prefix: '/',
      trpcOptions: {
        router: trpcRouter,
        createContext,
        allowBatching: false,
        // Lets a query be sent as POST, so its input is in the body and not in the URL. A mutation
        // is still POST only. The input size limit for such queries is in trpc.ts.
        allowMethodOverride: true,
      },
    });
  }

  public async close(): Promise<void> {
    return await this.server.close();
  }

  public async serve(): Promise<void> {
    try {
      const address = await this.server.listen({ port: env.port, host: env.host });
      this.server.log.info(`[ ready ] ${address}`);
    } catch (err) {
      this.server.log.error(err);
      process.exit(1);
    }
  }
}
