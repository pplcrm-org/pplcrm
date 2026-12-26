import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'kysely';

import type { AuthenticationResponseJSON } from '@simplewebauthn/server';

import type { IAuthKeyPayload } from '../../../../../../libs/common/src';
import { AuthController } from './controller';
import { BaseRepository } from '../../lib/base.repo';
import { PasskeyController } from './passkey.controller';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { hashPassword } from '../../lib/password-hash';
import { hashToken } from '../../lib/token-hash';
import { storeChallenge } from '../../lib/webauthn-challenges';

/**
 * D4:7, S8:OPS-9, the other half (the job's own half is in deletions.restored-account.spec.ts). When the
 * daily job has just erased an account, a sign-in that read it a moment earlier must not say that it was
 * restored, and must not open a session for the erased row.
 */

vi.mock('@simplewebauthn/server', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('@simplewebauthn/server')),
  verifyAuthenticationResponse: vi.fn().mockResolvedValue({ verified: true, authenticationInfo: { newCounter: 1 } }),
}));

/** Not due yet, so that the deletion job another spec file runs leaves this file's account alone. */
const DAY_MS = 24 * 60 * 60 * 1000;
const OTP = '123456';
const PASSWORD = 'Correct-Horse-Battery-42!';
const rand = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);

describe('restoring an account whose deletion is scheduled', () => {
  const db = (BaseRepository as any)._db;
  let tenantId: string;
  let userId: string;
  let ownerId: string;
  let email: string;

  const authOf = (user_id: string, role: string) =>
    ({ user_id, tenant_id: tenantId, session_id: 's', role, name: 'X' }) as unknown as IAuthKeyPayload;
  const user = () => db.selectFrom('authusers').selectAll().where('id', '=', userId).executeTakeFirstOrThrow();
  const sessions = async (): Promise<number> =>
    (await db.selectFrom('sessions').select('id').where('user_id', '=', userId).execute()).length;

  beforeEach(async () => {
    [tenantId, userId, ownerId] = [rand(), rand(), rand()];
    email = `restore-${userId}@example.com`;
    await db.insertInto('tenants').values({ id: tenantId, name: 'Restore', approval_status: 'approved' }).execute();
    const base = {
      tenant_id: tenantId,
      password: await hashPassword(PASSWORD),
      first_name: 'Rae',
      last_name: 'Turning',
      verified: true,
      createdby_id: ownerId,
      updatedby_id: ownerId,
    };
    await db
      .insertInto('authusers')
      .values([
        { ...base, id: ownerId, email: `owner-${ownerId}@example.com`, role: 'owner' },
        { ...base, id: userId, email, role: 'user', deletion_scheduled_at: new Date(Date.now() + DAY_MS) },
      ])
      .execute();
    vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined);
    vi.spyOn(TransactionalEmailService.prototype, 'enqueueMail').mockResolvedValue(undefined);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const table of ['user_activity', 'sessions', 'passkeys', 'authusers'] as const) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  /** Starts `restore`, and erases the account as the daily job does once `restore` has read the row. */
  async function eraseDuring<T>(restore: () => Promise<T>): Promise<PromiseSettledResult<T>> {
    const trx = await db.startTransaction().execute();
    await trx.selectFrom('authusers').select('id').where('id', '=', userId).forUpdate().execute();
    const running = Promise.allSettled([restore()]);
    await vi.waitFor(
      async () => {
        const waiting = await sql<{ n: number }>`
          SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
            AND query ILIKE '%update "authusers"%'`.execute(db);
        expect(waiting.rows[0]?.n).toBeGreaterThan(0);
      },
      { timeout: 10_000, interval: 50 },
    );
    await trx
      .updateTable('authusers')
      .set({ email: `deleted-${userId}@deleted.invalid`, deletion_scheduled_at: null, deactivated_at: new Date() })
      .set({ deleted_at: new Date() })
      .where('id', '=', userId)
      .execute();
    await trx.commit().execute();
    return (await running)[0];
  }

  async function expectNothingRestored(result: PromiseSettledResult<unknown>): Promise<void> {
    expect(result.status).toBe('rejected');
    expect(TransactionalEmailService.prototype.sendMail).not.toHaveBeenCalled();
    expect(TransactionalEmailService.prototype.enqueueMail).not.toHaveBeenCalled();
    expect(await sessions()).toBe(0);
    expect((await user()).deactivated_at).not.toBeNull();
  }

  const signIn = () => new AuthController().signIn({ email, password: PASSWORD } as any, '127.0.0.1', 'Vitest');

  it('signing in restores the account and says so', async () => {
    await signIn();
    expect((await user()).deletion_scheduled_at).toBeNull();
    expect(TransactionalEmailService.prototype.enqueueMail).toHaveBeenCalledWith(
      expect.objectContaining({ to: email, subject: "Your pplCRM account won't be deleted" }),
      expect.anything(), // the transaction that restores the account
    );
    expect(await sessions()).toBe(1);
  });

  // G1-8: the email was sent before the session was made, so without mail nobody could sign in.
  it('signing in works while no mail can be sent', async () => {
    vi.mocked(TransactionalEmailService.prototype.sendMail).mockRejectedValue(new Error('mail service is down'));
    await signIn();
    expect((await user()).deletion_scheduled_at).toBeNull();
    expect(await sessions()).toBe(1);
  });

  it('password sign-in: an account erased meanwhile is not restored', async () => {
    await expectNothingRestored(await eraseDuring(signIn));
  });

  it('two-factor sign-in: an account erased meanwhile is not restored', async () => {
    await db
      .updateTable('authusers')
      .set({ two_factor_code: hashToken(OTP), two_factor_expires_at: new Date(Date.now() + 300_000) })
      .where('id', '=', userId)
      .execute();
    await expectNothingRestored(await eraseDuring(() => new AuthController().verify2FA(email, OTP)));
  });

  it('passkey sign-in: an account erased meanwhile gets no session', async () => {
    const credential_id = `cred-${userId}`;
    await db
      .insertInto('passkeys')
      .values({
        user_id: userId,
        tenant_id: tenantId,
        credential_id,
        public_key: Buffer.from('not-a-real-key').toString('base64url'),
        counter: 0,
        device_type: 'singleDevice',
        backed_up: false,
      })
      .execute();
    storeChallenge(`auth:nonce-${userId}`, 'challenge');
    const assertion = {
      id: credential_id,
      rawId: credential_id,
      response: { authenticatorData: 'x', clientDataJSON: 'x', signature: 'x' },
      clientExtensionResults: {},
      type: 'public-key',
    } as AuthenticationResponseJSON;
    await expectNothingRestored(
      await eraseDuring(() => new PasskeyController().verifyAuthentication(assertion, `nonce-${userId}`)),
    );
  });

  it('cancelling the deletion: an account erased meanwhile is not reported as restored', async () => {
    await expectNothingRestored(
      await eraseDuring(() => new AuthController().cancelAccountDeletion(authOf(userId, 'user'))),
    );
  });

  it('an admin reactivating it: an account erased meanwhile stays erased', async () => {
    await expectNothingRestored(
      await eraseDuring(() => new AuthController().adminReactivateUser(authOf(ownerId, 'owner'), userId)),
    );
  });
});
