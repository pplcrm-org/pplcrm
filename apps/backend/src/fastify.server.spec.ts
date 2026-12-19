import { createSigner } from 'fast-jwt';
import superjson from 'superjson';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// Stripe must look "configured" (not mock mode) so the billing webhook verifies signatures rather
// than silently ignoring the request. Nothing here ever contacts Stripe: verification with a local
// secret is pure computation. The mock must be hoisted above the imports that read `env`.
vi.mock('./env', async (importOriginal) => {
  const actual = (await importOriginal()) as any;
  return {
    env: {
      ...actual.env,
      stripeSecretKey: 'sk_test_http_spec_not_mock',
      stripeWebhookSecret: 'whsec_http_spec_secret',
    },
  };
});

import { env } from './env';
import { BaseRepository } from './app/lib/base.repo';
import { hashToken } from './app/lib/token-hash';
import { FastifyServer } from './fastify.server';

/**
 * The assembled application, driven over HTTP with `inject` (no socket is ever opened: `serve()` is
 * never called). This is the only spec that proves `createContext` + `isAuthed`, the CORS and
 * helmet registrations, the body limit and the raw-body content-type parser are wired together.
 * tRPC over HTTP: queries are `GET /<path>?input=<superjson>`, mutations are `POST /<path>` with a
 * superjson body (`{ json: ... }`).
 */

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
const db = (BaseRepository as any)._db;

const ONE_MIB = 1024 * 1024;
const HOUR_MS = 60 * 60 * 1000;
const SIGNING_SECRET = process.env['SHARED_SECRET'] ?? env.sharedSecret;

function signAccessToken(
  claims: { user_id: string; tenant_id: string; session_id: string; role: string },
  opts: { ageMs?: number } = {},
): string {
  const signer = createSigner({
    algorithm: 'HS256',
    key: SIGNING_SECRET,
    ...(opts.ageMs ? {} : { expiresIn: '30m' }),
  });
  // An explicit past `exp` (and matching `iat`) makes the token expired; otherwise 30 minutes.
  const issuedAt = Math.floor((Date.now() - (opts.ageMs ?? 0)) / 1000);
  return signer({
    name: 'Http Spec',
    ...claims,
    ...(opts.ageMs ? { iat: issuedAt, exp: issuedAt + 30 * 60 } : {}),
  });
}

describe('assembled Fastify application (HTTP)', () => {
  let app: any;
  let server: FastifyServer;
  let tenantId: string;
  let ownerId: string;
  let viewerId: string;
  let ownerSession: string;
  let viewerSession: string;

  async function seedUser(role: string, plainSession: string): Promise<string> {
    const userId = rand();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `http-${userId}@example.com`,
        password: 'password',
        first_name: `Http${role}`,
        last_name: 'Spec',
        verified: true,
        role,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await db
      .insertInto('sessions')
      .values({
        id: rand(),
        session_id: hashToken(plainSession),
        user_id: userId,
        tenant_id: tenantId,
        ip_address: '127.0.0.1',
        status: 'active',
        expires_at: new Date(Date.now() + HOUR_MS),
      })
      .execute();
    return userId;
  }

  beforeAll(async () => {
    tenantId = rand();
    ownerSession = `http-spec-owner-${rand()}`;
    viewerSession = `http-spec-viewer-${rand()}`;
    await db.insertInto('tenants').values({ id: tenantId, name: 'Http Spec Tenant' }).execute();
    ownerId = await seedUser('owner', ownerSession);
    viewerId = await seedUser('viewer', viewerSession);
    await db
      .updateTable('tenants')
      .set({ admin_id: ownerId, createdby_id: ownerId })
      .where('id', '=', tenantId)
      .execute();

    server = new FastifyServer();
    // `server` is private; the HTTP-level tests need the Fastify instance itself.
    app = (server as any).server;
    await app.ready();
  });

  afterAll(async () => {
    await server.close();
    await db.deleteFrom('sessions').where('tenant_id', '=', tenantId).execute();
    await db.updateTable('tenants').set({ admin_id: null, createdby_id: null }).where('id', '=', tenantId).execute();
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  const ownerToken = (): string =>
    signAccessToken({ user_id: ownerId, tenant_id: tenantId, session_id: ownerSession, role: 'owner' });

  const getCurrentUser = (authorization?: string) =>
    app.inject({
      method: 'GET',
      url: '/auth.currentUser',
      headers: authorization ? { authorization } : {},
    });

  describe('health', () => {
    it('GET /healthz answers 200 with status ok', async () => {
      const res = await app.inject({ method: 'GET', url: '/healthz' });
      expect(res.statusCode).toBe(200);
      expect(res.json().status).toBe('ok');
    });
  });

  describe('authentication over HTTP', () => {
    it('rejects a protected query with no Authorization header: 401 UNAUTHORIZED', async () => {
      const res = await getCurrentUser();
      expect(res.statusCode).toBe(401);
      expect(res.json().error.json.data.code).toBe('UNAUTHORIZED');
    });

    it('rejects a garbage bearer token: 401', async () => {
      const res = await getCurrentUser('Bearer garbage');
      expect(res.statusCode).toBe(401);
      expect(res.json().error.json.data.code).toBe('UNAUTHORIZED');
    });

    it('accepts a real access token for a seeded user and session: 200 with that user', async () => {
      const res = await getCurrentUser(`Bearer ${ownerToken()}`);
      expect(res.statusCode).toBe(200);
      const data = superjson.deserialize<any>(res.json().result.data);
      expect(String(data.id)).toBe(ownerId);
      expect(data.email).toBe(`http-${ownerId}@example.com`);
      expect(data.role).toBe('owner');
    });

    it('answers the same query sent as POST with the same user', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/auth.currentUser',
        headers: { authorization: `Bearer ${ownerToken()}`, 'content-type': 'application/json' },
        payload: JSON.stringify(superjson.serialize(undefined)),
      });
      expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
      expect(String(superjson.deserialize<any>(res.json().result.data).id)).toBe(ownerId);
    });

    it('rejects an expired access token: 401', async () => {
      const expired = signAccessToken(
        { user_id: ownerId, tenant_id: tenantId, session_id: ownerSession, role: 'owner' },
        { ageMs: 2 * HOUR_MS },
      );
      const res = await getCurrentUser(`Bearer ${expired}`);
      expect(res.statusCode).toBe(401);
    });

    it('rejects a valid token whose session row is gone: 401', async () => {
      const orphan = signAccessToken({
        user_id: ownerId,
        tenant_id: tenantId,
        session_id: `no-such-session-${rand()}`,
        role: 'owner',
      });
      const res = await getCurrentUser(`Bearer ${orphan}`);
      expect(res.statusCode).toBe(401);
    });

    it('answers a viewer calling a mutation with 403 FORBIDDEN, not 401 (401 signs the client out)', async () => {
      const token = signAccessToken({
        user_id: viewerId,
        tenant_id: tenantId,
        session_id: viewerSession,
        role: 'viewer',
      });
      const res = await app.inject({
        method: 'POST',
        url: '/tags.add',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        payload: JSON.stringify(superjson.serialize({ name: `viewer-${rand()}` })),
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().error.json.data.code).toBe('FORBIDDEN');
    });
  });

  describe('request bodies', () => {
    // KNOWN DEFECT (HTTP-level audit, 2026-12-17) — an over-limit body is answered 500
    // {"status":"error","message":"Internal Server Error"} instead of 413: the jsend error handler
    // (plugins/jsend-error-handler.plugin.ts) turns Fastify's own 413 into a generic 500. Asserts
    // the correct behaviour; expected to fail until fixed. When this starts failing because the
    // code now passes, change it.fails to it.
    it.fails('refuses a JSON body over the 1 MiB limit with 413', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/tags.add',
        headers: { authorization: `Bearer ${ownerToken()}`, 'content-type': 'application/json' },
        payload: JSON.stringify({ json: { name: 'x'.repeat(ONE_MIB + 1024) } }),
      });
      expect(res.statusCode, res.body.slice(0, 300)).toBe(413);
    });

    it('answers malformed JSON to an ordinary JSON route with 400, not 500', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/tags.add',
        headers: { authorization: `Bearer ${ownerToken()}`, 'content-type': 'application/json' },
        payload: '{"json": {"name": ',
      });
      expect(res.statusCode).toBe(400);
    });

    it('answers a JSON-looking, unsigned body on the raw-body billing webhook with 400, not 500', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/billing/webhook',
        headers: { 'content-type': 'application/json' },
        payload: '{"id": "evt_not_signed", "type": ',
      });
      expect(res.statusCode).toBe(400);
    });
  });

  // REVIEW10 PLAT-1: the server used to accept any number of procedure calls in one HTTP request
  // (`/a,b,c?batch=1`), so one request could run about a hundred calls and pass the per-request
  // rate limits once. No client of this API batches — the frontend uses `httpLink`, one call per
  // request — so batching is turned off (`allowBatching: false` in fastify.server.ts).
  describe('batched tRPC calls', () => {
    const batchInput = encodeURIComponent(JSON.stringify({ 0: { json: null }, 1: { json: null } }));

    it('refuses two calls sent in one request with 400, and runs neither', async () => {
      const res = await app.inject({
        method: 'GET',
        url: `/auth.currentUser,auth.currentUser?batch=1&input=${batchInput}`,
        headers: { authorization: `Bearer ${ownerToken()}` },
      });
      expect(res.statusCode, res.body.slice(0, 300)).toBe(400);
      expect(res.body).not.toContain('"result"');
      expect(res.body).not.toContain(`http-${ownerId}@example.com`);
    });

    it('control: the same call sent on its own is still answered', async () => {
      const res = await getCurrentUser(`Bearer ${ownerToken()}`);
      expect(res.statusCode).toBe(200);
    });
  });

  describe('unknown routes', () => {
    it('answers an unknown REST path with 404 and no stack trace or internal paths', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/definitely-not-a-route' });
      expect(res.statusCode, res.body.slice(0, 300)).toBe(404);
      const text = res.body;
      expect(text).not.toMatch(/\bat\s+\S+\s+\(/);
      expect(text).not.toContain('node_modules');
      expect(text).not.toContain('stack');
    });

    // KNOWN DEFECT (HTTP-level audit, 2026-12-17) — an unknown path is answered with Fastify's
    // default body {"message":"Route GET:/api/... not found","error":"Not Found","statusCode":404},
    // not the project's jsend error shape (no setNotFoundHandler is registered). Asserts the
    // correct behaviour; expected to fail until fixed. When this starts failing because the code
    // now passes, change it.fails to it.
    it.fails('answers an unknown REST path in the jsend error shape', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/definitely-not-a-route' });
      expect(res.statusCode).toBe(404);
      expect(['fail', 'error'], res.body.slice(0, 300)).toContain(res.json().status);
    });
  });

  describe('CORS', () => {
    it('does not grant a foreign origin on a preflight', async () => {
      const res = await app.inject({
        method: 'OPTIONS',
        url: '/auth.currentUser',
        headers: { origin: 'https://evil.example', 'access-control-request-method': 'GET' },
      });
      expect(res.headers['access-control-allow-origin']).not.toBe('https://evil.example');
      expect(res.headers['access-control-allow-origin']).not.toBe('*');
    });

    it('does not grant a foreign origin on an ordinary request', async () => {
      const res = await app.inject({ method: 'GET', url: '/healthz', headers: { origin: 'https://evil.example' } });
      expect(res.headers['access-control-allow-origin']).not.toBe('https://evil.example');
      expect(res.headers['access-control-allow-origin']).not.toBe('*');
    });

    it('grants the app origin, with credentials allowed', async () => {
      const res = await app.inject({ method: 'GET', url: '/healthz', headers: { origin: env.appUrl } });
      expect(res.headers['access-control-allow-origin']).toBe(env.appUrl);
      expect(res.headers['access-control-allow-credentials']).toBe('true');
    });
  });

  describe('security headers', () => {
    it('sends nosniff, a no-framing CSP, no-referrer and HSTS', async () => {
      const res = await app.inject({ method: 'GET', url: '/healthz' });
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(String(res.headers['content-security-policy'])).toContain("frame-ancestors 'none'");
      expect(res.headers['referrer-policy']).toBe('no-referrer');
      expect(String(res.headers['strict-transport-security'])).toContain('max-age=15552000');
    });
  });
});
