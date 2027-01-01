import type { Selectable, Transaction } from 'kysely';

import type { FormerWorkspaceAddress } from '../../../../../../../libs/common/src';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { BaseRepository } from '../../../lib/base.repo';

type TenantRow = Selectable<Models['tenants']>;

/** The sending-phone columns the settings page shows. */
export type TenantPhoneStatusRow = Pick<
  TenantRow,
  'sending_phone' | 'sending_phone_verified_at' | 'pending_phone' | 'subscription_plan'
>;

/** A phone verification that is in progress: the number, the hashed code, its expiry and the failed attempts. */
export type TenantPendingPhoneVerificationRow = Pick<
  TenantRow,
  'pending_phone' | 'phone_verification_code_hash' | 'phone_verification_expires_at' | 'phone_verification_attempts'
>;

/**
 * What the settings module reads from and writes to the workspace's own row in `tenants`. Every
 * query names the workspace by `tenants.id`, which is the workspace id.
 */
export class SettingsTenantRepo extends BaseRepository<'tenants'> {
  constructor() {
    super('tenants');
  }

  public findIdentity(tenantId: string): Promise<Pick<TenantRow, 'slug' | 'name'> | undefined> {
    return this.db.selectFrom('tenants').select(['slug', 'name']).where('id', '=', tenantId).executeTakeFirst();
  }

  /** The workspace's address and the ones it used before. */
  public findAddress(
    tenantId: string,
    trx?: Transaction<Models>,
  ): Promise<Pick<TenantRow, 'slug' | 'former_slugs'> | undefined> {
    return (trx ?? this.db)
      .selectFrom('tenants')
      .select(['slug', 'former_slugs'])
      .where('id', '=', tenantId)
      .executeTakeFirst();
  }

  public async setAddress(
    input: { tenant_id: string; slug: string; former: FormerWorkspaceAddress[] },
    trx: Transaction<Models>,
  ): Promise<void> {
    await trx
      .updateTable('tenants')
      .set({ slug: input.slug, former_slugs: JSON.stringify(input.former) })
      .where('id', '=', input.tenant_id)
      .execute();
  }

  public findPhoneStatus(tenantId: string): Promise<TenantPhoneStatusRow | undefined> {
    return this.db
      .selectFrom('tenants')
      .select(['sending_phone', 'sending_phone_verified_at', 'pending_phone', 'subscription_plan'])
      .where('id', '=', tenantId)
      .executeTakeFirst();
  }

  /** Stores the number being verified and the hash of the code sent to it, and resets the failed attempts. */
  public async startPhoneVerification(
    input: { tenant_id: string; phone: string; code_hash: string; expires_at: Date },
    trx: Transaction<Models>,
  ): Promise<void> {
    await trx
      .updateTable('tenants')
      .set({
        pending_phone: input.phone,
        phone_verification_code_hash: input.code_hash,
        phone_verification_expires_at: input.expires_at,
        phone_verification_attempts: 0,
      })
      .where('id', '=', input.tenant_id)
      .execute();
  }

  public findPendingPhoneVerification(tenantId: string): Promise<TenantPendingPhoneVerificationRow | undefined> {
    return this.db
      .selectFrom('tenants')
      .select([
        'pending_phone',
        'phone_verification_code_hash',
        'phone_verification_expires_at',
        'phone_verification_attempts',
      ])
      .where('id', '=', tenantId)
      .executeTakeFirst();
  }

  /** Counts one more incorrect code against the verification in progress. */
  public async incrementPhoneVerificationAttempts(tenantId: string): Promise<void> {
    await this.db
      .updateTable('tenants')
      .set((eb) => ({ phone_verification_attempts: eb('phone_verification_attempts', '+', 1) }))
      .where('id', '=', tenantId)
      .execute();
  }

  /** Records `phone` as the verified sending number and clears the verification in progress. */
  public async markPhoneVerified(tenantId: string, phone: string, verifiedAt: Date): Promise<void> {
    await this.db
      .updateTable('tenants')
      .set({
        sending_phone: phone,
        sending_phone_verified_at: verifiedAt,
        pending_phone: null,
        phone_verification_code_hash: null,
        phone_verification_expires_at: null,
        phone_verification_attempts: 0,
      })
      .where('id', '=', tenantId)
      .execute();
  }

  public findAdminId(tenantId: string): Promise<Pick<TenantRow, 'admin_id'> | undefined> {
    return this.db.selectFrom('tenants').select('admin_id').where('id', '=', tenantId).executeTakeFirst();
  }

  public findSubscriptionPlan(tenantId: string): Promise<Pick<TenantRow, 'subscription_plan'> | undefined> {
    return this.db.selectFrom('tenants').select(['subscription_plan']).where('id', '=', tenantId).executeTakeFirst();
  }
}
