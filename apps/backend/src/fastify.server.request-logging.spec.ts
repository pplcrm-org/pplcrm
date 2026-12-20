import type { FastifyInstance } from 'fastify';
import superjson from 'superjson';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { lines } = vi.hoisted(() => ({ lines: new Array<string>() }));

// The real logging options, with the output kept in `lines` instead of written to stdout.
vi.mock('./app/lib/request-logging', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./app/lib/request-logging')>();
  return { ...actual, requestLogging: () => actual.requestLogging({ write: (line) => void lines.push(line) }) };
});

import { loggablePath } from './app/lib/request-logging';
import { env } from './env';
import { FastifyServer } from './fastify.server';

/**
 * The assembled server's request log, its preflight answers, and which HTTP methods reach which
 * kind of tRPC procedure. No request here is signed in, so none of them reads the database.
 */

const POSTED_QUERY_LIMIT_BYTES = 16 * 1024;

function isFastifyInstance(value: unknown): value is FastifyInstance {
  return typeof value === 'object' && value !== null && 'inject' in value && 'ready' in value;
}

describe('assembled server: request log, preflight and tRPC methods', () => {
  let server: FastifyServer;
  let app: FastifyInstance;
  const routeUrls: string[] = [];

  beforeAll(async () => {
    server = new FastifyServer();
    const inner: unknown = Reflect.get(server, 'server');
    if (!isFastifyInstance(inner)) throw new Error('FastifyServer no longer holds a Fastify instance in `server`');
    app = inner;
    app.addHook('onRoute', (route) => void routeUrls.push(route.url));
    await app.ready();
  });
  afterAll(() => server.close());
  beforeEach(() => {
    lines.length = 0;
  });

  describe('request log', () => {
    it('records the path of a tRPC query without its input', async () => {
      const input = encodeURIComponent(JSON.stringify(superjson.serialize({ search: 'PRIVATE-TEXT' })));
      await app.inject({ method: 'GET', url: `/persons.getAll?input=${input}` });
      expect(lines.join('')).toContain('"url":"/persons.getAll"');
      expect(lines.join('')).not.toContain('PRIVATE-TEXT');
    });

    // A HEAD request matches no route, so Fastify writes its "not found" line too.
    it.each(['OPTIONS', 'HEAD'] as const)('a %s request does not record a link token or a query', async (method) => {
      await app.inject({ method, url: '/api/donor-portal/LINK-TOKEN?x=PRIVATE-TEXT' });
      expect(lines.join('')).toContain('/api/donor-portal/[redacted]');
      expect(lines.join('')).not.toMatch(/LINK-TOKEN|PRIVATE-TEXT/);
    });

    it('every route with a :token parameter has that token removed', () => {
      const tokenRoutes = routeUrls.filter((url) => url.includes(':token'));
      expect(tokenRoutes.length).toBeGreaterThan(0);
      for (const url of tokenRoutes)
        expect(loggablePath(url.replace(':token', 'LINK-TOKEN'))).not.toContain('LINK-TOKEN');
    });
  });

  describe('request id', () => {
    const GENERATED_ID = /^[0-9A-F]{12}$/;

    it.each(['/auth.currentUser', '/api/spec/no-such-route'])(
      'the answer for %s has the id that its request log lines have',
      async (url) => {
        const res = await app.inject({ method: 'GET', url });
        const id = res.headers['x-request-id'];
        expect(id).toMatch(GENERATED_ID);
        expect(lines.join('')).toContain(`"reqId":"${String(id)}"`);
      },
    );

    it('a tRPC error carries the id of its response header', async () => {
      const res = await app.inject({ method: 'GET', url: '/auth.currentUser' });
      expect(res.statusCode).toBe(401);
      expect(res.body).toContain(`"requestId":"${String(res.headers['x-request-id'])}"`);
    });

    it('a preflight answer has an id too', async () => {
      const res = await app.inject({
        method: 'OPTIONS',
        url: '/auth.currentUser',
        headers: { origin: env.appUrl, 'access-control-request-method': 'POST' },
      });
      expect(res.headers['x-request-id']).toMatch(GENERATED_ID);
    });

    it('keeps a safe inbound id and replaces a malformed one', async () => {
      const kept = await app.inject({
        method: 'GET',
        url: '/auth.currentUser',
        headers: { 'x-request-id': 'edge-1234_AB' },
      });
      expect(kept.headers['x-request-id']).toBe('edge-1234_AB');

      lines.length = 0;
      const forged = 'FORGED" "level":60 PRIVATE-TEXT';
      const replaced = await app.inject({
        method: 'GET',
        url: '/auth.currentUser',
        headers: { 'x-request-id': forged },
      });
      expect(replaced.headers['x-request-id']).toMatch(GENERATED_ID);
      expect(replaced.body).not.toContain('FORGED');
      expect(lines.join('')).not.toContain('FORGED');
    });
  });

  describe('CORS preflight', () => {
    it.each(['/auth.currentUser', '/api/files/download/7', '/api/exports/download/7'])(
      'the answer for %s may be reused for 7200 seconds',
      async (url) => {
        const res = await app.inject({
          method: 'OPTIONS',
          url,
          headers: {
            origin: env.appUrl,
            'access-control-request-method': 'POST',
            'access-control-request-headers': 'authorization,content-type',
          },
        });
        expect(res.statusCode).toBe(204);
        expect(res.headers['access-control-max-age']).toBe('7200');
        expect(res.headers['access-control-allow-origin']).toBe(env.appUrl);
        expect(res.headers['access-control-allow-methods']).toContain('POST');
      },
    );
  });

  describe('HTTP method and tRPC procedure type', () => {
    const post = (url: string, payload: string | Buffer, contentType = 'application/json') =>
      app.inject({ method: 'POST', url, headers: { 'content-type': contentType }, payload });
    const bodyOfBytes = (bytes: number): string => JSON.stringify({ json: 'x'.repeat(bytes - '{"json":""}'.length) });

    it('a query sent as POST reaches the procedure, which still requires sign-in', async () => {
      const res = await post('/auth.currentUser', '{"json":null}');
      expect(res.statusCode, res.body.slice(0, 300)).toBe(401);
    });

    it.each(['/tags.add', '/auth.signOut', '/auth.renewAuthToken'])('the mutation %s refuses GET', async (url) => {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode, res.body.slice(0, 300)).toBe(405);
    });

    it('a header cannot turn a GET into a mutation', async () => {
      const res = await app.inject({ method: 'GET', url: '/tags.add', headers: { 'x-http-method-override': 'POST' } });
      expect(res.statusCode).toBe(405);
    });

    it('two queries in one POST are still refused', async () => {
      const res = await post('/auth.currentUser,auth.currentUser?batch=1', '{"0":{"json":null},"1":{"json":null}}');
      expect(res.statusCode).toBe(400);
    });

    it('a query sent as POST may be 16 KiB and no larger', async () => {
      expect((await post('/persons.getAll', bodyOfBytes(POSTED_QUERY_LIMIT_BYTES))).statusCode).toBe(401);
      expect((await post('/persons.getAll', bodyOfBytes(POSTED_QUERY_LIMIT_BYTES + 1))).statusCode).toBe(413);
    });

    it('control: the 16 KiB limit does not apply to a mutation', async () => {
      expect((await post('/tags.add', bodyOfBytes(POSTED_QUERY_LIMIT_BYTES * 2))).statusCode).toBe(401);
    });

    // A page on another site can send these types without a preflight. tRPC answers text with 415 and
    // fails on any form with 500, for queries and mutations alike; what matters here is that neither
    // reaches a procedure. `auth.currentUser` would answer 401.
    it.each(['text/plain', 'multipart/form-data; boundary=b'])(
      'a query sent as POST with a %s body does not reach the procedure',
      async (contentType) => {
        const res = await post('/auth.currentUser', '--b--\r\n', contentType);
        expect([415, 500], res.body.slice(0, 300)).toContain(res.statusCode);
        expect(res.body).not.toContain('"result"');
      },
    );
  });
});
