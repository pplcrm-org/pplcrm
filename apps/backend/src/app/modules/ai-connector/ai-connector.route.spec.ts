import { createHash, randomBytes } from 'crypto';
import type { AddressInfo } from 'net';
import { createServer } from 'net';

import { Client, StreamableHTTPClientTransport, UnauthorizedError } from '@modelcontextprotocol/client';
import { createSigner } from 'fast-jwt';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The connector as an AI app meets it: the real server on a real port, the official MCP client, and
 * the approval given over the CRM's own API. Only the app's identity document is a stand-in, because
 * it lives on the internet.
 */
vi.mock('../../../env', async (importOriginal) => {
  const actual = (await importOriginal()) as any;
  const port = await new Promise<number>((resolve) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const found = (probe.address() as AddressInfo).port;
      probe.close(() => resolve(found));
    });
  });
  return { env: { ...actual.env, port, apiUrl: `http://127.0.0.1:${port}`, aiConnectorEnabled: true } };
});

import { env } from '../../../env';
import { FastifyServer } from '../../../fastify.server';
import { BaseRepository } from '../../lib/base.repo';
import { hashToken } from '../../lib/token-hash';
import { connectionStore } from './connection-store';

const CLIENT_ID = 'https://claude.ai/oauth/spec-client';
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
const HOUR_MS = 60 * 60 * 1000;

const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
const realFetch = globalThis.fetch;

let app: any;
let server: FastifyServer;
let tenantId: string;
let ownerId: string;
let editorId: string;
let documentBody: Record<string, unknown>;

async function seedUser(role: string, extra: Record<string, unknown> = {}): Promise<string> {
  const id = rand();
  await db
    .insertInto('authusers')
    .values({
      id,
      tenant_id: tenantId,
      email: `mcp-${id}@example.com`,
      password: 'password',
      first_name: `Mcp${role}`,
      last_name: 'Spec',
      verified: true,
      role,
      createdby_id: id,
      updatedby_id: id,
      ...extra,
    })
    .execute();
  await db
    .insertInto('sessions')
    .values({
      id: rand(),
      session_id: hashToken(`mcp-session-${id}`),
      user_id: id,
      tenant_id: tenantId,
      ip_address: '127.0.0.1',
      status: 'active',
      expires_at: new Date(Date.now() + HOUR_MS),
    })
    .execute();
  return id;
}

function crmToken(userId: string): string {
  const signer = createSigner({ algorithm: 'HS256', key: env.sharedSecret, expiresIn: '30m' });
  return signer({ name: 'Spec', user_id: userId, tenant_id: tenantId, session_id: `mcp-session-${userId}` });
}

/** The person's browser. Each visit has its own address, so the limit per address does not end the spec. */
let visits = 0;
function open(url: URL): Promise<any> {
  visits += 1;
  return app.inject({ method: 'GET', url: `${url.pathname}${url.search}`, remoteAddress: `10.0.0.${visits}` });
}

/** What the approval page does when the person chooses Allow or Cancel. */
async function answerRequest(
  authorizeUrl: URL,
  userId: string,
  answer: 'approve' | 'decline' = 'approve',
): Promise<URL> {
  const page = await open(authorizeUrl);
  expect(page.statusCode).toBe(302);
  const location = new URL(page.headers.location);
  expect(`${location.origin}${location.pathname}`).toBe(`${env.appUrl}/connect-ai`);
  const response = await app.inject({
    method: 'POST',
    url: `/aiConnector.${answer}`,
    headers: { authorization: `Bearer ${crmToken(userId)}`, 'content-type': 'application/json' },
    payload: JSON.stringify({ json: location.searchParams.get('request') }),
  });
  expect(response.statusCode).toBe(200);
  return new URL(response.json().result.data.json.redirectTo);
}

const verifier = randomBytes(32).toString('base64url');

function authorizeUrl(changes: Record<string, string | null> = {}): URL {
  const url = new URL('/oauth/authorize', env.apiUrl);
  const params: Record<string, string | null> = {
    response_type: 'code',
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT,
    state: 'spec-state',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    resource: `${env.apiUrl}/mcp`,
    ...changes,
  };
  for (const [name, value] of Object.entries(params)) if (value !== null) url.searchParams.set(name, value);
  return url;
}

function postToken(fields: Record<string, string>): Promise<any> {
  return app.inject({
    method: 'POST',
    url: '/oauth/token',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: new URLSearchParams({ client_id: CLIENT_ID, ...fields }).toString(),
  });
}

const exchange = (code: string, changes: Record<string, string> = {}): Promise<any> =>
  postToken({
    grant_type: 'authorization_code',
    code,
    redirect_uri: REDIRECT,
    code_verifier: verifier,
    resource: `${env.apiUrl}/mcp`,
    ...changes,
  });

async function newCode(userId = ownerId): Promise<string> {
  return (await answerRequest(authorizeUrl(), userId)).searchParams.get('code') ?? '';
}

/** Calls the tool the way a 2025 client does, without the SDK, to see the plain HTTP answer. */
function callMcp(accessToken: string | null, headers: Record<string, string> = {}): Promise<any> {
  return app.inject({
    method: 'POST',
    url: '/mcp',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-11-25',
      ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
      ...headers,
    },
    payload: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'check_connection' } }),
  });
}

beforeAll(async () => {
  tenantId = rand();
  await db.insertInto('tenants').values({ id: tenantId, name: 'Mcp Spec Tenant' }).execute();
  ownerId = await seedUser('owner');
  await db
    .insertInto('campaigns')
    .values({
      id: rand(),
      tenant_id: tenantId,
      name: 'Office',
      kind: 'office',
      admin_id: ownerId,
      createdby_id: ownerId,
      updatedby_id: ownerId,
    })
    .execute();
  editorId = await seedUser('user');
  server = new FastifyServer();
  await server.serve();
  app = (server as any).server;
});

afterAll(async () => {
  await server.close();
  for (const table of ['sessions', 'campaigns', 'authusers']) {
    await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
  }
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
});

beforeEach(() => {
  connectionStore.clear();
  documentBody = {
    client_id: CLIENT_ID,
    client_name: 'Claude',
    redirect_uris: [REDIRECT, 'http://localhost/callback'],
  };
  vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith('https://claude.ai/')) return Promise.resolve(Response.json(documentBody));
    return realFetch(input, init);
  });
});

afterEach(() => vi.unstubAllGlobals());

describe('the official MCP client', () => {
  it.each([
    ['2025 protocol', 'legacy'],
    ['2026-07-28 protocol', { pin: '2026-07-28' }],
  ] as const)('signs in and calls the tool with the %s', async (_name, mode) => {
    let openedUrl: URL | undefined;
    let tokens: any;
    let clientInformation: any;
    let codeVerifier = '';
    let discovery: any;
    const authProvider = {
      redirectUrl: REDIRECT,
      clientMetadataUrl: CLIENT_ID,
      clientMetadata: { client_name: 'Claude', redirect_uris: [REDIRECT] },
      state: () => 'sdk-state',
      clientInformation: () => clientInformation,
      saveClientInformation: (value: unknown) => void (clientInformation = value),
      tokens: () => tokens,
      saveTokens: (value: unknown) => void (tokens = value),
      redirectToAuthorization: (url: URL) => void (openedUrl = url),
      saveCodeVerifier: (value: string) => void (codeVerifier = value),
      codeVerifier: () => codeVerifier,
      saveDiscoveryState: (value: unknown) => void (discovery = value),
      discoveryState: () => discovery,
    };
    const connect = async (): Promise<{ client: Client; transport: StreamableHTTPClientTransport }> => {
      const transport = new StreamableHTTPClientTransport(new URL(`${env.apiUrl}/mcp`), { authProvider });
      const client = new Client({ name: 'spec', version: '1.0.0' }, { versionNegotiation: { mode } });
      await client.connect(transport);
      return { client, transport };
    };

    // The first attempt finds the sign-in address by itself, from the 401 alone.
    await expect(connect()).rejects.toBeInstanceOf(UnauthorizedError);
    if (!openedUrl) throw new Error('The client did not open the sign-in page.');
    const back = await answerRequest(openedUrl, editorId);
    expect(back.searchParams.get('state')).toBe('sdk-state');

    const signIn = new StreamableHTTPClientTransport(new URL(`${env.apiUrl}/mcp`), { authProvider });
    await signIn.finishAuth(back.searchParams);

    const { client } = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((tool) => [tool.name, tool.annotations?.readOnlyHint])).toEqual([['check_connection', true]]);
    const result = await client.callTool({ name: 'check_connection', arguments: {} });
    expect(result.structuredContent).toEqual({
      workspace: 'Mcp Spec Tenant',
      signed_in_as: 'Mcpuser Spec',
      role: 'Editor',
      plan: 'Free',
      campaign: 'Office',
    });
    await client.close();
  });
});

describe('sign-in refusals', () => {
  it('sends nobody to an address the app does not own', async () => {
    for (const redirect_uri of [
      'https://evil.example/cb',
      `${REDIRECT}/x`,
      'http://localhost/other',
      'http://localhost.evil.example/callback',
    ]) {
      const response = await open(authorizeUrl({ redirect_uri }));
      expect([redirect_uri, response.statusCode, response.headers.location]).toEqual([redirect_uri, 400, undefined]);
    }
  });

  it('allows an app on the person’s own computer to use any port', async () => {
    const response = await open(authorizeUrl({ redirect_uri: 'http://localhost:51234/callback' }));
    expect(response.statusCode).toBe(302);
  });

  it('refuses an app from a host that is not approved, without reading its document', async () => {
    const asked = vi.fn();
    vi.stubGlobal('fetch', asked);
    for (const client_id of [
      'https://evil.example/app',
      'https://claude.ai.evil.example/app',
      'http://claude.ai/app',
      'https://claude.ai:8443/app',
    ]) {
      const response = await open(authorizeUrl({ client_id }));
      expect([client_id, response.statusCode]).toEqual([client_id, 400]);
    }
    expect(asked).not.toHaveBeenCalled();
  });

  it('refuses a document that describes another app', async () => {
    documentBody = { ...documentBody, client_id: 'https://claude.ai/somebody-else' };
    const response = await open(authorizeUrl({ client_id: 'https://claude.ai/oauth/wrong-document' }));
    expect(response.statusCode).toBe(400);
  });

  it.each([
    ['no PKCE', { code_challenge: null }, 'invalid_request'],
    ['plain PKCE', { code_challenge_method: 'plain' }, 'invalid_request'],
    ['a token for another service', { resource: 'https://other.example/mcp' }, 'invalid_target'],
  ])('returns an error to the app for %s', async (_name, changes, error) => {
    const response = await open(authorizeUrl(changes));
    const back = new URL(response.headers.location);
    expect([back.origin, back.searchParams.get('error')]).toEqual(['https://claude.ai', error]);
  });

  it('gives no code when the person cancels', async () => {
    const back = await answerRequest(authorizeUrl(), ownerId, 'decline');
    expect([back.searchParams.get('error'), back.searchParams.get('code')]).toEqual(['access_denied', null]);
  });

  it('accepts one answer per request', async () => {
    const page = await open(authorizeUrl());
    const id = new URL(page.headers.location).searchParams.get('request');
    const approve = (): Promise<any> =>
      app.inject({
        method: 'POST',
        url: '/aiConnector.approve',
        headers: { authorization: `Bearer ${crmToken(ownerId)}`, 'content-type': 'application/json' },
        payload: JSON.stringify({ json: id }),
      });
    expect([(await approve()).statusCode, (await approve()).statusCode]).toEqual([200, 404]);
  });
});

describe('codes and tokens', () => {
  it('refuses a code with the wrong verifier, app or return address', async () => {
    for (const changes of [
      { code_verifier: randomBytes(32).toString('base64url') },
      { client_id: 'https://claude.ai/other' },
      { redirect_uri: 'http://localhost/callback' },
    ]) {
      const response = await exchange(await newCode(), changes);
      expect([response.statusCode, response.json()]).toEqual([400, { error: 'invalid_grant' }]);
    }
  });

  it('ends the connection when a code is used twice', async () => {
    const code = await newCode();
    const { access_token } = (await exchange(code)).json();
    expect((await callMcp(access_token)).statusCode).toBe(200);
    expect((await exchange(code)).statusCode).toBe(400);
    expect((await callMcp(access_token)).statusCode).toBe(401);
  });

  it('replaces refresh tokens, and ends the connection when an old one comes back later', async () => {
    const first = (await exchange(await newCode())).json();
    const refresh = (refresh_token: string): Promise<any> => postToken({ grant_type: 'refresh_token', refresh_token });
    const second = (await refresh(first.refresh_token)).json();
    expect((await callMcp(second.access_token)).statusCode).toBe(200);

    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * 60 * 1000 });
    try {
      expect((await refresh(first.refresh_token)).json()).toEqual({ error: 'invalid_grant' });
      expect((await callMcp(second.access_token)).statusCode).toBe(401);
      expect((await refresh(second.refresh_token)).statusCode).toBe(400);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops working after the app revokes it', async () => {
    const { access_token } = (await exchange(await newCode())).json();
    await app.inject({ method: 'POST', url: '/oauth/revoke', payload: { token: access_token, client_id: CLIENT_ID } });
    expect((await callMcp(access_token)).statusCode).toBe(401);
  });

  it('keeps CRM sessions and connector tokens apart', async () => {
    expect((await callMcp(crmToken(ownerId))).statusCode).toBe(401);
    const { access_token } = (await exchange(await newCode())).json();
    const crm = await app.inject({
      method: 'GET',
      url: '/auth.currentUser',
      headers: { authorization: `Bearer ${access_token}` },
    });
    expect(crm.statusCode).toBe(401);
  });
});

describe('access is read again for every request', () => {
  it('stops for a deactivated person', async () => {
    const id = await seedUser('user');
    const { access_token } = (await exchange(await newCode(id))).json();
    expect((await callMcp(access_token)).statusCode).toBe(200);
    await db.updateTable('authusers').set({ deactivated_at: new Date() }).where('id', '=', id).execute();
    expect((await callMcp(access_token)).statusCode).toBe(401);
  });

  it('refuses while the workspace is paused, and does not ask to sign in again', async () => {
    const { access_token } = (await exchange(await newCode())).json();
    await db.updateTable('tenants').set({ paused_at: new Date() }).where('id', '=', tenantId).execute();
    try {
      expect((await callMcp(access_token)).statusCode).toBe(403);
    } finally {
      await db.updateTable('tenants').set({ paused_at: null }).where('id', '=', tenantId).execute();
    }
    expect((await callMcp(access_token)).statusCode).toBe(200);
  });

  it('refuses a web page on another site', async () => {
    const { access_token } = (await exchange(await newCode())).json();
    expect((await callMcp(access_token, { origin: 'https://evil.example' })).statusCode).toBe(403);
  });
});
