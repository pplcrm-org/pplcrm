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
import { encodeOAuthState } from '../../lib/oauth-state';
import { runAcrossTenants } from '../../lib/tenant-context';
import msSyncCallbackRoute from './ms-callback.route';
import { MsOAuthService } from './ms-oauth.service';
import { trackRequestScope } from '../../lib/request-scope';

/**
 * The callback is the point where a mailbox gets bound to an account. What is pinned here:
 *  - a missing or forged `state` never reaches MsOAuthService.handleCallback, so an attacker
 *    cannot have a victim's mailbox stored under their own tenant;
 *  - an internal failure redirects with a fixed code, never with the raw error text.
 */

const FRONTEND = env.apiUrl.replace(':3000', ':4200');

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  trackRequestScope(app);
  await app.register(msSyncCallbackRoute, { prefix: '/auth/ms' });
  return app;
}

describe('microsoft OAuth callback route', () => {
  let app: FastifyInstance;
  let handleCallback: ReturnType<typeof vi.spyOn>;

  const VALID_STATE = (): string =>
    encodeOAuthState({ campaignId: '30000003', tenantId: '20000002', userId: '10000001' });

  beforeEach(async () => {
    app = await buildApp();
    // The counters are kept in the database, so an earlier run must not count against this one.
    await runAcrossTenants(() =>
      BaseRepository.dbInstance.deleteFrom('rate_limits').where('key', 'like', 'oauth-callback:ms:%').execute(),
    );
    handleCallback = vi
      .spyOn(MsOAuthService.prototype, 'handleCallback')
      .mockResolvedValue(undefined) as unknown as ReturnType<typeof vi.spyOn>;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await app.close();
  });

  async function get(query: Record<string, string>): Promise<{ location: string; statusCode: number }> {
    const res = await app.inject({ method: 'GET', query, url: '/auth/ms/callback' });
    return { location: String(res.headers['location'] ?? ''), statusCode: res.statusCode };
  }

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

  it('does not reflect internal error text when the token exchange fails', async () => {
    handleCallback.mockRejectedValue(new Error('client_secret aBc123 rejected by login.microsoftonline.com'));

    const { location } = await get({ code: 'auth-code', state: VALID_STATE() });

    expect(location).toBe(`${FRONTEND}/settings?ms_error=connection_failed`);
    expect(location).not.toContain('aBc123');
    expect(location).not.toContain('client_secret');
  });

  it('ignores a protocol-relative returnTo (open redirect)', async () => {
    const state = encodeOAuthState({
      campaignId: '30000003',
      returnTo: '//evil.example.com/steal',
      tenantId: '20000002',
      userId: '10000001',
    });

    const { location } = await get({ code: 'auth-code', state });

    expect(location).toBe(`${FRONTEND}/settings?ms_connected=1`);
    expect(location).not.toContain('evil.example.com');
  });

  describe('limit on repeated callbacks', () => {
    const PER_USER_LIMIT = 10;
    const PER_ADDRESS_LIMIT = 30;
    const randomId = (): string => String(Math.floor(Math.random() * 90000000) + 10000000);
    const randomAddress = (): string => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.7`;
    const stateFor = (userId: string): string =>
      encodeOAuthState({ campaignId: '30000003', tenantId: '20000002', userId });

    async function callback(
      userId: string,
      remoteAddress: string,
    ): Promise<{ body: string; retryAfter: number; statusCode: number }> {
      const res = await app.inject({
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
