import { randomBytes } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';

import type { FastifyInstance } from 'fastify';

/** The header that carries a request's id, in both directions. */
export const REQUEST_ID_HEADER = 'x-request-id';

/**
 * The only inbound ids that are kept. The id is written to the log and sent back to the caller, so
 * anything else (spaces, quotes, line breaks, very long text) is dropped and a new id is made.
 */
const SAFE_REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/;

const GENERATED_ID_BYTES = 6;

/** A new id: 12 characters, digits and A to F, short enough for someone to read out to support. */
export function newRequestId(): string {
  return randomBytes(GENERATED_ID_BYTES).toString('hex').toUpperCase();
}

/** True for an id that may be logged and shown as it is. */
export function isSafeRequestId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_REQUEST_ID.test(value);
}

/**
 * The id for one request, for Fastify's `genReqId`: the caller's `x-request-id` when it matches the
 * safe pattern, otherwise a new one. Fastify puts it on `req.id` and on every line of the request log
 * as `reqId`.
 */
export function requestIdFor(req: { headers: IncomingHttpHeaders }): string {
  const inbound = req.headers[REQUEST_ID_HEADER];
  return isSafeRequestId(inbound) ? inbound : newRequestId();
}

/**
 * Send every response with its request's id, for tRPC and REST routes alike. Call this before any
 * route or plugin is registered, so that a response written by an earlier hook has the header too.
 */
export function echoRequestId(server: Pick<FastifyInstance, 'addHook'>): void {
  server.addHook('onRequest', (req, reply, next) => {
    reply.header(REQUEST_ID_HEADER, req.id);
    next();
  });
}
