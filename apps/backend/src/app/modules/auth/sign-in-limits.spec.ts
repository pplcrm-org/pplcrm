import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BadRequestError, UnauthorizedError } from '../../errors/app-errors';
import { BaseRepository } from '../../lib/base.repo';
import { AuthController } from './controller';
import { PasskeyController } from './passkey.controller';
import { AuthRouter } from './trpc.router';

/**
 * The limits on signing in from one address (G1-5). Colleagues in one office share an address, so an
 * accepted sign-in must not use up the allowance of the next person. The controllers are replaced:
 * only the router and the real limiter are examined.
 */
const TOKENS = { auth_token: 'a', refresh_token: 'r', refresh_expires_at: null };
const LIMIT = { signIn: 10, verify2FA: 5, passkey: 10 };

describe('sign-in limits per address', () => {
  let ip: string;

  beforeEach(() => {
    const part = (): number => Math.floor(Math.random() * 65536);
    ip = `2001:db8::${part().toString(16)}:${part().toString(16)}:${part().toString(16)}`;
    // Midway in a 15-minute window, so that no test runs over the end of one.
    const window = 15 * 60 * 1000;
    vi.useFakeTimers({ toFake: ['Date'], now: Math.floor(Date.now() / window) * window + window / 2 });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const caller = () =>
    AuthRouter.createCaller({
      req: { ip, headers: {}, cookies: {} },
      res: { setCookie: vi.fn(), clearCookie: vi.fn() },
    } as any);

  /** Every call from an address of its own. */
  let addresses = 0;
  const otherAddress = () =>
    AuthRouter.createCaller({
      req: { ip: `${ip}:${(addresses += 1).toString(16)}`, headers: {}, cookies: {} },
      res: { setCookie: vi.fn(), clearCookie: vi.fn() },
    } as any);

  const answer = (call: Promise<unknown>): Promise<string> =>
    call.then(
      () => 'ok',
      (err: { code?: unknown }) => String(err.code),
    );

  const signIn = (person: number | string, password = 'right-password') =>
    answer(caller().signIn({ email: `person-${person}@example.com`, password }));
  const code = (person: number | string, digits = '123456') =>
    answer(caller().verify2FA({ email: `person-${person}@example.com`, code: digits }));
  const passkey = (nonce: string) =>
    answer(
      caller().verifyPasskeyAuthentication({
        nonce,
        response: {
          id: 'Y3JlZA',
          rawId: 'Y3JlZA',
          type: 'public-key',
          response: { clientDataJSON: 'eA', authenticatorData: 'eA', signature: 'eA' },
          clientExtensionResults: {},
        },
      }),
    );

  async function each(count: number, call: (i: number) => Promise<string>): Promise<string[]> {
    const answers: string[] = [];
    for (let i = 1; i <= count; i++) answers.push(await call(i));
    return answers;
  }
  const times = (count: number, value: string): string[] => Array<string>(count).fill(value);

  /** The right password, code or passkey is accepted, everything else refused. */
  function acceptOnlyRight(): void {
    vi.spyOn(AuthController.prototype, 'signIn').mockImplementation(({ password }) =>
      password === 'right-password' ? Promise.resolve(TOKENS) : Promise.reject(new UnauthorizedError()),
    );
    vi.spyOn(AuthController.prototype, 'verify2FA').mockImplementation((_email, digits) =>
      digits === '123456'
        ? Promise.resolve(TOKENS)
        : Promise.reject(new BadRequestError('That code is not correct. Check it and try again.')),
    );
    vi.spyOn(PasskeyController.prototype, 'verifyAuthentication').mockImplementation((_response, nonce) =>
      nonce === 'right' ? Promise.resolve(TOKENS) : Promise.reject(new UnauthorizedError()),
    );
  }

  it('lets more colleagues than the limit sign in, whichever way they do it', async () => {
    acceptOnlyRight();
    expect(await each(LIMIT.signIn + 5, (i) => signIn(i))).toEqual(times(LIMIT.signIn + 5, 'ok'));
    expect(await each(LIMIT.verify2FA + 5, (i) => code(i))).toEqual(times(LIMIT.verify2FA + 5, 'ok'));
    expect(await each(LIMIT.passkey + 5, () => passkey('right'))).toEqual(times(LIMIT.passkey + 5, 'ok'));
  });

  it('a correct password that still needs a code does not use up the allowance either', async () => {
    vi.spyOn(AuthController.prototype, 'signIn').mockResolvedValue({ requires2FA: true, email: 'x@example.com' });
    expect(await each(LIMIT.signIn + 1, (i) => signIn(i))).toEqual(times(LIMIT.signIn + 1, 'ok'));
  });

  it.each([
    ['wrong passwords', LIMIT.signIn, 'UNAUTHORIZED', (i: number) => signIn(`guess-${i}`, 'wrong-password'), signIn],
    ['wrong codes', LIMIT.verify2FA, 'BAD_REQUEST', (i: number) => code(`guess-${i}`, '000000'), code],
    ['refused passkeys', LIMIT.passkey, 'UNAUTHORIZED', () => passkey('wrong'), () => passkey('right')],
  ])('still limits %s, with accepted sign-ins between them', async (_what, limit, refused, wrong, right) => {
    acceptOnlyRight();
    for (let i = 1; i < limit; i++) {
      expect(await wrong(i)).toBe(refused);
      expect(await right(`between-${i}`)).toBe('ok');
    }
    expect(await wrong(limit)).toBe(refused);
    expect(await wrong(limit + 1)).toBe('TOO_MANY_REQUESTS');
    expect(await right('late')).toBe('TOO_MANY_REQUESTS');
  });

  // Each of these is open to anybody: it sends mail, guesses a code, or says whether an address is known.
  const email = (person: number | string): string => `asker-${ip.replaceAll(':', '')}-${person}@example.com`;
  it.each([
    ['new passwords set with a link', 5, () => answer(caller().resetPassword({ code: 'x', password: 'y' })), null],
    [
      'password reset mails',
      3,
      (i: number | string) => answer(caller().sendPasswordResetEmail({ email: email(i) })),
      () => answer(otherAddress().sendPasswordResetEmail({ email: email('same') })),
    ],
    ['confirmed addresses', 10, () => answer(caller().verifyEmail({ code: 'x' })), null],
    [
      'confirmation mails',
      5,
      (i: number | string) => answer(caller().resendVerificationEmail({ email: email(i) })),
      () => answer(otherAddress().resendVerificationEmail({ email: email('same') })),
    ],
    ['passkey sign-ins started', 30, () => answer(caller().passkeyAuthenticationOptions()), null],
    ['email addresses looked up', 20, (i: number | string) => answer(caller().checkEmail({ email: email(i) })), null],
  ])('limits %s from one address', async (_what, limit, ask, aboutOnePerson) => {
    vi.spyOn(AuthController.prototype, 'resetPassword').mockResolvedValue({} as never);
    vi.spyOn(AuthController.prototype, 'sendPasswordResetEmail').mockResolvedValue({} as never);
    vi.spyOn(AuthController.prototype, 'verifyEmail').mockResolvedValue({} as never);
    vi.spyOn(AuthController.prototype, 'resendVerificationEmail').mockResolvedValue({} as never);
    vi.spyOn(PasskeyController.prototype, 'getAuthenticationOptions').mockResolvedValue({} as never);
    vi.spyOn(PasskeyController.prototype, 'checkEmailPasskeys').mockResolvedValue({} as never);

    expect(await each(limit + 1, ask)).toEqual([...times(limit, 'ok'), 'TOO_MANY_REQUESTS']);
    // Changing the address the requests come from does not help against one person.
    if (aboutOnePerson) {
      expect(await each(limit + 1, aboutOnePerson)).toEqual([...times(limit, 'ok'), 'TOO_MANY_REQUESTS']);
    }
  });

  it('limits how often one email address is looked up, from any number of addresses', async () => {
    vi.spyOn(PasskeyController.prototype, 'checkEmailPasskeys').mockResolvedValue({} as never);
    const lookUp = () => answer(otherAddress().checkEmail({ email: email('same') }));
    expect(await each(11, lookUp)).toEqual([...times(10, 'ok'), 'TOO_MANY_REQUESTS']);
  });

  it('counts attempts sent at the same moment before any password is checked', async () => {
    let checked = 0;
    vi.spyOn(AuthController.prototype, 'signIn').mockImplementation(async () => {
      checked++;
      await new Promise((resolve) => setTimeout(resolve, 50));
      throw new UnauthorizedError();
    });
    const answers = await Promise.all(Array.from({ length: 40 }, (_, i) => signIn(i, 'wrong-password')));
    expect(checked).toBe(LIMIT.signIn);
    expect(answers.filter((a) => a === 'TOO_MANY_REQUESTS')).toHaveLength(40 - LIMIT.signIn);
  });

  it('limits how often one account can sign in from one address, also with the right password', async () => {
    acceptOnlyRight();
    expect(await each(LIMIT.signIn, () => signIn('same'))).toEqual(times(LIMIT.signIn, 'ok'));
    expect(await answer(caller().signIn({ email: 'Person-Same@example.com', password: 'right-password' }))).toBe(
      'TOO_MANY_REQUESTS',
    );
    expect(await signIn('other')).toBe('ok');
  });

  it('one person who keeps trying after being refused does not use up the allowance of colleagues', async () => {
    acceptOnlyRight();
    await each(3 * LIMIT.signIn, () => signIn('same'));
    expect(await each(LIMIT.signIn, (i) => signIn(i))).toEqual(times(LIMIT.signIn, 'ok'));
  });

  // Each stored count is a database row, so refused guesses at ever new accounts must not add any.
  it.each([
    ['one after the other', (call: (i: number) => Promise<string>) => each(30, call)],
    [
      'at the same moment',
      (call: (i: number) => Promise<string>) => Promise.all(Array.from({ length: 30 }, (_, i) => call(i))),
    ],
  ])('stores nothing for attempts refused by the address limit, sent %s', async (_how, send) => {
    acceptOnlyRight();
    await send((i) => signIn(`guess-${i}`, 'wrong-password'));
    const stored = await BaseRepository.dbInstance
      .selectFrom('rate_limits')
      .select('key')
      .where('key', 'like', `${ip}:signIn:%`)
      .execute();
    expect(stored).toHaveLength(LIMIT.signIn);
  });
});
