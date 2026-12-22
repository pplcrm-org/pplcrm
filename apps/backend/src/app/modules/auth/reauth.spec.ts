import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import type { KeyObject } from 'node:crypto';

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { MFA_REQUIRED_SETTING_KEY, REAUTH_FAILED_REASON } from '../../../../../../libs/common/src';
import type { ReauthProofType, ReauthPurpose } from '../../../../../../libs/common/src';
import { env } from '../../../env';
import { BaseRepository } from '../../lib/base.repo';
import { getPwnedCount } from '../../lib/hibp';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { hashPassword } from '../../lib/password-hash';
import { hashToken } from '../../lib/token-hash';
import { SettingsRouter } from '../settings/trpc.router';
import { UsersRouter } from '../users/trpc.router';
import { AuthController } from './controller';
import { storedAuthCode } from './repositories/authusers.repo';
import { AuthRouter } from './trpc.router';

/**
 * AUTH-2 and AUTH-4. Changing your own email, turning off your own two-factor or the workspace's
 * two-factor requirement, adding a passkey and scheduling deletion of the workspace each need the
 * password or a passkey in the same request.
 *
 * Calls go through the real routers with real session rows, and the passkey answers are really signed,
 * so the checks by @simplewebauthn/server run too. Only the registration of a new passkey is stubbed.
 */

vi.mock('@simplewebauthn/server', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('@simplewebauthn/server')),
  verifyRegistrationResponse: vi.fn().mockImplementation(() =>
    Promise.resolve({
      verified: true,
      registrationInfo: {
        credential: { id: `added-${randomBytes(8).toString('hex')}`, publicKey: new Uint8Array([1]), counter: 0 },
        credentialDeviceType: 'singleDevice',
        credentialBackedUp: false,
        aaguid: null,
      },
    }),
  ),
}));
vi.mock('../../lib/hibp', () => ({ getPwnedCount: vi.fn().mockResolvedValue(0) }));
vi.mock('../../lib/password-hash', async () => {
  const actual = await vi.importActual<typeof import('../../lib/password-hash')>('../../lib/password-hash');
  return { ...actual, hashPassword: vi.fn(actual.hashPassword) };
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test-only: plain inserts of fixture rows
const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

const PASSWORD = 'Correct-Horse-Battery-42!';
const NEW_PASSWORD = 'AnotherStrong1!';
const MINUTE_MS = 60 * 1000;
const LIMIT_WINDOW_MS = 15 * MINUTE_MS;
const FLAG_USER_PRESENT = 0x01;
const FLAG_USER_VERIFIED = 0x04;
const PASSWORD_PROOF: ReauthProofType = { method: 'password', password: PASSWORD };
const WRONG_PASSWORD: ReauthProofType = { method: 'password', password: 'Wrong-Horse-Battery-42!' };
const REGISTRATION_RESPONSE = {
  id: 'abc',
  rawId: 'abc',
  type: 'public-key' as const,
  response: { clientDataJSON: 'abc', attestationObject: 'abc' },
};

interface Person {
  id: string;
  email: string;
  credentialId: string;
  privateKey: KeyObject;
}

let passwordHash: string;
let tenantId: string;
let owner: Person;
let colleague: Person;

const FIRST = 'first';
const SECOND = 'second';

/** What the routers see when `person` calls from one of their signed-in browsers. */
const ctx = (person: Person, session = FIRST) =>
  ({
    auth: { tenant_id: tenantId, user_id: person.id, session_id: `${person.id}-${session}` },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the context fields these procedures read
  }) as any;
const auth = (person: Person, session?: string) => AuthRouter.createCaller(ctx(person, session));
const settings = (person: Person, session?: string) => SettingsRouter.createCaller(ctx(person, session));
const users = (person: Person) => UsersRouter.createCaller(ctx(person));

async function insertPerson(role: 'owner' | 'admin'): Promise<Person> {
  const id = rand();
  const email = `reauth-${id}@example.com`;
  const credentialId = randomBytes(16).toString('base64url');
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  await db
    .insertInto('authusers')
    .values({
      id,
      tenant_id: tenantId,
      email,
      password: passwordHash,
      first_name: 'Probe',
      last_name: role,
      role,
      verified: true,
      two_factor_enabled: true,
      createdby_id: id,
      updatedby_id: id,
    })
    .execute();
  for (const session of [FIRST, SECOND]) {
    await db
      .insertInto('sessions')
      .values({
        session_id: hashToken(`${id}-${session}`),
        user_id: id,
        tenant_id: tenantId,
        ip_address: '127.0.0.1',
        status: 'active',
        expires_at: null,
      })
      .execute();
  }
  await db
    .insertInto('passkeys')
    .values({
      user_id: id,
      tenant_id: tenantId,
      credential_id: credentialId,
      public_key: coseKey(publicKey).toString('base64url'),
      counter: 0,
      device_type: 'singleDevice',
      backed_up: false,
    })
    .execute();
  return { id, email, credentialId, privateKey };
}

/** A P-256 public key in the CBOR form a passkey is stored in. */
function coseKey(key: KeyObject): Buffer {
  const { x, y } = key.export({ format: 'jwk' });
  return Buffer.concat([
    Buffer.from('a5010203262001215820', 'hex'),
    Buffer.from(String(x), 'base64url'),
    Buffer.from('225820', 'hex'),
    Buffer.from(String(y), 'base64url'),
  ]);
}

const sha256 = (data: Buffer | string): Buffer => createHash('sha256').update(data).digest();

/** What the browser sends after the person approved `challenge` on their device. */
function signChallenge(
  person: Person,
  challenge: string,
  flags = FLAG_USER_PRESENT | FLAG_USER_VERIFIED,
): ReauthProofType {
  const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin: env.appUrl }));
  const authenticatorData = Buffer.concat([
    sha256(env.webAuthnRpId),
    Buffer.from([flags]),
    Buffer.from([0, 0, 0, 1]), // use counter
  ]);
  const signature = sign('sha256', Buffer.concat([authenticatorData, sha256(clientData)]), person.privateKey);
  return {
    method: 'passkey',
    response: {
      id: person.credentialId,
      rawId: person.credentialId,
      type: 'public-key',
      response: {
        clientDataJSON: clientData.toString('base64url'),
        authenticatorData: authenticatorData.toString('base64url'),
        signature: signature.toString('base64url'),
      },
      clientExtensionResults: {},
    },
  };
}

async function passkeyProof(person: Person, purpose: ReauthPurpose, session?: string): Promise<ReauthProofType> {
  const options = await auth(person, session).reauthPasskeyOptions({ purpose });
  return signChallenge(person, options.challenge);
}

const userRow = (person: Person) =>
  db.selectFrom('authusers').selectAll().where('id', '=', person.id).executeTakeFirstOrThrow();
const passkeyCount = async (person: Person): Promise<number> =>
  (await db.selectFrom('passkeys').select('id').where('user_id', '=', person.id).execute()).length;
const sessionCount = async (person: Person): Promise<number> =>
  (await db.selectFrom('sessions').select('id').where('user_id', '=', person.id).execute()).length;
const deletionDate = async (): Promise<Date | null> =>
  (await db.selectFrom('tenants').select('deletion_scheduled_at').where('id', '=', tenantId).executeTakeFirstOrThrow())
    .deletion_scheduled_at;

/** Refused in the way the dialog understands, and never as a 401, which would sign the person out. */
async function expectRefused(call: Promise<unknown>, message?: RegExp): Promise<void> {
  const error = await call.then(
    () => null,
    (err: unknown) => err,
  );
  expect(error).toMatchObject({ code: 'FORBIDDEN', cause: { data: { reason: REAUTH_FAILED_REASON } } });
  if (message) expect((error as Error).message).toMatch(message);
}

const workspaceMfa = async (): Promise<unknown> =>
  (
    await db
      .selectFrom('settings')
      .select('value')
      .where('tenant_id', '=', tenantId)
      .where('key', '=', MFA_REQUIRED_SETTING_KEY)
      .executeTakeFirst()
  )?.value;

interface ProtectedChange {
  purpose: ReauthPurpose;
  attempt: (person: Person, reauth?: ReauthProofType, session?: string) => Promise<unknown>;
  happened: (person: Person) => Promise<boolean>;
}

const CHANGES: ProtectedChange[] = [
  {
    purpose: 'change-email',
    attempt: (person, reauth, session) =>
      auth(person, session).update({ id: person.id, data: { email: `next-${person.id}@example.com` }, reauth }),
    happened: async (person) => (await userRow(person)).email !== person.email,
  },
  {
    purpose: 'turn-off-two-factor',
    attempt: (person, reauth, session) =>
      auth(person, session).update({ id: person.id, data: { two_factor_enabled: false }, reauth }),
    happened: async (person) => (await userRow(person)).two_factor_enabled === false,
  },
  {
    purpose: 'turn-off-workspace-two-factor',
    attempt: (person, reauth, session) =>
      settings(person, session).upsert({ entries: [{ key: MFA_REQUIRED_SETTING_KEY, value: false }], reauth }),
    happened: async () => (await workspaceMfa()) === false,
  },
  {
    purpose: 'add-passkey',
    attempt: async (person, reauth, session) => {
      await auth(person, session).passkeyRegistrationOptions({ reauth });
      await auth(person, session).verifyPasskeyRegistration({ response: REGISTRATION_RESPONSE });
    },
    happened: async (person) => (await passkeyCount(person)) > 1,
  },
  {
    purpose: 'delete-workspace',
    attempt: (person, reauth, session) => auth(person, session).scheduleTenantDeletion({ reauth }),
    happened: async () => (await deletionDate()) !== null,
  },
];

beforeAll(async () => {
  passwordHash = await hashPassword(PASSWORD);
});

beforeEach(async () => {
  vi.clearAllMocks();
  tenantId = rand();
  await db.insertInto('tenants').values({ id: tenantId, name: 'Reauth', approval_status: 'approved' }).execute();
  owner = await insertPerson('owner');
  colleague = await insertPerson('admin');
  await db
    .insertInto('settings')
    .values({
      tenant_id: tenantId,
      key: MFA_REQUIRED_SETTING_KEY,
      value: JSON.stringify(true),
      createdby_id: owner.id,
      updatedby_id: owner.id,
    })
    .execute();
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const table of [
    'settings',
    'background_jobs',
    'user_activity',
    'sessions',
    'passkeys',
    'profiles',
    'authusers',
  ]) {
    await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
  }
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
});

describe.each(CHANGES)('$purpose', ({ purpose, attempt, happened }) => {
  it('goes ahead with the right password', async () => {
    await attempt(owner, PASSWORD_PROOF);
    expect(await happened(owner)).toBe(true);
  });

  it('goes ahead with a passkey, once', async () => {
    const proof = await passkeyProof(owner, purpose);
    await attempt(owner, proof);
    expect(await happened(owner)).toBe(true);
  });

  it('is refused without a proof and with a wrong password, and the person stays signed in', async () => {
    await expectRefused(attempt(owner));
    await expectRefused(attempt(owner, WRONG_PASSWORD), /password is not correct/i);
    expect(await happened(owner)).toBe(false);
    expect(await sessionCount(owner)).toBe(2);
  });

  it('is refused with a passkey answer made for another change', async () => {
    const other = purpose === 'change-email' ? 'add-passkey' : 'change-email';
    const proof = await passkeyProof(owner, other);
    await expectRefused(attempt(owner, proof));
    // Also when a check for this change is open, so the challenge differs rather than being absent.
    await auth(owner).reauthPasskeyOptions({ purpose });
    await expectRefused(attempt(owner, proof));
    expect(await happened(owner)).toBe(false);
  });

  it('is refused with a passkey answer made in another session of the same person', async () => {
    const proof = await passkeyProof(owner, purpose, SECOND);
    await expectRefused(attempt(owner, proof, FIRST));
    expect(await happened(owner)).toBe(false);
  });

  it('is refused with a colleague’s passkey, even for the right challenge', async () => {
    const { challenge } = await auth(owner).reauthPasskeyOptions({ purpose });
    await expectRefused(attempt(owner, signChallenge(colleague, challenge)));
    expect(await happened(owner)).toBe(false);
  });
});

describe('the workspace two-factor requirement', () => {
  const save = (value: unknown) => settings(owner).upsert({ entries: [{ key: MFA_REQUIRED_SETTING_KEY, value }] });

  it('refuses every value that sign-in would read as off, also beside other settings', async () => {
    for (const value of [false, null, 'true', 0]) await expectRefused(save(value));
    await expectRefused(
      settings(owner).upsert({
        entries: [
          { key: 'organization.name', value: 'Other name' },
          { key: MFA_REQUIRED_SETTING_KEY, value: false },
        ],
      }),
    );
    expect(await workspaceMfa()).toBe(true);
  });

  it('can be turned on, and the other settings saved, without a proof', async () => {
    await settings(owner).upsert({
      entries: [{ key: MFA_REQUIRED_SETTING_KEY, value: false }],
      reauth: PASSWORD_PROOF,
    });
    await save(false);
    await save(true);
    expect(await workspaceMfa()).toBe(true);
    await settings(owner).upsert({ entries: [{ key: 'organization.name', value: 'Other name' }] });
  });

  it('limits wrong passwords', async () => {
    const attempt = (reauth: ReauthProofType) =>
      settings(owner).upsert({ entries: [{ key: MFA_REQUIRED_SETTING_KEY, value: false }], reauth });
    for (let i = 0; i < 20; i++) await attempt(WRONG_PASSWORD).catch(() => undefined);
    await expectRefused(attempt(PASSWORD_PROOF), /too many wrong passwords/i);
    expect(await workspaceMfa()).toBe(true);
  });
});

describe('the passkey check', () => {
  it('accepts an answer only once', async () => {
    const proof = await passkeyProof(owner, 'turn-off-two-factor');
    const turnOff = () => auth(owner).update({ id: owner.id, data: { two_factor_enabled: false }, reauth: proof });
    await turnOff();
    await db.updateTable('authusers').set({ two_factor_enabled: true }).where('id', '=', owner.id).execute();

    await expectRefused(turnOff(), /expired/i);
    expect((await userRow(owner)).two_factor_enabled).toBe(true);
  });

  it('cannot be retried against the same challenge after a bad answer', async () => {
    const { challenge } = await auth(owner).reauthPasskeyOptions({ purpose: 'delete-workspace' });
    await expectRefused(auth(owner).scheduleTenantDeletion({ reauth: signChallenge(colleague, challenge) }));
    await expectRefused(auth(owner).scheduleTenantDeletion({ reauth: signChallenge(owner, challenge) }), /expired/i);
  });

  it('expires after five minutes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const proof = await passkeyProof(owner, 'delete-workspace');
    vi.setSystemTime(Date.now() + 5 * MINUTE_MS + 1);
    await expectRefused(auth(owner).scheduleTenantDeletion({ reauth: proof }), /expired/i);
    expect(await deletionDate()).toBeNull();
  });

  it('needs a fingerprint, face or PIN check, not only a touch', async () => {
    const { challenge } = await auth(owner).reauthPasskeyOptions({ purpose: 'delete-workspace' });
    const proof = signChallenge(owner, challenge, FLAG_USER_PRESENT);
    await expectRefused(auth(owner).scheduleTenantDeletion({ reauth: proof }), /could not confirm that passkey/i);
  });

  it('points somebody who has no passkey to their password', async () => {
    await db.deleteFrom('passkeys').where('user_id', '=', owner.id).execute();
    await expect(auth(owner).reauthPasskeyOptions({ purpose: 'change-email' })).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
  });
});

describe('wrong passwords', () => {
  beforeEach(() => {
    // The counter is kept per fixed 15-minute window. Stay inside one for the whole test.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Math.floor(Date.now() / LIMIT_WINDOW_MS) * LIMIT_WINDOW_MS + MINUTE_MS);
  });

  it('are limited per user, apart from sign-in, and the right password is then refused too', async () => {
    const controller = new AuthController();
    // Somebody else guessing at the sign-in page does not use up the owner's own attempts.
    for (let i = 0; i < 4; i++) {
      await expect(controller.signIn({ email: owner.email, password: 'Wrong-Password-1' })).rejects.toThrow();
    }
    for (let i = 0; i < 10; i++) {
      await expectRefused(auth(owner).scheduleTenantDeletion({ reauth: WRONG_PASSWORD }), /not correct/i);
    }
    await expectRefused(auth(owner).scheduleTenantDeletion({ reauth: PASSWORD_PROOF }), /too many/i);
    expect(await deletionDate()).toBeNull();
    // Still signed in, and a colleague is not affected.
    expect(await sessionCount(owner)).toBe(2);
    await auth(colleague).update({ id: colleague.id, data: { two_factor_enabled: false }, reauth: PASSWORD_PROOF });

    vi.setSystemTime(Date.now() + LIMIT_WINDOW_MS);
    await auth(owner).scheduleTenantDeletion({ reauth: PASSWORD_PROOF });
    expect(await deletionDate()).not.toBeNull();
  });

  it('sent at the same moment do not get past the limit', async () => {
    const results = await Promise.all(
      Array.from({ length: 15 }, () =>
        auth(owner)
          .scheduleTenantDeletion({ reauth: WRONG_PASSWORD })
          .catch((err: Error) => err.message),
      ),
    );
    expect(results.filter((message) => /not correct/i.test(String(message)))).toHaveLength(10);
    expect(results.filter((message) => /too many/i.test(String(message)))).toHaveLength(5);
  });

  it('are forgotten after a right one', async () => {
    for (let round = 0; round < 2; round++) {
      for (let i = 0; i < 6; i++)
        await expectRefused(auth(owner).passkeyRegistrationOptions({ reauth: WRONG_PASSWORD }));
      await auth(owner).passkeyRegistrationOptions({ reauth: PASSWORD_PROOF });
    }
  });
});

describe('ways around the check', () => {
  it('the second procedure that saves a user asks as well', async () => {
    const email = `next-${owner.id}@example.com`;
    await expectRefused(users(owner).updateUserProfile({ id: owner.id, data: { email } }));
    await expectRefused(users(owner).updateUserProfile({ id: owner.id, data: { two_factor_enabled: false } }));
    expect(await userRow(owner)).toMatchObject({ email: owner.email, two_factor_enabled: true });

    await users(owner).updateUserProfile({ id: owner.id, data: { email }, reauth: PASSWORD_PROOF });
    expect((await userRow(owner)).email).toBe(email);
  });

  it('your own id written with leading zeros is still your own account', async () => {
    const id = `00${owner.id}`;
    await expectRefused(auth(owner).update({ id, data: { email: `next-${owner.id}@example.com` } }));
    await expect(auth(owner).update({ id, data: { role: 'admin' } })).rejects.toMatchObject({
      message: 'You cannot change your own role.',
    });
  });

  it('a passkey cannot be registered without the step that asks for the proof, nor from another session', async () => {
    const register = (session: string) =>
      auth(owner, session).verifyPasskeyRegistration({ response: REGISTRATION_RESPONSE });
    await expect(register(FIRST)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await auth(owner, SECOND).passkeyRegistrationOptions({ reauth: PASSWORD_PROOF });
    await expect(register(FIRST)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(await passkeyCount(owner)).toBe(1);
    await register(SECOND);
    await expect(register(SECOND)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(await passkeyCount(owner)).toBe(2);
  });

  it('one proof does not cover two changes in one request', async () => {
    const data = { email: `next-${owner.id}@example.com`, two_factor_enabled: false };
    await expect(auth(owner).update({ id: owner.id, data, reauth: PASSWORD_PROOF })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    expect(await userRow(owner)).toMatchObject({ email: owner.email, two_factor_enabled: true });
  });

  it('a proof does not let anybody change somebody else’s email or two-factor, or an admin delete the workspace', async () => {
    const reauth = PASSWORD_PROOF;
    const save = (data: { email?: string; two_factor_enabled?: boolean }) =>
      auth(colleague).update({ id: owner.id, data, reauth });
    await expect(save({ email: 'other@example.com' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(save({ two_factor_enabled: false })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(auth(colleague).scheduleTenantDeletion({ reauth })).rejects.toMatchObject({
      message: 'Only the workspace owner can delete this workspace.',
    });
    expect(await userRow(owner)).toMatchObject({ email: owner.email, two_factor_enabled: true });
  });
});

describe('changes that need no proof', () => {
  it('a name, the same email again, and turning two-factor on', async () => {
    await db.updateTable('authusers').set({ two_factor_enabled: false }).where('id', '=', owner.id).execute();
    await auth(owner).update({
      id: owner.id,
      data: { first_name: 'Renamed', email: owner.email.toUpperCase(), two_factor_enabled: true },
    });
    expect(await userRow(owner)).toMatchObject({ first_name: 'Renamed', email: owner.email, two_factor_enabled: true });
  });
});

describe('password reset', () => {
  const CODE = 'reset-code';
  const controller = new AuthController();
  let code: string;

  beforeEach(async () => {
    vi.spyOn(BaseRepository.prototype, 'nowTime').mockImplementation(
      // The code's age is measured on the database clock; pin it so a time-zone difference cannot skew it.
      () => Promise.resolve({ rows: [{ now: new Date() }] }) as never,
    );
    code = `${CODE}-${owner.id}`;
    await db
      .updateTable('authusers')
      .set({ password_reset_code: storedAuthCode(code, 'password-reset'), password_reset_code_created_at: new Date() })
      .where('id', '=', owner.id)
      .execute();
  });

  it('removes the passkeys and sessions of that person only, and says so in the email', async () => {
    const mail = vi.spyOn(TransactionalEmailService.prototype, 'enqueueMail').mockResolvedValue(undefined);
    await controller.resetPassword(NEW_PASSWORD, code);

    expect([await passkeyCount(owner), await sessionCount(owner)]).toEqual([0, 0]);
    expect([await passkeyCount(colleague), await sessionCount(colleague)]).toEqual([1, 2]);
    expect(mail).toHaveBeenCalledTimes(1);
    const [message] = mail.mock.calls[0] ?? [];
    for (const body of [message?.text, message?.html])
      expect(String(body)).toContain('passkeys saved on your account were removed');
  });

  it('does not mention passkeys to somebody who had none', async () => {
    await db.deleteFrom('passkeys').where('user_id', '=', owner.id).execute();
    const mail = vi.spyOn(TransactionalEmailService.prototype, 'enqueueMail').mockResolvedValue(undefined);
    await controller.resetPassword(NEW_PASSWORD, code);
    expect(JSON.stringify(mail.mock.calls)).not.toContain('passkey');
  });

  it('keeps the passkeys when the new password is refused', async () => {
    await expect(controller.resetPassword('password123', code)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(await passkeyCount(owner)).toBe(1);
  });

  it('checks the code before the breach lookup and the password hash (AUTH-4)', async () => {
    await expect(controller.resetPassword(NEW_PASSWORD, 'unknown')).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
    await db
      .updateTable('authusers')
      .set({ password_reset_code_created_at: new Date(Date.now() - 16 * MINUTE_MS) })
      .where('id', '=', owner.id)
      .execute();
    await expect(controller.resetPassword(NEW_PASSWORD, code)).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });

    expect(getPwnedCount).not.toHaveBeenCalled();
    expect(hashPassword).not.toHaveBeenCalled();
    expect(await passkeyCount(owner)).toBe(1);
  });
});
