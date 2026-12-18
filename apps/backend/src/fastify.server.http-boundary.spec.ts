import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// The production value. The hoisted mock runs before the server module reads `env`.
vi.mock('./env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./env')>();
  return { ...actual, env: { ...actual.env, trustProxy: 1 } };
});

import { FastifyServer } from './fastify.server';

/**
 * What the assembled server accepts from outside before any handler runs: which address a request is
 * attributed to, what happens to a URL that cannot be decoded, and how large an upload may be. These
 * depend on Fastify and its multipart plugin, so they are checked against the real configuration.
 */

const INGRESS = '10.9.9.9';
const CLIENT = '203.0.113.7';
const MIB = 1024 * 1024;
const UPLOAD_LIMIT_BYTES = 50 * MIB;
const MAX_PARAM_LENGTH = 1024;

function isFastifyInstance(value: unknown): value is FastifyInstance {
  return typeof value === 'object' && value !== null && 'inject' in value && 'ready' in value;
}

describe('assembled server: request boundary', () => {
  let server: FastifyServer;
  let app: FastifyInstance;
  // `inject` does not type PROPFIND or QUERY, so those two go over a real loopback socket.
  let origin: string;
  const uploadSizes: number[] = [];

  beforeAll(async () => {
    server = new FastifyServer();
    const inner: unknown = Reflect.get(server, 'server');
    if (!isFastifyInstance(inner)) throw new Error('FastifyServer no longer holds a Fastify instance in `server`');
    app = inner;
    app.get('/spec/who', (req, reply) => reply.send({ ip: req.ip, hostname: req.hostname, protocol: req.protocol }));
    app.post('/spec/upload', async (req, reply) => {
      const part = await req.file();
      const buffer = await part?.toBuffer();
      uploadSizes.push(buffer?.length ?? 0);
      return reply.send({ received: true });
    });
    origin = await app.listen({ port: 0, host: '127.0.0.1' });
  });

  afterAll(async () => {
    await server.close();
  });

  describe('client address with TRUST_PROXY=1', () => {
    const who = (headers: Record<string, string>): Promise<LightMyRequestResponse> =>
      app.inject({ method: 'GET', url: '/spec/who', remoteAddress: INGRESS, headers });

    it.each([
      { entries: 0, forwardedFor: undefined, expected: INGRESS },
      { entries: 1, forwardedFor: CLIENT, expected: CLIENT },
      { entries: 2, forwardedFor: `198.51.100.1, ${CLIENT}`, expected: CLIENT },
      { entries: 3, forwardedFor: `198.51.100.1, 198.51.100.2, ${CLIENT}`, expected: CLIENT },
    ])('$entries X-Forwarded-For entries: req.ip is $expected', async ({ forwardedFor, expected }) => {
      const res = await who(forwardedFor === undefined ? {} : { 'x-forwarded-for': forwardedFor });
      expect(res.json()).toMatchObject({ ip: expected });
    });

    it('two clients behind the same ingress get two addresses, so they do not share a rate limit', async () => {
      const first = await who({ 'x-forwarded-for': '203.0.113.1' });
      const second = await who({ 'x-forwarded-for': '203.0.113.2' });
      expect(first.json()).toMatchObject({ ip: '203.0.113.1' });
      expect(second.json()).toMatchObject({ ip: '203.0.113.2' });
    });

    it('takes the public host and protocol that the edge Worker forwards', async () => {
      const res = await who({
        host: 'api.example.com',
        'x-forwarded-host': 'org.forms.example.com',
        'x-forwarded-proto': 'https',
      });
      expect(res.json()).toMatchObject({ hostname: 'org.forms.example.com', protocol: 'https' });
    });
  });

  describe('URLs and methods the router must refuse', () => {
    it.each(['/auth.currentUser%ZZ', '/api/files/%E0%A4%A', '/api/emails/%'])(
      'GET %s is refused with 400 before any handler',
      async (url) => {
        const res = await app.inject({ method: 'GET', url });
        expect(res.statusCode, res.body.slice(0, 300)).toBe(400);
        expect(res.body).not.toContain('"result"');
      },
    );

    // PROPFIND has no route at all. Before Fastify 5.12.2 this path skipped the bad-URL handler
    // (GHSA-p68q-wchp-6fh7) and was answered 404 by the not-found handler.
    it('a method with no routes and an undecodable URL is refused with 400, not passed on', async () => {
      const res = await fetch(`${origin}/api/files/%ZZ`, { method: 'PROPFIND' });
      expect(res.status).toBe(400);
    });

    // Fastify 5.11 added the HTTP QUERY method, so the tRPC catch-all route now receives it (it was
    // an unrouted 404 before). tRPC must refuse it rather than run the procedure.
    it('a QUERY request to a tRPC path is refused with 405 and runs no procedure', async () => {
      const res = await fetch(`${origin}/auth.currentUser`, {
        method: 'QUERY',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      const body = await res.text();
      expect(res.status, body.slice(0, 300)).toBe(405);
      expect(body).not.toContain('"result"');
    });

    it('a path parameter over the configured length does not reach a handler', async () => {
      const res = await app.inject({ method: 'GET', url: `/${'a'.repeat(MAX_PARAM_LENGTH + 1)}` });
      expect(res.statusCode, res.body.slice(0, 300)).toBe(414);
    });
  });

  describe('multipart upload size', () => {
    const upload = (size: number): Promise<LightMyRequestResponse> => {
      const boundary = 'spec-boundary';
      const payload = Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.bin"\r\n` +
            'Content-Type: application/octet-stream\r\n\r\n',
        ),
        Buffer.alloc(size, 'x'),
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]);
      return app.inject({
        method: 'POST',
        url: '/spec/upload',
        headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
        payload,
      });
    };

    it('accepts a file larger than the 1 MiB JSON limit, with every byte', async () => {
      uploadSizes.length = 0;
      const res = await upload(2 * MIB);
      expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
      expect(uploadSizes).toEqual([2 * MIB]);
    });

    // The status is 500 rather than 413 because jsend-error-handler.plugin.ts turns every framework
    // error into 500 (the known defect recorded in fastify.server.spec.ts), so it is not asserted.
    it('refuses a file over the 50 MB limit and gives the handler no truncated copy', async () => {
      uploadSizes.length = 0;
      const res = await upload(UPLOAD_LIMIT_BYTES + 1);
      expect(res.statusCode).toBeGreaterThanOrEqual(400);
      expect(uploadSizes).toEqual([]);
    });
  });
});
