import type { Insertable, Selectable } from 'kysely';

import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { BaseRepository } from '../../../lib/base.repo';

type PasskeyRow = Selectable<Models['passkeys']>;
type AuthUserRow = Selectable<Models['authusers']>;

/** The columns of a passkey shown in the user's own list of passkeys. */
export type PasskeyListRow = Pick<
  PasskeyRow,
  'id' | 'friendly_name' | 'device_type' | 'backed_up' | 'aaguid' | 'transports' | 'created_at'
>;

/** The account columns the passkey sign-in reads before it issues a session. */
export type PasskeySignInUser = Pick<
  AuthUserRow,
  | 'id'
  | 'email'
  | 'first_name'
  | 'last_name'
  | 'tenant_id'
  | 'role'
  | 'verified'
  | 'deletion_scheduled_at'
  | 'deactivated_at'
>;

/**
 * Every query of the passkey flows (`PasskeyController`): the `passkeys` table, and the account
 * lookups those flows make in `authusers`.
 */
export class PasskeysRepo extends BaseRepository<'passkeys'> {
  constructor() {
    super('passkeys');
  }

  /** The account with this (already normalised) email, in whichever workspace it is. Runs before sign-in. */
  public findUserByEmail(email: string): Promise<Pick<AuthUserRow, 'id' | 'tenant_id'> | undefined> {
    return this.db.selectFrom('authusers').select(['id', 'tenant_id']).where('email', '=', email).executeTakeFirst();
  }

  /** How many passkeys an account found by {@link findUserByEmail} has. */
  public countForUser(input: {
    user_id: string;
    tenant_id: AuthUserRow['tenant_id'];
  }): Promise<{ count: string } | undefined> {
    return this.db
      .selectFrom('passkeys')
      .select(this.db.fn.countAll<string>().as('count'))
      .where('user_id', '=', input.user_id)
      .where('tenant_id', '=', input.tenant_id)
      .executeTakeFirst();
  }

  /** Deletes one of the user's own passkeys. Returns how many rows were deleted (0 or 1). */
  public async deleteOwnPasskey(input: { id: string; user_id: string; tenant_id: string }): Promise<bigint> {
    const result = await this.db
      .deleteFrom('passkeys')
      .where('id', '=', input.id)
      .where('user_id', '=', input.user_id)
      .where('tenant_id', '=', input.tenant_id)
      .executeTakeFirst();
    return result.numDeletedRows;
  }

  /** The name and email shown by the browser when the user adds a passkey. */
  public findUserForRegistration(input: {
    user_id: string;
    tenant_id: string;
  }): Promise<Pick<AuthUserRow, 'id' | 'email' | 'first_name' | 'last_name'> | undefined> {
    return this.db
      .selectFrom('authusers')
      .select(['id', 'email', 'first_name', 'last_name'])
      .where('id', '=', input.user_id)
      .where('tenant_id', '=', input.tenant_id)
      .executeTakeFirst();
  }

  /** The credentials the user already has, so the browser does not register one twice. */
  public findCredentialsForUser(input: {
    user_id: string;
    tenant_id: string;
  }): Promise<Pick<PasskeyRow, 'credential_id' | 'transports'>[]> {
    return this.db
      .selectFrom('passkeys')
      .select(['credential_id', 'transports'])
      .where('user_id', '=', input.user_id)
      .where('tenant_id', '=', input.tenant_id)
      .execute();
  }

  public listForUser(input: { user_id: string; tenant_id: string }): Promise<PasskeyListRow[]> {
    return this.db
      .selectFrom('passkeys')
      .select(['id', 'friendly_name', 'device_type', 'backed_up', 'aaguid', 'transports', 'created_at'])
      .where('user_id', '=', input.user_id)
      .where('tenant_id', '=', input.tenant_id)
      .orderBy('created_at', 'asc')
      .execute();
  }

  /** Renames one of the user's own passkeys. Returns how many rows were updated (0 or 1). */
  public async renameOwnPasskey(input: {
    id: string;
    user_id: string;
    tenant_id: string;
    friendly_name: string;
  }): Promise<bigint> {
    const result = await this.db
      .updateTable('passkeys')
      .set({ friendly_name: input.friendly_name })
      .where('id', '=', input.id)
      .where('user_id', '=', input.user_id)
      .where('tenant_id', '=', input.tenant_id)
      .executeTakeFirst();
    return result.numUpdatedRows;
  }

  /** The passkey with this credential id, in whichever workspace it is. Runs during sign-in. */
  public findByCredentialId(credentialId: string): Promise<PasskeyRow | undefined> {
    // NOTE: unscoped by design — credential_id lookup happens before tenant is known; passkey row carries tenant_id for post-auth scoping
    // eslint-disable-next-line local/no-unscoped-db-query
    return this.db.selectFrom('passkeys').selectAll().where('credential_id', '=', credentialId).executeTakeFirst();
  }

  /** The account a passkey belongs to, read during sign-in after the passkey itself was checked. */
  /** Signing in cancels a scheduled deletion of the account, as the deletion email promises. */
  public async cancelScheduledDeletion(input: { user_id: string; tenant_id: string }): Promise<void> {
    await this.db
      .updateTable('authusers')
      .set({ deletion_scheduled_at: null })
      .where('id', '=', input.user_id)
      .where('tenant_id', '=', input.tenant_id)
      .execute();
  }

  public findSignInUserById(userId: string): Promise<PasskeySignInUser | undefined> {
    return this.db
      .selectFrom('authusers')
      .select([
        'id',
        'email',
        'first_name',
        'last_name',
        'tenant_id',
        'role',
        'verified',
        'deletion_scheduled_at',
        'deactivated_at',
      ])
      .where('id', '=', userId)
      .executeTakeFirst();
  }

  /** The workspace of the signed-in user. Throws when the account no longer exists. */
  public getUserTenantOrThrow(input: { user_id: string; tenant_id: string }): Promise<Pick<AuthUserRow, 'tenant_id'>> {
    return this.db
      .selectFrom('authusers')
      .select('tenant_id')
      .where('id', '=', input.user_id)
      .where('tenant_id', '=', input.tenant_id)
      .executeTakeFirstOrThrow();
  }

  public async insertPasskey(row: Insertable<Models['passkeys']>): Promise<void> {
    await this.db.insertInto('passkeys').values(row).execute();
  }
}
