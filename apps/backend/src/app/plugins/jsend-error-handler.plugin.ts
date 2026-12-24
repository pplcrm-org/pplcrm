import { jsend } from '../../../../../libs/common/src';
import { TRPCError } from '@trpc/server';

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';

import { AppError } from '../errors/app-errors';

const REFUSAL_MESSAGE = 'The request could not be accepted';

async function jsendPlugin(app: FastifyInstance) {
  // Reply helpers
  app.decorateReply('jsendSuccess', function (this: FastifyReply, data: unknown, meta?: Record<string, unknown>) {
    const body = jsend.success(data);
    return this.code(200).send(meta ? { ...body, meta } : body);
  });

  app.decorateReply('jsendFail', function <
    E extends object = Record<string, unknown>,
  >(this: FastifyReply, data: E, statusCode = 400, meta?: Record<string, unknown>) {
    const body = jsend.fail(data);
    return this.code(statusCode).send(meta ? { ...body, meta } : body);
  });

  app.decorateReply(
    'jsendError',
    function (
      message: string,
      statusCode = 500,
      code?: string | number,
      data?: unknown,
      meta?: Record<string, unknown>,
    ) {
      const body = {
        ...jsend.error(message, code),
        ...(data !== undefined ? { data } : {}),
        ...(meta ? { meta } : {}),
      };
      return this.code(statusCode).send(body);
    },
  );

  app.setErrorHandler((err: Error, req: FastifyRequest, reply: FastifyReply) => {
    // Domain errors -> JSend
    if (err instanceof AppError) {
      if (err.status >= 500) {
        return reply.code(err.status).send(jsend.error(err.message, err.code));
      }
      return reply.code(err.status).send(jsend.fail({ code: err.code, message: err.message, details: err.data }));
    }

    // tRPC errors (if thrown in REST by accident)
    if (err instanceof TRPCError) {
      const status = statusFromTRPC(err.code);
      if (status >= 500) {
        return reply.code(status).send(jsend.error(err.message, err.code));
      }
      return reply.code(status).send(jsend.fail({ code: err.code, message: err.message }));
    }

    // Fastify's own refusals (body too large, malformed JSON, unsupported media type, upload limits).
    // Only Fastify's: an error from a provider SDK can carry a statusCode too, and passing on
    // Stripe's 401 would sign the user out.
    const refusal = fastifyRefusalStatus(err);
    if (refusal !== undefined) {
      return reply.code(refusal).send(jsend.fail({ code: 'REQUEST_REFUSED', message: REFUSAL_MESSAGE }));
    }

    // Unknown -> generic internal
    // The request's own logger, so the line carries `reqId`: the id in the `x-request-id` header.
    req.log.error({ err }, 'Unhandled error');
    return reply.code(500).send(jsend.error('Internal Server Error'));
  });

  app.setNotFoundHandler((_req: FastifyRequest, reply: FastifyReply) =>
    reply.code(404).send(jsend.fail({ code: 'NOT_FOUND', message: 'Not found' })),
  );
}

/** The 4xx status of an error Fastify or one of its plugins raised itself, otherwise undefined. */
function fastifyRefusalStatus(err: Error): number | undefined {
  const code = 'code' in err ? err.code : undefined;
  const status = 'statusCode' in err ? err.statusCode : undefined;
  if (typeof code !== 'string' || !code.startsWith('FST_')) return undefined;
  return typeof status === 'number' && status >= 400 && status < 500 ? status : undefined;
}

function statusFromTRPC(code: TRPCError['code']): number {
  switch (code) {
    case 'BAD_REQUEST':
      return 400;
    case 'UNAUTHORIZED':
      return 401;
    case 'FORBIDDEN':
      return 403;
    case 'NOT_FOUND':
      return 404;
    case 'CONFLICT':
      return 409;
    case 'PRECONDITION_FAILED':
      return 412;
    case 'PAYLOAD_TOO_LARGE':
      return 413;
    case 'TOO_MANY_REQUESTS':
      return 429;
    default:
      return 500;
  }
}

declare module 'fastify' {
  interface FastifyReply {
    jsendSuccess<T>(data: T, meta?: Record<string, unknown>): FastifyReply;
    jsendFail<E extends object = Record<string, unknown>>(
      data: E,
      statusCode?: number,
      meta?: Record<string, unknown>,
    ): FastifyReply;
    jsendError(
      message: string,
      statusCode?: number,
      code?: string | number,
      data?: unknown,
      meta?: Record<string, unknown>,
    ): FastifyReply;
  }
}

export default fp(jsendPlugin);
