import { LogController } from 'fastify';
import type { FastifyReply, FastifyRequest } from 'fastify';

import { redactTokenPaths } from './link-tokens';

const HTTP_SERVER_ERROR = 500;

/** Health checks run every few seconds, so a passing one is logged at debug. */
const HEALTH_ROUTES: ReadonlySet<string> = new Set(['/healthz', '/healthz/worker']);

/** The part of a request URL that may be logged: no query string and no link token. */
export function loggablePath(url: string): string {
  return redactTokenPaths(url.split('?', 1)[0] ?? '');
}

function isHealthCheck(request: FastifyRequest): boolean {
  const route = request.routeOptions.url;
  return request.method === 'GET' && route !== undefined && HEALTH_ROUTES.has(route);
}

/**
 * Fastify's own log lines, with two changes: a passing health check is logged at debug, and the
 * lines that Fastify builds from the raw URL use {@link loggablePath}.
 */
export class RequestLogController extends LogController {
  public override incomingRequest(request: FastifyRequest, reply: FastifyReply): void {
    if (isHealthCheck(request)) {
      request.log.debug({ req: request }, 'incoming request');
      return;
    }
    super.incomingRequest(request, reply);
  }

  public override requestCompleted(
    error: Error | null | undefined,
    request: FastifyRequest,
    reply: FastifyReply,
  ): void {
    if (!isHealthCheck(request)) {
      super.requestCompleted(error, request, reply);
      return;
    }
    // Carries `req` because the "incoming request" line, which names the path, was not written.
    const line = { req: request, res: reply, responseTime: reply.elapsedTime };
    if (error) reply.log.error({ ...line, err: error }, 'health check failed');
    else if (reply.statusCode >= HTTP_SERVER_ERROR) reply.log.error(line, 'health check failed');
    else reply.log.debug(line, 'request completed');
  }

  public override routeNotFound(request: FastifyRequest): void {
    request.log.info(`Route ${request.method}:${loggablePath(request.url)} not found`);
  }

  public override headersAlreadySent(_error: Error, request: FastifyRequest, reply: FastifyReply): void {
    reply.log.warn(`Reply was already sent on route ${request.method}:${loggablePath(request.url)}`);
  }
}

/** Same fields as Fastify's own request serializer, except that `url` is {@link loggablePath}. */
function serializeRequest(req: FastifyRequest): Record<string, unknown> {
  return {
    method: req.method,
    url: loggablePath(req.url),
    version: req.headers['accept-version'],
    host: req.host,
    remoteAddress: req.ip,
    remotePort: req.socket?.remotePort,
  };
}

/**
 * The logging half of the Fastify options. pino-pretty is a dev-only formatter and is
 * expensive/blocking under load, so it is used only outside production; production emits plain JSON
 * logs for log shippers (SECURITY-REVIEW 4.6). `stream` lets a spec read the lines.
 */
export function requestLogging(stream?: { write(line: string): void }) {
  const isProduction = process.env['NODE_ENV'] === 'production';
  const destination = stream ? { stream } : isProduction ? {} : { transport: { target: 'pino-pretty' } };
  return {
    logger: { level: 'info', serializers: { req: serializeRequest }, ...destination },
    logController: new RequestLogController(),
  };
}
