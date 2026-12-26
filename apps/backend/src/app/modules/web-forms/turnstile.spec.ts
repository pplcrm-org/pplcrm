import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { env } from '../../../env';
import { logger } from '../../logger';
import {
  DonationCheckError,
  SIGNUP_CHECK,
  assertTurnstilePassed,
  splitTurnstileToken,
  turnstileSiteKey,
  warnIfTurnstileIsOff,
} from './turnstile';

const VISITOR = '203.0.113.7';
const PASSED = { success: true, action: 'donation', hostname: 'acme.localhost', 'error-codes': [] };

describe('Turnstile', () => {
  const fetchMock = vi.fn();
  const original = { site: env.turnstileSiteKey, secret: env.turnstileSecretKey };
  const answer = (body: unknown, status = 200): void => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify(body), { status }));
  };

  beforeEach(() => {
    env.turnstileSiteKey = 'site-key';
    env.turnstileSecretKey = 'secret-key';
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    env.turnstileSiteKey = original.site;
    env.turnstileSecretKey = original.secret;
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('accepts a confirmed token and sends the secret, token and visitor address', async () => {
    answer(PASSED);
    await expect(assertTurnstilePassed('token', VISITOR)).resolves.toBeUndefined();

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify');
    expect(Object.fromEntries(init.body)).toEqual({ secret: 'secret-key', response: 'token', remoteip: VISITOR });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('leaves out an IPv6 address, of which only the network is known', async () => {
    answer(PASSED);
    await assertTurnstilePassed('token', '2001:db8:1:2::');
    expect(fetchMock.mock.calls[0][1].body.has('remoteip')).toBe(false);
  });

  it('refuses a missing or over-long token without calling Cloudflare', async () => {
    await expect(assertTurnstilePassed('', VISITOR)).rejects.toBeInstanceOf(DonationCheckError);
    await expect(assertTurnstilePassed('x'.repeat(2049), VISITOR)).rejects.toBeInstanceOf(DonationCheckError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['an invalid token', { success: false, 'error-codes': ['invalid-input-response'] }, 200],
    ['a used token', { success: false, 'error-codes': ['timeout-or-duplicate'] }, 200],
    ['a 4xx answer', { success: false, 'error-codes': ['bad-request'] }, 400],
    ['another action', { ...PASSED, action: 'login' }, 200],
    ['no action', { ...PASSED, action: undefined }, 200],
    ['another website', { ...PASSED, hostname: 'evil.example' }, 200],
    ['a website whose name only ends the same', { ...PASSED, hostname: 'evillocalhost' }, 200],
  ])('refuses %s', async (_name, body, status) => {
    answer(body, status);
    await expect(assertTurnstilePassed('token', VISITOR)).rejects.toBeInstanceOf(DonationCheckError);
  });

  it('refuses, and logs an error, when Cloudflare rejects the secret key', async () => {
    const error = vi.spyOn(logger, 'error').mockImplementation((): void => undefined);
    answer({ success: false, 'error-codes': ['invalid-input-secret'] });
    await expect(assertTurnstilePassed('token', VISITOR)).rejects.toBeInstanceOf(DonationCheckError);
    expect(error).toHaveBeenCalledOnce();
  });

  it.each([
    ['a network error', (): void => void fetchMock.mockRejectedValue(new TypeError('fetch failed'))],
    ['a timeout', (): void => void fetchMock.mockRejectedValue(new DOMException('timed out', 'TimeoutError'))],
    ['a 500 answer', (): void => answer({}, 500)],
    ['a 503 answer', (): void => answer({}, 503)],
    ['an internal error', (): void => answer({ success: false, 'error-codes': ['internal-error'] })],
  ])('accepts with a warning that leaves out the token on %s', async (_name, arrange) => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation((): void => undefined);
    arrange();
    await expect(assertTurnstilePassed('private-token', VISITOR)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledOnce();
    expect(JSON.stringify(warn.mock.calls)).not.toContain('private-token');
  });

  it('keeps the checks of donations and of workspace sign-up apart', async () => {
    const hostname = new URL(env.appUrl).hostname;
    answer({ ...PASSED, action: 'signup', hostname });
    await expect(assertTurnstilePassed('token', VISITOR, SIGNUP_CHECK)).resolves.toBeUndefined();

    answer({ ...PASSED, hostname });
    await expect(assertTurnstilePassed('token', VISITOR, SIGNUP_CHECK)).rejects.toThrow(/workspace was not created/);
    answer({ ...PASSED, action: 'signup', hostname: 'evil.example' });
    await expect(assertTurnstilePassed('token', VISITOR, SIGNUP_CHECK)).rejects.toThrow(/workspace was not created/);
    await expect(assertTurnstilePassed('', VISITOR, SIGNUP_CHECK)).rejects.toThrow(/was not completed/);
  });

  it("works with Cloudflare's test secret, whose answer has no action", async () => {
    env.turnstileSecretKey = '1x0000000000000000000000000000000AA';
    answer({ success: true, hostname: 'example.com', 'error-codes': [] });
    await expect(assertTurnstilePassed('XXXX.DUMMY.TOKEN.XXXX', VISITOR)).resolves.toBeUndefined();
  });

  it.each([
    [undefined, 'secret-key'],
    ['site-key', undefined],
    ['', 'secret-key'],
  ])('is off when a key is missing (%s, %s), and production says so once', async (site, secret) => {
    env.turnstileSiteKey = site;
    env.turnstileSecretKey = secret;
    expect(turnstileSiteKey()).toBeUndefined();
    await expect(assertTurnstilePassed('', VISITOR)).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();

    const warn = vi.spyOn(logger, 'warn').mockImplementation((): void => undefined);
    warnIfTurnstileIsOff();
    expect(warn).not.toHaveBeenCalled();
    vi.stubEnv('NODE_ENV', 'production');
    warnIfTurnstileIsOff();
    expect(warn).toHaveBeenCalledOnce();
  });

  it('takes the token out of the body', () => {
    expect(splitTurnstileToken({ email: 'a@example.com', 'cf-turnstile-response': ' t ' })).toEqual({
      token: 't',
      answers: { email: 'a@example.com' },
    });
    expect(splitTurnstileToken({ 'cf-turnstile-response': ['a', 'b'] })).toEqual({ token: '', answers: {} });
    expect(splitTurnstileToken('text')).toEqual({ token: '', answers: 'text' });
  });
});
