import { createHmac } from 'crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { env } from '../../env';
import type { FastifyReply, FastifyRequest } from 'fastify';

import {
  OAUTH_NONCE_COOKIE,
  decodeOAuthState,
  encodeOAuthState,
  providerErrorCode,
  startOAuthState,
  verifyOAuthNonce,
} from './oauth-state';

/**
 * The OAuth `state` parameter is the only thing binding a mailbox-connect
 * callback to a specific (userId, tenantId, campaignId). If a forged state were
 * accepted, an attacker could have a victim's mailbox tokens stored under the
 * attacker's tenant. These tests pin the four ways a state must be refused:
 * bad signature, expired, malformed, and signed with the wrong secret.
 */

/** Sign a payload the way the module does, so tests can build states the verifier accepts. */
function signWithRealSecret(data: string): string {
  return createHmac('sha256', env.sharedSecret).update(data).digest('base64url');
}

/** Build a state string whose signature is valid but whose body is arbitrary. */
function stateWithBody(body: unknown): string {
  const data = Buffer.from(JSON.stringify(body)).toString('base64url');
  return `${data}.${signWithRealSecret(data)}`;
}

const PAYLOAD = {
  userId: '10000001',
  tenantId: '20000002',
  campaignId: '30000003',
  returnTo: '/settings/email',
  nonce: 'nonce-abc123',
};

describe('oauth-state', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.doUnmock('../../env');
    vi.resetModules();
  });

  describe('round trip', () => {
    it('decodes back to the exact payload it encoded', () => {
      const decoded = decodeOAuthState(encodeOAuthState(PAYLOAD));
      expect(decoded).toEqual(PAYLOAD);
    });

    it('omits returnTo when none was supplied', () => {
      const decoded = decodeOAuthState(encodeOAuthState({ userId: '1', tenantId: '2', campaignId: '3', nonce: 'n' }));
      expect(decoded).toEqual({ userId: '1', tenantId: '2', campaignId: '3', returnTo: undefined, nonce: 'n' });
    });

    it('produces a two-part `<data>.<signature>` string', () => {
      const state = encodeOAuthState(PAYLOAD);
      expect(state.split('.')).toHaveLength(2);
    });
  });

  describe('tamper detection', () => {
    it('rejects a state whose signature was altered', () => {
      const state = encodeOAuthState(PAYLOAD);
      const dot = state.lastIndexOf('.');
      const sig = state.slice(dot + 1);
      // Flip one character of the signature, keeping the length identical so the
      // comparison reaches timingSafeEqual rather than the length short-circuit.
      const flipped = (sig[0] === 'A' ? 'B' : 'A') + sig.slice(1);
      expect(decodeOAuthState(`${state.slice(0, dot)}.${flipped}`)).toBeNull();
    });

    it('rejects a signature of the wrong length', () => {
      const state = encodeOAuthState(PAYLOAD);
      const dot = state.lastIndexOf('.');
      expect(decodeOAuthState(`${state.slice(0, dot)}.short`)).toBeNull();
    });

    it('rejects a payload swapped to another tenant while keeping the old signature', () => {
      const state = encodeOAuthState(PAYLOAD);
      const sig = state.slice(state.lastIndexOf('.') + 1);
      const attackerBody = Buffer.from(JSON.stringify({ ...PAYLOAD, tenantId: '99999999', iat: Date.now() })).toString(
        'base64url',
      );
      expect(decodeOAuthState(`${attackerBody}.${sig}`)).toBeNull();
    });

    it('rejects a state signed with a different shared secret', async () => {
      vi.resetModules();
      vi.doMock('../../env', () => ({ env: { sharedSecret: 'a-completely-different-shared-secret' } }));
      const foreign = await import('./oauth-state');

      const forged = foreign.encodeOAuthState(PAYLOAD);

      // Verified by the module loaded with the real secret.
      expect(decodeOAuthState(forged)).toBeNull();
      // Sanity check: the forged state is well-formed under its own secret.
      expect(foreign.decodeOAuthState(forged)).toEqual(PAYLOAD);
    });
  });

  describe('TTL', () => {
    it('accepts a state just inside the 10 minute window', () => {
      const state = encodeOAuthState(PAYLOAD);
      vi.useFakeTimers();
      vi.setSystemTime(new Date(Date.now() + 9 * 60 * 1000));
      expect(decodeOAuthState(state)).toEqual(PAYLOAD);
    });

    it('rejects a state older than 10 minutes', () => {
      const state = encodeOAuthState(PAYLOAD);
      vi.useFakeTimers();
      vi.setSystemTime(new Date(Date.now() + 11 * 60 * 1000));
      expect(decodeOAuthState(state)).toBeNull();
    });
  });

  describe('malformed input', () => {
    const badInputs: Array<[string, string | undefined | null]> = [
      ['undefined', undefined],
      ['null', null],
      ['empty string', ''],
      ['no separator', 'abcdefg'],
      ['leading dot only', '.signature'],
      ['empty signature', 'YWJj.'],
      ['dot alone', '.'],
    ];

    for (const [label, input] of badInputs) {
      it(`rejects ${label} without throwing`, () => {
        expect(() => decodeOAuthState(input)).not.toThrow();
        expect(decodeOAuthState(input)).toBeNull();
      });
    }

    it('rejects a correctly signed body that is not JSON', () => {
      const data = Buffer.from('this is not json').toString('base64url');
      expect(decodeOAuthState(`${data}.${signWithRealSecret(data)}`)).toBeNull();
    });

    it('rejects a correctly signed body with no iat', () => {
      expect(stateWithBody({ ...PAYLOAD })).toBeTruthy();
      expect(decodeOAuthState(stateWithBody({ ...PAYLOAD }))).toBeNull();
    });

    it('rejects a correctly signed body whose iat is not a number', () => {
      expect(decodeOAuthState(stateWithBody({ ...PAYLOAD, iat: String(Date.now()) }))).toBeNull();
    });

    it('rejects a correctly signed body that is JSON null', () => {
      expect(decodeOAuthState(stateWithBody(null))).toBeNull();
    });

    for (const missing of ['userId', 'tenantId', 'campaignId', 'nonce'] as const) {
      it(`rejects a correctly signed body missing ${missing}`, () => {
        const body: Record<string, unknown> = { ...PAYLOAD, iat: Date.now() };
        delete body[missing];
        expect(decodeOAuthState(stateWithBody(body))).toBeNull();
      });
    }
  });

  describe('binding to the browser that started the flow', () => {
    const CALLBACK = 'https://api.example.test/auth/google/callback';

    interface CookieCall {
      name: string;
      value?: string;
      options: Record<string, unknown>;
    }

    function fakeReply(): { calls: { set: CookieCall[]; clear: CookieCall[] }; reply: FastifyReply } {
      const calls = { set: [] as CookieCall[], clear: [] as CookieCall[] };
      const reply = {
        setCookie: (name: string, value: string, options: Record<string, unknown>) => {
          calls.set.push({ name, value, options });
          return reply;
        },
        clearCookie: (name: string, options: Record<string, unknown>) => {
          calls.clear.push({ name, options });
          return reply;
        },
      };
      return { calls, reply: reply as unknown as FastifyReply };
    }

    const fakeRequest = (cookies: Record<string, string>): FastifyRequest => ({ cookies }) as unknown as FastifyRequest;

    const BASE = { userId: '1', tenantId: '2', campaignId: '3' };

    it('sets an HttpOnly, Lax nonce cookie scoped to the callback path and puts the same nonce in the state', () => {
      const { calls, reply } = fakeReply();
      const state = startOAuthState(reply, 'google', CALLBACK, BASE);

      expect(calls.set).toHaveLength(1);
      const [set] = calls.set;
      if (!set) throw new Error('no cookie was set');
      expect(set.name).toBe(OAUTH_NONCE_COOKIE.google);
      expect(set.options).toMatchObject({
        httpOnly: true,
        sameSite: 'lax',
        secure: true,
        path: '/auth/google/callback',
      });
      expect(set.options['domain']).toBeUndefined();
      expect(decodeOAuthState(state)?.nonce).toBe(set.value);
      expect((set.value ?? '').length).toBeGreaterThanOrEqual(32);
    });

    it('does not mark the cookie Secure on a plain-http callback (local dev)', () => {
      const { calls, reply } = fakeReply();
      startOAuthState(reply, 'ms', 'http://localhost:3000/auth/ms/callback', BASE);
      expect(calls.set[0]?.name).toBe(OAUTH_NONCE_COOKIE.ms);
      expect(calls.set[0]?.options).toMatchObject({ secure: false, path: '/auth/ms/callback' });
    });

    it('gives each consent link a different nonce', () => {
      const a = decodeOAuthState(startOAuthState(fakeReply().reply, 'google', CALLBACK, BASE));
      const b = decodeOAuthState(startOAuthState(fakeReply().reply, 'google', CALLBACK, BASE));
      expect(a?.nonce).not.toBe(b?.nonce);
    });

    it('accepts the state only from the browser holding the matching cookie, and clears the cookie', () => {
      const start = fakeReply();
      const state = decodeOAuthState(startOAuthState(start.reply, 'google', CALLBACK, BASE));
      if (!state) throw new Error('state did not decode');
      const nonce = start.calls.set[0]?.value ?? '';

      const ok = fakeReply();
      expect(
        verifyOAuthNonce(fakeRequest({ [OAUTH_NONCE_COOKIE.google]: nonce }), ok.reply, 'google', CALLBACK, state),
      ).toBe(true);
      expect(ok.calls.clear).toEqual([
        expect.objectContaining({
          name: OAUTH_NONCE_COOKIE.google,
          options: expect.objectContaining({ path: '/auth/google/callback' }),
        }),
      ]);
    });

    it("refuses a missing cookie, a different nonce, and the other provider's cookie", () => {
      const start = fakeReply();
      const state = decodeOAuthState(startOAuthState(start.reply, 'google', CALLBACK, BASE));
      if (!state) throw new Error('state did not decode');
      const nonce = start.calls.set[0]?.value ?? '';

      const check = (cookies: Record<string, string>): boolean => {
        const r = fakeReply();
        const result = verifyOAuthNonce(fakeRequest(cookies), r.reply, 'google', CALLBACK, state);
        expect(r.calls.clear).toHaveLength(1);
        return result;
      };

      expect(check({})).toBe(false);
      expect(check({ [OAUTH_NONCE_COOKIE.google]: `${nonce.slice(0, -1)}x` })).toBe(false);
      expect(check({ [OAUTH_NONCE_COOKIE.google]: 'short' })).toBe(false);
      expect(check({ [OAUTH_NONCE_COOKIE.ms]: nonce })).toBe(false);
    });
  });

  describe('providerErrorCode', () => {
    it('keeps access_denied and reduces everything else to provider_error', () => {
      expect(providerErrorCode('access_denied')).toBe('access_denied');
      expect(providerErrorCode('server_error')).toBe('provider_error');
      expect(providerErrorCode('<script>alert(1)</script>')).toBe('provider_error');
    });
  });
});
