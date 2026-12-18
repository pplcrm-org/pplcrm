import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

// The production value. The hoisted mock runs before the server module reads `env`.
vi.mock('./env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./env')>();
  return { ...actual, env: { ...actual.env, trustProxy: 1, edgeProxySecret: 'spec-edge-secret-0123456789abcdef' } };
});

import goEdge from '../../../infra/go-edge/src/index';
import pplformsEdge from '../../../infra/pplforms-edge/src/index';
import { FastifyServer } from './fastify.server';

/**
 * What the assembled server accepts from outside before any handler runs: which address a request is
 * attributed to, what happens to a URL that cannot be decoded, and how large an upload may be. These
 * depend on Fastify and its multipart plugin, so they are checked against the real configuration.
 */

const INGRESS = '10.9.9.9';
const CLIENT = '203.0.113.7';
const EDGE_SECRET = 'spec-edge-secret-0123456789abcdef';
const CLOUDFLARE = '198.51.100.9';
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
    app.get('/api/spec/who', (req, reply) => reply.send({ ip: req.ip, headers: Object.keys(req.headers) }));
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

  describe('visitor address sent by the Cloudflare Workers', () => {
    const who = async (headers: Record<string, string>): Promise<{ ip: string; headers: string[] }> =>
      (
        await app.inject({
          method: 'GET',
          url: '/api/spec/who',
          remoteAddress: INGRESS,
          headers: { 'x-forwarded-for': CLOUDFLARE, ...headers },
        })
      ).json();

    it('uses the address when the secret matches, and passes neither header on', async () => {
      const seen = await who({ 'x-pplcrm-edge-secret': EDGE_SECRET, 'x-pplcrm-visitor-ip': CLIENT });
      expect(seen.ip).toBe(CLIENT);
      expect(seen.headers.filter((name) => name.startsWith('x-pplcrm-'))).toEqual([]);
    });

    it.each([
      ['no secret', { 'x-pplcrm-visitor-ip': CLIENT }],
      ['a wrong secret', { 'x-pplcrm-edge-secret': `${EDGE_SECRET}x`, 'x-pplcrm-visitor-ip': CLIENT }],
      ['an empty secret', { 'x-pplcrm-edge-secret': '', 'x-pplcrm-visitor-ip': CLIENT }],
      ['a value that is no address', { 'x-pplcrm-edge-secret': EDGE_SECRET, 'x-pplcrm-visitor-ip': 'x' }],
      ['two addresses', { 'x-pplcrm-edge-secret': EDGE_SECRET, 'x-pplcrm-visitor-ip': `${CLIENT}, ${CLIENT}` }],
    ])('ignores the address with %s, and passes neither header on', async (_case, headers) => {
      const seen = await who(headers);
      expect(seen.ip).toBe(CLOUDFLARE);
      expect(seen.headers.filter((name) => name.startsWith('x-pplcrm-'))).toEqual([]);
    });

    it.each([
      ['2001:db8:1:2:aaaa:bbbb:cccc:dddd', '2001:db8:1:2::'],
      ['2001:db8:1:2::9', '2001:db8:1:2::'],
      ['2001:0DB8:0001:0002::1', '2001:db8:1:2::'],
      ['2001:db8::1', '2001:db8::'],
      ['2001:db8:1:3::9', '2001:db8:1:3::'],
    ])('reduces the IPv6 address %s to its network %s', async (address, network) => {
      expect((await who({ 'x-pplcrm-edge-secret': EDGE_SECRET, 'x-pplcrm-visitor-ip': address })).ip).toBe(network);
    });

    describe.each([
      ['go-edge', goEdge, 'https://go.example.com/api/spec/who'],
      ['pplforms-edge', pplformsEdge, 'https://org.forms.example.com/api/spec/who'],
    ])('%s', (_name, worker, url) => {
      const realFetch = globalThis.fetch;
      afterEach(() => vi.unstubAllGlobals());

      /** Run the real Worker against this server. `sent` holds the headers it sent. */
      const through = async (
        secret: string | undefined,
        extra: Record<string, string> = {},
      ): Promise<{ ip: string; sent: Headers }> => {
        let sent = new Headers();
        vi.stubGlobal('fetch', (target: string, init: RequestInit) => {
          sent = new Headers(init.headers);
          // The address Cloudflare itself calls from, as the ingress records it.
          const headers = new Headers(sent);
          headers.set('x-forwarded-for', CLOUDFLARE);
          return realFetch(target, { ...init, headers });
        });
        const request = new Request(url, { headers: { 'cf-connecting-ip': CLIENT, ...extra } });
        const res = await worker.fetch(request, {
          ASSETS: { fetch: () => Promise.reject(new Error('not a static asset')) },
          BACKEND_ORIGIN: origin,
          EDGE_PROXY_SECRET: secret,
        });
        const body: { ip: string } = await res.json();
        return { ip: body.ip, sent };
      };

      it('makes req.ip the visitor address', async () => {
        // A stored secret may carry a line break from the command that set it.
        expect((await through(`${EDGE_SECRET}\n`)).ip).toBe(CLIENT);
      });

      it('without a secret sends no address, and removes what the visitor sent', async () => {
        const forged = { 'x-pplcrm-edge-secret': EDGE_SECRET, 'x-pplcrm-visitor-ip': '192.0.2.1' };
        const { ip, sent } = await through(undefined, forged);
        expect(ip).toBe(CLOUDFLARE);
        expect([...sent.keys()].filter((name) => name.startsWith('x-pplcrm-'))).toEqual([]);
      });

      it('replaces an address the visitor sent', async () => {
        expect((await through(EDGE_SECRET, { 'x-pplcrm-visitor-ip': '192.0.2.1' })).ip).toBe(CLIENT);
      });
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
