import type { FastifyInstance, FastifyRequest } from 'fastify';

import { newRequestScope, runInRequest, type RequestScope } from './tenant-context';

/**
 * Start every request with no workspace: it cannot use the database until one is declared
 * (tenant-context.ts). The scope is entered again before the handler, because Node can lose the
 * context while it reads a request body. Call this before any route or plugin is registered.
 */
export function trackRequestScope(server: Pick<FastifyInstance, 'addHook'>): void {
  const scopes = new WeakMap<FastifyRequest, RequestScope>();
  server.addHook('onRequest', (req, _reply, next) => {
    const scope = newRequestScope();
    scopes.set(req, scope);
    runInRequest(scope, next);
  });
  server.addHook('preValidation', (req, _reply, next) => {
    runInRequest(scopes.get(req) ?? newRequestScope(), next);
  });
}
