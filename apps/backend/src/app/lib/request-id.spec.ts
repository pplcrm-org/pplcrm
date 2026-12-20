import { fastifyTRPCPlugin } from '@trpc/server/adapters/fastify';
import fastify, { type FastifyInstance, type LightMyRequestResponse } from 'fastify';
import superjson from 'superjson';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { createContext } from '../../context';
import { publicProcedure, router } from '../../trpc';
import { ForbiddenError } from '../errors/app-errors';
import { logger } from '../logger';
import jsendPlugin from '../plugins/jsend-error-handler.plugin';
import { REQUEST_ID_HEADER, echoRequestId, isSafeRequestId, newRequestId, requestIdFor } from './request-id';

/**
 * One id per HTTP request, from the request to the log and back to the caller. The server here is
 * small, but every part under test is the production one: `requestIdFor` as Fastify's `genReqId`,
 * `echoRequestId`, the tRPC plugin with the real `createContext`, and `publicProcedure`, which
 * carries the real error formatter. No procedure here reads the database.
 */

const SECRET_DETAIL = 'relation "persons_secret_idx" does not exist';
const GENERIC_INTERNAL_ERROR = 'Something went wrong, please try again';
const GENERATED_ID = /^[0-9A-F]{12}$/;

const specRouter = router({
  boom: publicProcedure.query(() => {
    throw new Error(SECRET_DETAIL);
  }),
  refused: publicProcedure.query(() => {
    throw new ForbiddenError('Not yours.');
  }),
  fine: publicProcedure.query(() => 'ok'),
});

interface ErrorBody {
  message: string;
  data: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** The error of a tRPC response, as the client's superjson transformer reads it. */
function errorOf(res: LightMyRequestResponse): ErrorBody {
  const body: unknown = res.json();
  const wire = isRecord(body) ? body['error'] : undefined;
  const error: unknown = isRecord(wire) && 'json' in wire ? superjson.deserialize({ json: wire['json'] }) : wire;
  if (!isRecord(error) || typeof error['message'] !== 'string' || !isRecord(error['data'])) {
    throw new Error(`Not a tRPC error response: ${res.body.slice(0, 300)}`);
  }
  return { message: error['message'], data: error['data'] };
}

function headerOf(res: LightMyRequestResponse): string {
  const value = res.headers[REQUEST_ID_HEADER];
  if (typeof value !== 'string') throw new Error('The response has no x-request-id header');
  return value;
}

/** The first argument of each call: the fields of the log line. */
function loggedFields(spy: { mock: { calls: unknown[][] } }): Record<string, unknown>[] {
  return spy.mock.calls.map((call) => call[0]).filter(isRecord);
}

describe('requestIdFor', () => {
  it('makes a 12-character id when the caller sent none', () => {
    expect(requestIdFor({ headers: {} })).toMatch(GENERATED_ID);
    expect(newRequestId()).not.toBe(newRequestId());
  });

  it.each(['abcd1234', 'A1b2-C3d4_E5f6', 'x'.repeat(64)])('keeps the safe inbound id %s', (id) => {
    expect(requestIdFor({ headers: { [REQUEST_ID_HEADER]: id } })).toBe(id);
  });

  it.each([
    ['too short', 'abc1234'],
    ['too long', 'x'.repeat(65)],
    ['a space', 'abcd 12345'],
    ['a line break', 'abcd1234\ninjected log line'],
    ['a quote', 'abcd1234"'],
    ['markup', '<script>alert(1)</script>'],
    ['empty', ''],
  ])('replaces an inbound id with %s', (_label, id) => {
    const made = requestIdFor({ headers: { [REQUEST_ID_HEADER]: id } });
    expect(made).toMatch(GENERATED_ID);
    expect(isSafeRequestId(id)).toBe(false);
  });

  it('replaces a header that was sent twice', () => {
    expect(requestIdFor({ headers: { [REQUEST_ID_HEADER]: ['abcd1234', 'efgh5678'] } })).toMatch(GENERATED_ID);
  });
});

describe('request id over HTTP', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = fastify({ genReqId: requestIdFor });
    echoRequestId(app);
    await app.register(jsendPlugin);
    app.get('/api/spec/ok', (_req, reply) => reply.send({ ok: true }));
    app.get('/api/spec/boom', () => {
      throw new Error(SECRET_DETAIL);
    });
    await app.register(fastifyTRPCPlugin, { prefix: '/', trpcOptions: { router: specRouter, createContext } });
    await app.ready();
  });
  afterAll(() => app.close());
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  describe('response header', () => {
    it.each(['/fine', '/boom', '/api/spec/ok', '/api/spec/boom', '/api/spec/no-such-route'])(
      '%s answers with a generated id',
      async (url) => {
        vi.spyOn(logger, 'error').mockImplementation(() => undefined);
        const res = await app.inject({ method: 'GET', url });
        expect(headerOf(res)).toMatch(GENERATED_ID);
      },
    );

    it('two requests get different ids', async () => {
      const first = await app.inject({ method: 'GET', url: '/fine' });
      const second = await app.inject({ method: 'GET', url: '/fine' });
      expect(headerOf(first)).not.toBe(headerOf(second));
    });

    it('a safe inbound id is kept', async () => {
      const res = await app.inject({ method: 'GET', url: '/fine', headers: { [REQUEST_ID_HEADER]: 'edge-1234_ABCD' } });
      expect(headerOf(res)).toBe('edge-1234_ABCD');
    });

    it.each(['short', 'has space 12345', '"quoted-12345"', 'x'.repeat(65), '{"reqId":"forged-1234"}'])(
      'the malformed inbound id %s is ignored',
      async (inbound) => {
        const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
        const res = await app.inject({ method: 'GET', url: '/refused', headers: { [REQUEST_ID_HEADER]: inbound } });
        expect(headerOf(res)).toMatch(GENERATED_ID);
        expect(errorOf(res).data['requestId']).toBe(headerOf(res));
        expect(JSON.stringify(loggedFields(warn))).not.toContain(inbound);
      },
    );
  });

  describe('a failing tRPC procedure', () => {
    it('gives the client the id that is on both logged error lines and in the header', async () => {
      const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
      const res = await app.inject({ method: 'GET', url: '/boom' });

      expect(res.statusCode).toBe(500);
      const id = headerOf(res);
      expect(errorOf(res).data['requestId']).toBe(id);

      const lines = error.mock.calls.map((call) => ({ fields: call[0], label: call[1] }));
      expect(lines.map((line) => line.label)).toEqual(['tRPC Error', 'tRPC Error Cause']);
      for (const line of lines) expect(line.fields).toMatchObject({ reqId: id, path: 'boom' });
    });

    it('uses a safe inbound id in the log line and in the client error', async () => {
      const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
      const res = await app.inject({ method: 'GET', url: '/boom', headers: { [REQUEST_ID_HEADER]: 'support-0001' } });
      expect(errorOf(res).data['requestId']).toBe('support-0001');
      expect(loggedFields(error).map((fields) => fields['reqId'])).toEqual(['support-0001', 'support-0001']);
    });

    it('production: the message stays generic and the id is the only addition to the data', async () => {
      vi.stubEnv('NODE_ENV', 'production');
      vi.spyOn(logger, 'error').mockImplementation(() => undefined);
      const res = await app.inject({ method: 'GET', url: '/boom' });

      const { message, data } = errorOf(res);
      expect(message).toBe(GENERIC_INTERNAL_ERROR);
      // tRPC decides once, when trpc.ts is loaded, whether to send `stack`: it does outside
      // production, which is where this spec runs, and stubbing NODE_ENV later cannot change that.
      const keys = Object.keys(data).filter((key) => key !== 'stack');
      expect(keys.sort()).toEqual(['code', 'httpStatus', 'path', 'requestId']);
      expect(data).toMatchObject({ code: 'INTERNAL_SERVER_ERROR', httpStatus: 500, path: 'boom' });
    });

    it('a refused request carries the id too, on its one warn line', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const res = await app.inject({ method: 'GET', url: '/refused' });

      expect(res.statusCode).toBe(403);
      const { message, data } = errorOf(res);
      expect(message).toBe('Not yours.');
      expect(data).toMatchObject({ code: 'FORBIDDEN', requestId: headerOf(res) });
      expect(loggedFields(warn)).toEqual([expect.objectContaining({ reqId: headerOf(res), path: 'refused' })]);
    });
  });

  it('a REST route that throws answers as before; the id is in the header only', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/spec/boom' });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ status: 'error', message: 'Internal Server Error' });
    expect(headerOf(res)).toMatch(GENERATED_ID);
  });
});
