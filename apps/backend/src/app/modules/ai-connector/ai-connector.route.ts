import type { FastifyInstance, FastifyPluginCallback, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import { env } from '../../../env';
import { AppError, TooManyRequestsError } from '../../errors/app-errors';
import { checkRateLimit } from '../../lib/rate-limiter';
import { runWithTenant } from '../../lib/tenant-context';
import { isRegisteredRedirect, loadClientDocument } from './client-document';
import {
  CONNECTOR_ISSUER,
  CONNECTOR_RESOURCE,
  OFFLINE_SCOPE,
  READ_SCOPE,
  RESOURCE_METADATA_PATH,
  RESOURCE_METADATA_URL,
  isConnectorResource,
} from './connector-config';
import { ACCESS_TTL_MS, connectionStore, type IssuedTokens } from './connection-store';
import { loadCaller } from './connector-caller';
import { answerMcpRequest } from './connector-server';

const MINUTE_MS = 60 * 1000;
const CALLS_PER_CONNECTION = 60;
/** The person's own browser opens this, so their address is the right thing to count. */
const AUTHORIZE_PER_IP = 30;
/** AI providers call this from shared addresses, so it is far above what one customer needs. */
const TOKEN_CALLS_PER_IP = 600;

/** 43 characters is what SHA-256 gives in base64url. */
const S256_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const CODE_VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;

const authorizeQuerySchema = z.object({
  response_type: z.literal('code'),
  code_challenge: z.string().regex(S256_CHALLENGE),
  code_challenge_method: z.literal('S256'),
  resource: z.string(),
  state: z.string().max(2048).optional(),
});

const clientQuerySchema = z.object({ client_id: z.string().max(2048), redirect_uri: z.string().max(2048) });

const tokenBodySchema = z.discriminatedUnion('grant_type', [
  z.object({
    grant_type: z.literal('authorization_code'),
    client_id: z.string(),
    code: z.string(),
    redirect_uri: z.string(),
    code_verifier: z.string().regex(CODE_VERIFIER),
    resource: z.string(),
  }),
  z.object({
    grant_type: z.literal('refresh_token'),
    client_id: z.string(),
    refresh_token: z.string(),
    resource: z.string().optional(),
  }),
]);

const revokeBodySchema = z.object({ token: z.string(), client_id: z.string() });

/** The address that takes the person back to their AI app, with the answer added. */
export function redirectWithAnswer(
  redirectUri: string,
  answer: { code: string } | { error: 'access_denied' | 'invalid_request' | 'invalid_target' },
  state: string | undefined,
): string {
  const url = new URL(redirectUri);
  for (const [name, value] of Object.entries(answer)) url.searchParams.set(name, value);
  if (state !== undefined) url.searchParams.set('state', state);
  // Tells the app which server answered (RFC 9207), so one server cannot pass for another.
  url.searchParams.set('iss', CONNECTOR_ISSUER);
  return url.toString();
}

const aiConnectorRoute: FastifyPluginCallback = (fastify, _opts, done) => {
  // OAuth posts forms, and the server only reads JSON. This applies to the routes below alone.
  fastify.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, body, parsed) => {
    parsed(null, Object.fromEntries(new URLSearchParams(String(body))));
  });
  registerMetadata(fastify);
  registerOAuth(fastify);
  registerMcp(fastify);
  done();
};

/** Where an AI app learns how to sign in, starting from nothing but the connector's address. */
function registerMetadata(fastify: FastifyInstance): void {
  fastify.get(RESOURCE_METADATA_PATH, async () => ({
    resource: CONNECTOR_RESOURCE,
    authorization_servers: [CONNECTOR_ISSUER],
    scopes_supported: [READ_SCOPE],
    bearer_methods_supported: ['header'],
    resource_name: 'pplCRM',
  }));

  fastify.get('/.well-known/oauth-authorization-server', async () => ({
    issuer: CONNECTOR_ISSUER,
    authorization_endpoint: `${CONNECTOR_ISSUER}/oauth/authorize`,
    token_endpoint: `${CONNECTOR_ISSUER}/oauth/token`,
    revocation_endpoint: `${CONNECTOR_ISSUER}/oauth/revoke`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [READ_SCOPE, OFFLINE_SCOPE],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  }));
}

function registerOAuth(fastify: FastifyInstance): void {
  fastify.get('/oauth/authorize', async (req, reply) => {
    if (refuseWhenBusy(reply, `ai-connector:authorize:${req.ip}`, AUTHORIZE_PER_IP)) return reply;

    // Until the app and its return address are known to be genuine, nobody may be sent anywhere.
    const client = clientQuerySchema.safeParse(req.query);
    if (!client.success) return sendPlainRefusal(reply, 'This connection link is incomplete.');
    const { client_id: clientId, redirect_uri: redirectUri } = client.data;
    req.log.info({ clientId: clientId.slice(0, 200) }, 'AI connector sign-in requested');

    let clientName: string;
    try {
      const document = await loadClientDocument(clientId);
      if (!isRegisteredRedirect(document, redirectUri)) {
        return sendPlainRefusal(reply, 'This app asked to be answered at an address it does not own.');
      }
      clientName = document.client_name;
    } catch (err) {
      if (err instanceof AppError) return sendPlainRefusal(reply, 'This app cannot connect to pplCRM.');
      throw err;
    }

    const query = authorizeQuerySchema.safeParse(req.query);
    if (!query.success) {
      const state = z.object({ state: z.string().max(2048) }).safeParse(req.query).data?.state;
      return reply.redirect(redirectWithAnswer(redirectUri, { error: 'invalid_request' }, state));
    }
    const { state, resource, code_challenge: codeChallenge } = query.data;
    if (!isConnectorResource(resource)) {
      return reply.redirect(redirectWithAnswer(redirectUri, { error: 'invalid_target' }, state));
    }

    const id = connectionStore.addRequest({ clientId, clientName, redirectUri, state, codeChallenge });
    return reply.redirect(`${env.appUrl}/connect-ai?request=${id}`);
  });

  fastify.post('/oauth/token', async (req, reply) => {
    void reply.header('cache-control', 'no-store');
    if (refuseWhenBusy(reply, `ai-connector:token:${req.ip}`, TOKEN_CALLS_PER_IP)) return reply;

    const body = tokenBodySchema.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid_request' });
    const input = body.data;
    if (input.resource !== undefined && !isConnectorResource(input.resource)) {
      return reply.code(400).send({ error: 'invalid_target' });
    }

    let tokens: IssuedTokens | null;
    if (input.grant_type === 'authorization_code') {
      tokens = connectionStore.redeemCode({
        code: input.code,
        clientId: input.client_id,
        redirectUri: input.redirect_uri,
        codeVerifier: input.code_verifier,
      });
    } else {
      tokens = connectionStore.refresh({ refreshToken: input.refresh_token, clientId: input.client_id });
    }
    if (!tokens) return reply.code(400).send({ error: 'invalid_grant' });

    return reply.send({
      access_token: tokens.accessToken,
      token_type: 'Bearer',
      expires_in: ACCESS_TTL_MS / 1000,
      refresh_token: tokens.refreshToken,
      scope: READ_SCOPE,
    });
  });

  // Always 200, also for a token that is not known (RFC 7009): the answer must not say which are.
  fastify.post('/oauth/revoke', async (req, reply) => {
    if (refuseWhenBusy(reply, `ai-connector:token:${req.ip}`, TOKEN_CALLS_PER_IP)) return reply;
    const body = revokeBodySchema.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid_request' });
    connectionStore.revokeToken(body.data.token, body.data.client_id);
    return reply.code(200).send({});
  });
}

function registerMcp(fastify: FastifyInstance): void {
  fastify.route({
    method: ['GET', 'DELETE'],
    url: '/mcp',
    handler: async (_req, reply) => reply.code(405).header('allow', 'POST').send({ error: 'method_not_allowed' }),
  });

  fastify.post('/mcp', async (req, reply) => {
    // Browsers send Origin and AI providers' servers do not. A web page must not use this address.
    const origin = req.headers.origin;
    if (origin !== undefined && !isAllowedOrigin(origin)) return reply.code(403).send({ error: 'forbidden' });

    const token = bearerToken(req);
    const connection = token === null ? null : connectionStore.findByAccessToken(token);
    if (!connection) return sendSignInNeeded(reply, token !== null);
    if (refuseWhenBusy(reply, `ai-connector:calls:${connection.id}`, CALLS_PER_CONNECTION)) return reply;

    const result = await loadCaller(connection);
    if (result.status === 'no-user') {
      connectionStore.disconnect(connection.id);
      return sendSignInNeeded(reply, true);
    }
    if (result.status === 'on-hold') return reply.code(403).send({ error: 'workspace_unavailable' });

    const { caller } = result;
    const response = await runWithTenant(
      caller.tenantId,
      () => answerMcpRequest(toWebRequest(req), req.body, caller),
      caller.campaign?.id ?? null,
    );
    return reply.send(response);
  });
}

/**
 * The 401 that starts sign-in: AI apps read the address in this header. Not to be confused with a
 * refusal, which is never a 401.
 */
function sendSignInNeeded(reply: FastifyReply, hadToken: boolean): FastifyReply {
  const parts = [`resource_metadata="${RESOURCE_METADATA_URL}"`, `scope="${READ_SCOPE}"`];
  if (hadToken) parts.unshift('error="invalid_token"');
  return reply
    .code(401)
    .header('www-authenticate', `Bearer ${parts.join(', ')}`)
    .send({ error: hadToken ? 'invalid_token' : 'unauthorized' });
}

function sendPlainRefusal(reply: FastifyReply, message: string): FastifyReply {
  return reply.code(400).type('text/plain; charset=utf-8').send(`${message} Go back to your AI app and try again.`);
}

function refuseWhenBusy(reply: FastifyReply, key: string, limit: number): boolean {
  try {
    checkRateLimit(key, limit, MINUTE_MS);
    return false;
  } catch (err) {
    if (!(err instanceof TooManyRequestsError)) throw err;
    void reply.code(429).header('retry-after', '60').send({ error: 'too_many_requests' });
    return true;
  }
}

function isAllowedOrigin(origin: string): boolean {
  return env.aiConnectorClientHosts.some((host) => origin === `https://${host}`);
}

/** Header only. A token in an address would end up in logs. */
function bearerToken(req: FastifyRequest): string | null {
  return /^Bearer ([A-Za-z0-9]+)$/i.exec(req.headers.authorization ?? '')?.[1] ?? null;
}

/** The body was already read by Fastify and is passed on separately. */
function toWebRequest(req: FastifyRequest): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value);
  }
  return new Request(CONNECTOR_RESOURCE, { method: 'POST', headers });
}

export default aiConnectorRoute;
