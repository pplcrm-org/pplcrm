import cookie from '@fastify/cookie';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The route builds a real MsOAuthService the first time a request gets past the state
// check, and that service builds a real MSAL client for each call it makes to Microsoft.
// Test env has no Microsoft credentials, so the MSAL client is replaced with an inert
// stand-in; this spec is about state handling.
vi.mock('@azure/msal-node', () => ({
  ConfidentialClientApplication: class {
    public getAuthCodeUrl(): Promise<string> {
      return Promise.resolve('https://login.microsoftonline.test/authorize');
    }
    public getTokenCache(): { serialize: () => string } {
      return { serialize: (): string => JSON.stringify({ RefreshToken: {} }) };
    }
  },
}));

import { env } from '../../../env';
import { BaseRepository } from '../../lib/base.repo';
import { OAUTH_CALLBACK_LIMIT_MESSAGE } from '../../lib/oauth-callback-limit';
import { OAUTH_NONCE_COOKIE, encodeOAuthState, type OAuthStatePayload } from '../../lib/oauth-state';
import { runAcrossTenants } from '../../lib/tenant-context';
import msSyncCallbackRoute, { getCallbackUrl } from './ms-callback.route';
import { MsOAuthService } from './ms-oauth.service';
import { trackRequestScope } from '../../lib/request-scope';

/**
 * The callback is the point where a mailbox gets bound to an account. What is pinned here:
 *  - a missing or forged `state` never reaches MsOAuthService.handleCallback, so an
 *    attacker cannot have a victim's mailbox stored under their own tenant;
 *  - a genuine state is accepted only from the browser that holds its nonce cookie, so a consent
 *    link sent to someone else cannot store their mailbox in the sender's workspace;
 *  - the redirect goes to the SPA (APP_URL), never to the API host;
 *  - errors redirect with a fixed code, never with provider or internal text.
 */

const FRONTEND = env.appUrl.replace(/\/+$/, '');
const COOKIE = OAUTH_NONCE_COOKIE.ms;
const NONCE = 'browser-nonce-0123456789';

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  trackRequestScope(app);
  await app.register(cookie);
  await app.register(msSyncCallbackRoute, { prefix: '/auth/ms' });
  return app;
}

function stateWith(overrides: Partial<OAuthStatePayload> = {}): string {
  return encodeOAuthState({
    campaignId: '30000003',
    nonce: NONCE,
    tenantId: '20000002',
    userId: '10000001',
    ...overrides,
  });
}

describe('microsoft OAuth callback route', () => {
  let app: FastifyInstance;
  let handleCallback: ReturnType<typeof vi.spyOn>;

  const VALID_STATE = (): string => stateWith();

  beforeEach(async () => {
    app = await buildApp();
    // The counters are kept in the database, so an earlier run must not count against this one.
    await runAcrossTenants(() =>
      BaseRepository.dbInstance.deleteFrom('rate_limits').where('key', 'like', 'oauth-callback:ms:%').execute(),
    );
    handleCallback = vi
      .spyOn(MsOAuthService.prototype, 'handleCallback')
      .mockResolvedValue('connected') as unknown as ReturnType<typeof vi.spyOn>;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await app.close();
  });

  async function get(
    query: Record<string, string>,
    nonce: string | null = NONCE,
  ): Promise<{ location: string; setCookie: string; statusCode: number }> {
    const res = await app.inject({
      cookies: nonce === null ? {} : { [COOKIE]: nonce },
      method: 'GET',
      query,
      url: '/auth/ms/callback',
    });
    const raw = res.headers['set-cookie'];
    return {
      location: String(res.headers['location'] ?? ''),
      setCookie: Array.isArray(raw) ? raw.join('\n') : String(raw ?? ''),
      statusCode: res.statusCode,
    };
  }

  it('redirects to the app origin, not the API host', async () => {
    const { location } = await get({ code: 'auth-code', state: VALID_STATE() });

    expect(location.startsWith(`${FRONTEND}/`)).toBe(true);
    if (env.appUrl !== env.apiUrl) expect(location.startsWith(env.apiUrl)).toBe(false);
  });

  it('rejects a forged state and never runs the token exchange', async () => {
    const { location, statusCode } = await get({ code: 'auth-code', state: 'forged.state' });

    expect(statusCode).toBe(302);
    expect(location).toBe(`${FRONTEND}/settings?ms_error=invalid_state`);
    expect(handleCallback).not.toHaveBeenCalled();
  });

  it('rejects a state whose signature was tampered with', async () => {
    const state = VALID_STATE();
    const dot = state.lastIndexOf('.');
    const sig = state.slice(dot + 1);
    const tampered = `${state.slice(0, dot)}.${(sig[0] === 'A' ? 'B' : 'A') + sig.slice(1)}`;

    const { location } = await get({ code: 'auth-code', state: tampered });

    expect(location).toContain('ms_error=invalid_state');
    expect(handleCallback).not.toHaveBeenCalled();
  });

  describe('binding to the browser that started the flow', () => {
    it('rejects a genuine state arriving without the nonce cookie (a link sent to another person)', async () => {
      const { location } = await get({ code: 'auth-code', state: VALID_STATE() }, null);

      expect(location).toBe(`${FRONTEND}/settings?ms_error=invalid_state`);
      expect(handleCallback).not.toHaveBeenCalled();
    });

    it('rejects a genuine state whose nonce differs from the cookie', async () => {
      const { location } = await get({ code: 'auth-code', state: VALID_STATE() }, 'another-browser-nonce-xyz');

      expect(location).toBe(`${FRONTEND}/settings?ms_error=invalid_state`);
      expect(handleCallback).not.toHaveBeenCalled();
    });

    it('clears the nonce cookie on success, so the same state cannot be used again', async () => {
      const { location, setCookie } = await get({ code: 'auth-code', state: VALID_STATE() });

      expect(location).toBe(`${FRONTEND}/settings?ms_connected=1`);
      expect(setCookie).toMatch(new RegExp(`${COOKIE}=;`));
      expect(setCookie).toContain(`Path=${new URL(getCallbackUrl()).pathname}`);
    });

    it('clears the nonce cookie when the state is refused', async () => {
      const { setCookie } = await get({ code: 'auth-code', state: 'forged.state' });

      expect(setCookie).toMatch(new RegExp(`${COOKIE}=;`));
    });
  });

  it('rejects a request with no state at all', async () => {
    const { location } = await get({ code: 'auth-code' });

    expect(location).toBe(`${FRONTEND}/settings?ms_error=missing_code`);
    expect(handleCallback).not.toHaveBeenCalled();
  });

  it('rejects a request with no code', async () => {
    const { location } = await get({ state: VALID_STATE() });

    expect(location).toBe(`${FRONTEND}/settings?ms_error=missing_code`);
    expect(handleCallback).not.toHaveBeenCalled();
  });

  it('passes the identity from a valid state to the token exchange', async () => {
    const { location } = await get({ code: 'auth-code', state: VALID_STATE() });

    expect(location).toBe(`${FRONTEND}/settings?ms_connected=1`);
    expect(handleCallback).toHaveBeenCalledWith('auth-code', '10000001', '20000002', '30000003');
  });

  it('does not announce a connection while the mailbox waits to be confirmed', async () => {
    handleCallback.mockResolvedValue('pending');

    const { location } = await get({ code: 'auth-code', state: VALID_STATE() });

    expect(location).toBe(`${FRONTEND}/settings`);
  });

  it('does not reflect internal error text when the token exchange fails', async () => {
    handleCallback.mockRejectedValue(new Error('client_secret aBc123 rejected by login.microsoftonline.com'));

    const { location } = await get({ code: 'auth-code', state: VALID_STATE() });

    expect(location).toBe(`${FRONTEND}/settings?ms_error=connection_failed`);
    expect(location).not.toContain('aBc123');
    expect(location).not.toContain('client_secret');
  });

  describe('provider errors', () => {
    it('maps access_denied to its fixed code and drops error_description', async () => {
      const { location } = await get({
        error: 'access_denied',
        error_description: 'Your account is locked. Call 555-0100 to restore it.',
        state: VALID_STATE(),
      });

      expect(location).toBe(`${FRONTEND}/settings?ms_error=access_denied`);
      expect(location).not.toContain('555');
      expect(handleCallback).not.toHaveBeenCalled();
    });

    it('maps any other provider error to provider_error and never echoes the error value', async () => {
      const { location } = await get({ error: 'Visit evil.example.com now', state: VALID_STATE() });

      expect(location).toBe(`${FRONTEND}/settings?ms_error=provider_error`);
      expect(location).not.toContain('evil');
    });
  });

  it('honours a relative returnTo from a signed state', async () => {
    const state = stateWith({ returnTo: '/settings/email' });

    const { location } = await get({ code: 'auth-code', state });

    expect(location).toBe(`${FRONTEND}/settings/email?ms_connected=1`);
  });

  it('ignores a protocol-relative returnTo (open redirect)', async () => {
    const state = stateWith({ returnTo: '//evil.example.com/steal' });

    const { location } = await get({ code: 'auth-code', state });

    expect(location).toBe(`${FRONTEND}/settings?ms_connected=1`);
    expect(location).not.toContain('evil.example.com');
  });

  describe('limit on repeated callbacks', () => {
    const PER_USER_LIMIT = 10;
    const PER_ADDRESS_LIMIT = 30;
    const randomId = (): string => String(Math.floor(Math.random() * 90000000) + 10000000);
    const randomAddress = (): string => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.7`;
    const stateFor = (userId: string): string => stateWith({ userId });

    async function callback(
      userId: string,
      remoteAddress: string,
    ): Promise<{ body: string; retryAfter: number; statusCode: number }> {
      const res = await app.inject({
        cookies: { [COOKIE]: NONCE },
        method: 'GET',
        query: { code: 'auth-code', state: stateFor(userId) },
        remoteAddress,
        url: '/auth/ms/callback',
      });
      return { body: res.body, retryAfter: Number(res.headers['retry-after']), statusCode: res.statusCode };
    }

    it('refuses one person after ten callbacks, and still serves another person', async () => {
      const userId = randomId();
      const address = randomAddress();
      for (let i = 0; i < PER_USER_LIMIT; i++) {
        expect((await callback(userId, address)).statusCode).toBe(302);
      }

      const refused = await callback(userId, address);

      expect(refused.statusCode).toBe(429);
      expect(JSON.parse(refused.body)).toEqual({ error: OAUTH_CALLBACK_LIMIT_MESSAGE });
      expect(refused.retryAfter).toBeGreaterThan(0);
      expect(handleCallback).toHaveBeenCalledTimes(PER_USER_LIMIT);

      expect((await callback(randomId(), address)).statusCode).toBe(302);
    });

    it('refuses one address after thirty callbacks, and still serves another address', async () => {
      const address = randomAddress();
      for (let i = 0; i < PER_ADDRESS_LIMIT; i++) {
        expect((await callback(randomId(), address)).statusCode).toBe(302);
      }

      const userId = randomId();
      const refused = await callback(userId, address);

      expect(refused.statusCode).toBe(429);
      expect(refused.retryAfter).toBeGreaterThan(0);
      expect(handleCallback).toHaveBeenCalledTimes(PER_ADDRESS_LIMIT);

      expect((await callback(userId, randomAddress())).statusCode).toBe(302);
    });

    it('does not count a callback whose state is forged', async () => {
      const address = randomAddress();
      for (let i = 0; i <= PER_ADDRESS_LIMIT; i++) {
        const res = await app.inject({
          method: 'GET',
          query: { code: 'auth-code', state: 'forged.state' },
          remoteAddress: address,
          url: '/auth/ms/callback',
        });
        expect(res.statusCode).toBe(302);
      }

      expect((await callback(randomId(), address)).statusCode).toBe(302);
    });
  });
});
