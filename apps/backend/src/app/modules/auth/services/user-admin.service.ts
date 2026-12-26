import { randomBytes } from 'crypto';
import { sql } from 'kysely';
import type { Transaction } from 'kysely';
import {
  DEFAULT_AUTH_ROLE,
  MAX_PAGE_SIZE,
  effectiveAuthRole,
  isAuthRole,
  isEmailChangePending,
  isPrivilegedRole,
} from '../../../../../../../libs/common/src';
import type { IAuthKeyPayload, InviteAuthUserType, getAllOptionsType } from '../../../../../../../libs/common/src';
import type { AuthUsersType, Models, OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';
import { signedFileDownloadUrl } from '../../../lib/signed-download';
import { env } from '../../../../env';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  InternalError,
  NotFoundError,
  UnauthorizedError,
} from '../../../errors/app-errors';
import { html } from '../../../lib/html-escape';
import { getPlanLimits } from '../../billing/usage-limits';
import { hashPassword } from '../../../lib/password-hash';
import { tombstoneAuthUser } from '../../../lib/tombstone-user';
import { logger } from '../../../logger';
import { DEMO_MODE_INVITES_BLOCKED_MESSAGE, assertNotDemoMode } from '../../demo/demo-guard';
import { RESET_EFFECT_NOTE } from '../auth-constants';
import { AuthServiceBase } from './auth-service-base';

/** Administering the workspace's users: invitations, deactivation, deletion, the users list. */
export class AuthUserAdminService extends AuthServiceBase {
  /**
   * Admin deactivation: sets `deactivated_at` (indefinite, blocks sign-in, revokes sessions).
   * Deliberately NOT `deletion_scheduled_at` — that column hard-deletes via the deletion worker
   * and is auto-cleared when the user signs back in.
   */
  public async adminDeactivateUser(auth: IAuthKeyPayload, userId: string) {
    const callerRole = auth.role;
    if (callerRole !== 'admin' && callerRole !== 'owner') {
      throw new ForbiddenError('Only admins and owners can deactivate users.');
    }

    const targetId = String(userId);
    if (targetId === auth.user_id) {
      throw new BadRequestError('You cannot deactivate yourself.');
    }

    const repo = this.getRepo();
    const user = await repo.getOneBy('id', { tenant_id: auth.tenant_id, value: targetId });
    if (!user) throw new NotFoundError('We couldn’t find that user. They may have been deleted.');
    const authUser = user as AuthUsersType;

    if (callerRole === 'admin' && effectiveAuthRole(authUser) === 'owner') {
      throw new ForbiddenError('Admins cannot deactivate owner accounts.');
    }
    if (authUser.deactivated_at) {
      throw new BadRequestError('This account is already deactivated.');
    }

    const deactivatedAt = new Date();
    await repo.transaction().execute(async (trx) => {
      await this.lockForStaffChange(auth, authUser, trx);

      await trx
        .updateTable('authusers')
        .set({ deactivated_at: deactivatedAt, updated_at: deactivatedAt, updatedby_id: auth.user_id })
        .where('id', '=', targetId)
        .where('tenant_id', '=', auth.tenant_id)
        .execute();

      // Deactivation takes effect immediately, not at next token expiry.
      await this.sessions.deleteByUserId(targetId, auth.tenant_id, trx);

      if (effectiveAuthRole(authUser) === 'owner') {
        await this.ensureAtLeastOneOwner(auth.tenant_id, trx, targetId);
      }

      await this.userActivity.log(
        {
          tenant_id: auth.tenant_id,
          user_id: auth.user_id,
          activity: 'update',
          entity: 'authusers',
          entity_id: targetId,
          quantity: 1,
          metadata: {
            id: targetId,
            entity_label: `${authUser.first_name} ${authUser.last_name || ''}`.trim(),
            changes: { deactivated_at: { from: null, to: deactivatedAt.toISOString() } },
          },
        },
        trx,
      );
    });

    return { success: true, deactivated_at: deactivatedAt };
  }

  /** Reverses admin deactivation; also clears a self-scheduled deletion so there is one way back. */
  public async adminReactivateUser(auth: IAuthKeyPayload, userId: string) {
    const callerRole = auth.role;
    if (callerRole !== 'admin' && callerRole !== 'owner') {
      throw new ForbiddenError('Only admins and owners can reactivate users.');
    }

    const targetId = String(userId);
    const repo = this.getRepo();
    const user = await repo.getOneBy('id', { tenant_id: auth.tenant_id, value: targetId });
    if (!user) throw new NotFoundError('We couldn’t find that user. They may have been deleted.');
    const authUser = user as AuthUsersType;

    // A tombstoned row is not an account — its identity is gone; clearing deactivated_at would
    // resurrect a credential-less shell. The grid hides tombstones, so guard the endpoint too.
    if (authUser.deleted_at) throw new NotFoundError('We couldn’t find that user. They may have been deleted.');
    if (callerRole === 'admin' && effectiveAuthRole(authUser) === 'owner') {
      throw new ForbiddenError('Admins cannot reactivate owner accounts.');
    }
    if (!authUser.deactivated_at && !authUser.deletion_scheduled_at) {
      throw new BadRequestError('This account is already active.');
    }
    // A deactivated account holds no seat, so bringing it back takes one, like an invitation.
    await this.assertSeatAvailable(auth.tenant_id, 'reactivating this one');

    await repo.transaction().execute(async (trx) => {
      const reactivated = await trx
        .updateTable('authusers')
        .set({ deactivated_at: null, deletion_scheduled_at: null, updated_at: new Date(), updatedby_id: auth.user_id })
        .where('id', '=', targetId)
        .where('tenant_id', '=', auth.tenant_id)
        // The daily job can erase the account after it was read above.
        .where('deleted_at', 'is', null)
        .executeTakeFirst();
      if (Number(reactivated.numUpdatedRows) === 0)
        throw new NotFoundError('We couldn’t find that user. They may have been deleted.');

      await this.userActivity.log(
        {
          tenant_id: auth.tenant_id,
          user_id: auth.user_id,
          activity: 'update',
          entity: 'authusers',
          entity_id: targetId,
          quantity: 1,
          metadata: {
            id: targetId,
            entity_label: `${authUser.first_name} ${authUser.last_name || ''}`.trim(),
            changes: {
              deactivated_at: { from: authUser.deactivated_at ?? null, to: null },
              ...(authUser.deletion_scheduled_at
                ? { deletion_scheduled_at: { from: authUser.deletion_scheduled_at, to: null } }
                : {}),
            },
          },
        },
        trx,
      );
    });

    return { success: true };
  }

  /** Re-sends the invitation email to a user who hasn't activated yet, with a fresh temp password + code. */
  public async adminResendInvite(auth: IAuthKeyPayload, userId: string) {
    // Same capability as inviteUser — locked during the demo (see demo-guard).
    await assertNotDemoMode(this.getRepo().db, auth.tenant_id, DEMO_MODE_INVITES_BLOCKED_MESSAGE);
    const callerRole = auth.role;
    if (callerRole !== 'admin' && callerRole !== 'owner') {
      throw new ForbiddenError('Only admins and owners can resend invitations.');
    }

    const repo = this.getRepo();
    const user = await repo.getOneBy('id', { tenant_id: auth.tenant_id, value: String(userId) });
    if (!user) throw new NotFoundError('We couldn’t find that user. They may have been deleted.');
    const authUser = user as AuthUsersType;

    if (callerRole === 'admin' && effectiveAuthRole(authUser) === 'owner') {
      throw new ForbiddenError('Admins cannot resend invitations for owners.');
    }
    if (authUser.verified) {
      throw new BadRequestError('This user has already activated their account.');
    }
    // Unverified, but not an invitation: a new one would replace the password they use now.
    if (isEmailChangePending(authUser)) {
      throw new BadRequestError(
        'This user already has an account and has changed their email address. Ask them to open the link we sent to the new address, or to undo the change on their Profile page.',
      );
    }
    if (authUser.deactivated_at) {
      throw new BadRequestError('This account is deactivated. Reactivate it before resending the invitation.');
    }

    const tempPassword = this.generateTempPassword();
    const password = await hashPassword(tempPassword);

    await repo.transaction().execute(async (trx) => {
      // The old temp password stops working; the emailed activation link carries a fresh code.
      await trx
        .updateTable('authusers')
        .set({ password, updated_at: new Date(), updatedby_id: auth.user_id })
        .where('id', '=', String(authUser.id))
        .where('tenant_id', '=', auth.tenant_id)
        .execute();

      // An invitation is activated by setting a password, so its code is a password-reset code.
      const codeObj = await repo.addPasswordResetCode(authUser.id, 'password-reset', trx);
      await this.enqueueInviteEmail(trx, {
        to: authUser.email,
        tenantId: auth.tenant_id,
        firstName: authUser.first_name ?? '',
        inviterName: auth.name,
        tempPassword,
        code: codeObj?.password_reset_code,
      });

      await this.userActivity.log(
        {
          tenant_id: auth.tenant_id,
          user_id: auth.user_id,
          activity: 'update',
          entity: 'authusers',
          entity_id: String(authUser.id),
          quantity: 1,
          metadata: {
            id: String(authUser.id),
            entity_label: `${authUser.first_name} ${authUser.last_name || ''}`.trim(),
            action: 'resend_invite',
          },
        },
        trx,
      );
    });

    return { success: true };
  }

  public async adminTriggerPasswordReset(auth: IAuthKeyPayload, userId: string) {
    const callerRole = auth.role;
    if (callerRole === 'user') {
      throw new ForbiddenError('You do not have permission to trigger password resets.');
    }

    const user = await this.getRepo().getOneBy('id', { tenant_id: auth.tenant_id, value: userId });
    if (!user) throw new NotFoundError('We couldn’t find that user. They may have been deleted.');
    const authUser = user as AuthUsersType;

    if (callerRole === 'admin' && effectiveAuthRole(authUser) === 'owner') {
      throw new ForbiddenError('Admins cannot trigger password resets for owners.');
    }
    if (authUser.deactivated_at != null) {
      throw new BadRequestError('This user is deactivated. Reactivate them before you send a password reset.');
    }

    return await this.getRepo()
      .transaction()
      .execute(async (trx) => {
        const codeObj = await this.getRepo().addPasswordResetCode(authUser.id, 'password-reset', trx);
        const code = codeObj?.password_reset_code;

        await this.mailService.enqueueMail(
          {
            to: authUser.email,
            tenant_id: auth.tenant_id,
            subject: 'Reset your pplCRM password',
            text: `Hi ${authUser.first_name},\n\nAn administrator has requested a password reset for your pplCRM account.\n\nReset your password using this link:\n${env.appUrl}/new-password?code=${code}\n\n${RESET_EFFECT_NOTE}\n\nThis link is valid for 15 minutes.`,
            html: html`<h2>Reset your password</h2>
              <p>Hi ${authUser.first_name},</p>
              <p>
                An administrator has requested a password reset for your pplCRM account. Click the button below to
                choose a new password:
              </p>
              <div class="btn-container">
                <a href="${env.appUrl}/new-password?code=${code}" class="btn">Reset password</a>
              </div>
              <p>${RESET_EFFECT_NOTE}</p>
              <p class="warning">For security, this reset link is single-use and expires in 15 minutes.</p>`,
          },
          trx,
        );

        return { success: true };
      });
  }

  public async deleteUser(auth: IAuthKeyPayload, userId: string) {
    const callerRole = auth.role;
    if (callerRole !== 'admin' && callerRole !== 'owner') {
      throw new ForbiddenError('Only admins and owners can delete users.');
    }

    const userIdToDelete = String(userId);
    if (userIdToDelete === auth.user_id) {
      throw new BadRequestError('You cannot delete yourself.');
    }

    const repo = this.getRepo();
    const user = await repo.getOneBy('id', { tenant_id: auth.tenant_id, value: userIdToDelete });
    if (!user) throw new NotFoundError('We couldn’t find that user. They may have been deleted.');
    const authUser = user as AuthUsersType;
    if (authUser.deleted_at) throw new NotFoundError('We couldn’t find that user. They may have been deleted.');

    if (callerRole === 'admin' && effectiveAuthRole(authUser) === 'owner') {
      throw new ForbiddenError('Admins cannot delete owner accounts.');
    }

    let tombstonedAvatarKey: string | null = null;
    const result = await repo.transaction().execute(async (trx) => {
      await this.lockForStaffChange(auth, authUser, trx);

      // Tombstone, not hard delete: ~61 NO ACTION FKs (createdby_id etc.) reference authusers,
      // so a DELETE 23503s for any user who ever authored content — which reached the admin as a
      // generic 500. The identity (email, name, credentials, avatar, sessions, passkeys) is
      // scrubbed/removed; their contributions stay with the workspace as "Deleted user". Same
      // semantics as self-service scheduled deletion. entity_label below was captured from
      // authUser BEFORE the scrub.
      tombstonedAvatarKey = await tombstoneAuthUser(trx, {
        tenantId: auth.tenant_id,
        userId: userIdToDelete,
        updatedbyId: auth.user_id,
      });

      await this.ensureAtLeastOneOwner(auth.tenant_id, trx, userIdToDelete);

      await this.userActivity.log(
        {
          tenant_id: auth.tenant_id,
          user_id: auth.user_id,
          activity: 'delete',
          entity: 'authusers',
          entity_id: userIdToDelete,
          quantity: 1,
          metadata: {
            id: userIdToDelete,
            entity_label: `${authUser.first_name} ${authUser.last_name || ''}`.trim(),
          },
        },
        trx,
      );

      return { success: true };
    });

    // After commit, never before: a blob deleted inside the transaction would be gone even if the
    // transaction then rolled back and its `files` row came back.
    if (tombstonedAvatarKey) {
      try {
        await this.storage.delete(tombstonedAvatarKey);
      } catch (err) {
        logger.error({ err, storageKey: tombstonedAvatarKey }, 'Failed to delete avatar blob for a deleted user');
      }
    }

    return result;
  }

  /**
   * Call this first in a transaction that takes away an account or changes a role. It locks the
   * workspace, so such changes happen one after the other, and then reads both accounts again: two
   * owners who remove each other at the same moment must not both succeed, and an admin must not remove
   * somebody who became an owner after the caller checked `target`.
   *
   * The workspace row is locked before any user row, everywhere. NO KEY UPDATE, because inserts of rows
   * that refer to the workspace must not wait for it.
   */
  public async lockForStaffChange(
    auth: IAuthKeyPayload,
    target: AuthUsersType,
    trx: Transaction<Models>,
  ): Promise<void> {
    await trx.selectFrom('tenants').select('id').where('id', '=', auth.tenant_id).forNoKeyUpdate().execute();

    const targetId = String(target.id);
    const accounts = await trx
      .selectFrom('authusers')
      .select(['id', 'role', 'previous_role', 'deactivated_at', 'deleted_at'])
      .where('tenant_id', '=', auth.tenant_id)
      .where('id', 'in', [auth.user_id, targetId])
      .execute();
    const caller = accounts.find(
      (row) => String(row.id) === auth.user_id && row.deactivated_at == null && row.deleted_at == null,
    );
    // The sessions of such an account are gone too, so the caller really is signed out.
    if (!caller) throw new UnauthorizedError();
    if (!isPrivilegedRole(caller.role) || (auth.role === 'owner' && caller.role !== 'owner')) {
      throw new ForbiddenError('Your own role has just changed. Reload the page and try again.');
    }

    const now = accounts.find((row) => String(row.id) === targetId);
    const unchanged =
      now != null &&
      (now.role ?? null) === (target.role ?? null) &&
      (now.previous_role ?? null) === (target.previous_role ?? null) &&
      (now.deactivated_at == null) === (target.deactivated_at == null) &&
      (now.deleted_at == null) === (target.deleted_at == null);
    if (!unchanged) {
      throw new ConflictError('Somebody else has just changed this account. Reload the page and try again.');
    }
  }

  /**
   * Leaves the workspace with an owner who can sign in: promotes somebody when there is none, and
   * refuses the change when nobody can be promoted. Call `lockForStaffChange` first, or lock the
   * workspace row another way.
   */
  public async ensureAtLeastOneOwner(tenantId: string, trx: Transaction<Models>, excludeUserId?: string) {
    const activeOwners = await trx
      .selectFrom('authusers')
      .select(['id'])
      .where('tenant_id', '=', tenantId)
      .where((eb) =>
        eb.or([eb('role', '=', 'owner'), eb.and([eb('role', '=', 'viewer'), eb('previous_role', '=', 'owner')])]),
      )
      .where('deletion_scheduled_at', 'is', null)
      .where('deactivated_at', 'is', null)
      .where('deleted_at', 'is', null)
      .execute();

    if (activeOwners.length > 0) {
      return;
    }

    // Promote somebody who has confirmed their email address, an admin before anybody else, and then
    // the account that has existed longest. Never a tombstoned (deleted) row.
    let query = trx
      .selectFrom('authusers')
      .select(['id'])
      .where('tenant_id', '=', tenantId)
      .where('deletion_scheduled_at', 'is', null)
      .where('deactivated_at', 'is', null)
      .where('deleted_at', 'is', null);

    if (excludeUserId) {
      query = query.where('id', '!=', excludeUserId);
    }

    const successor = await query
      .orderBy(sql`verified is true`, 'desc')
      .orderBy(sql`role is not distinct from 'admin'`, 'desc')
      .orderBy('created_at', 'asc')
      .executeTakeFirst();

    if (successor) {
      await trx.updateTable('authusers').set({ role: 'owner' }).where('id', '=', successor.id).execute();
    } else {
      throw new BadRequestError('A workspace needs at least one owner. Make someone else an owner first.');
    }
  }

  public async getAllUsers(auth: IAuthKeyPayload, options?: getAllOptionsType) {
    const sanitizedOptions = options ? ({ ...options, columns: undefined } as typeof options) : undefined;
    const result = await this.getRepo().getAllWithCounts({
      tenant_id: auth.tenant_id,
      options: sanitizedOptions as never,
    });
    return {
      rows: result.rows.map((row) => ({
        ...this.sanitizeUser(row),
        avatar_url: row['avatar_file_id'] ? signedFileDownloadUrl(String(row['avatar_file_id']), auth.tenant_id) : null,
      })),
      count: result.count,
    };
  }

  /** Refuses when every staff seat of the plan is taken. `action` ends the sentence shown to the user. */
  private async assertSeatAvailable(tenantId: string, action: string): Promise<void> {
    const tenant = await this.getRepo()
      .db.selectFrom('tenants')
      .select(['subscription_plan', 'subscription_quantity'])
      .where('id', '=', tenantId)
      .executeTakeFirst();
    const seatLimit = getPlanLimits(tenant?.subscription_plan ?? null, tenant?.subscription_quantity ?? 1).seats;
    if (!Number.isFinite(seatLimit)) return;

    const seatRow = await this.getRepo()
      .db.selectFrom('authusers')
      .select((eb) => eb.fn.countAll().as('cnt'))
      .where('tenant_id', '=', tenantId)
      .where('deletion_scheduled_at', 'is', null)
      .where('deactivated_at', 'is', null)
      .executeTakeFirst();
    if (Number(seatRow?.cnt ?? 0) >= seatLimit) {
      throw new ForbiddenError(
        `Your plan includes ${seatLimit} staff seat${seatLimit === 1 ? '' : 's'}, all of which are in use. ` +
          `Upgrade your plan or deactivate a user before ${action}.`,
      );
    }
  }

  /** Seat usage for the invite/users UI: plan name, seat limit, and seats consumed (invited counts too). */
  public async getSeatUsage(auth: IAuthKeyPayload) {
    const db = this.getRepo().db;

    const tenant = await db
      .selectFrom('tenants')
      .select(['subscription_plan', 'subscription_quantity'])
      .where('id', '=', auth.tenant_id)
      .executeTakeFirst();
    if (!tenant) throw new NotFoundError('We couldn’t find this workspace.');

    const plan = (tenant.subscription_plan as string | null) || 'free';
    const limits = getPlanLimits(plan, tenant.subscription_quantity ?? 1);

    // Matches the billing usage check: every non-deactivated login (including pending invites) holds a seat.
    const seatRow = await db
      .selectFrom('authusers')
      .select((eb) => eb.fn.countAll().as('cnt'))
      .where('tenant_id', '=', auth.tenant_id)
      .where('deletion_scheduled_at', 'is', null)
      .where('deactivated_at', 'is', null)
      .where('deleted_at', 'is', null)
      .executeTakeFirst();

    return { plan, seatLimit: limits.seats, seatsUsed: Number(seatRow?.cnt ?? 0) };
  }

  /**
   * A whole user record, which holds the mobile number, the previous email address and the notification
   * settings: for admins, owners and the user themselves. Everyone else has `getUsersList`.
   */
  public async getUserById(auth: IAuthKeyPayload, id: string) {
    if (!isPrivilegedRole(auth.role) && String(auth.user_id) !== String(id)) {
      throw new ForbiddenError('You do not have permission to view this user.');
    }

    const record = await this.getRepo().getOneBy('id', { tenant_id: auth.tenant_id, value: id });
    if (!record) throw new NotFoundError('We couldn’t find that user. They may have been deleted.');
    const authUser = record as AuthUsersType;
    const profile = (await this.profiles.getOneByAuthId(String(authUser.id))) as Models['profiles'] | undefined;
    const stats = await this.buildUserStats(auth, String(authUser.id));
    const last_active_at = await this.getRepo().getLastActiveAt({ tenant_id: auth.tenant_id, user_id: String(id) });
    const sanitized = this.sanitizeUser({ ...authUser, profile, last_active_at });
    const avatar_url = profile?.['avatar_file_id']
      ? signedFileDownloadUrl(String(profile['avatar_file_id']), auth.tenant_id)
      : null;
    return { ...sanitized, avatar_url, stats };
  }

  /** Every user, for the pickers and filters. They do not page, so the grid's default limit of 50 is not used. */
  public async getUsersList(auth: IAuthKeyPayload) {
    const result = await this.getRepo().getAllWithCounts({
      tenant_id: auth.tenant_id,
      options: { limit: MAX_PAGE_SIZE },
    });
    return result.rows.map((row) => ({
      ...this.sanitizeUser(row),
      // All staff can read this list. A colleague's waiting email change is shown on the Users pages only.
      previous_email: null,
      previous_role: null,
      avatar_url: row['avatar_file_id'] ? signedFileDownloadUrl(String(row['avatar_file_id']), auth.tenant_id) : null,
    }));
  }

  public async inviteUser(auth: IAuthKeyPayload, input: InviteAuthUserType) {
    // Demo teammates are seeded; real invites unlock with a plan (see demo-guard).
    await assertNotDemoMode(this.getRepo().db, auth.tenant_id, DEMO_MODE_INVITES_BLOCKED_MESSAGE);
    const callerRole = auth.role;
    // Deny by default: only admins and owners invite. Testing for `=== 'user'` let a
    // null-role account through, which is more access than an Editor has.
    if (!isPrivilegedRole(callerRole)) {
      throw new ForbiddenError('You do not have permission to invite users.');
    }
    if (callerRole === 'admin' && input.role === 'owner') {
      throw new ForbiddenError('Admins cannot invite users with the Owner role.');
    }

    const email = input.email.toLowerCase();
    await this.verifyUserDoesNotExist(email);

    // Seat cap: enforce the plan's staff-seat allowance up front. Every non-deactivated login,
    // including still-pending invites, holds a seat (matches getSeatUsage and the billing usage
    // check), so a full workspace must free or buy a seat before adding another — otherwise the
    // limit is only ever measured after the fact by the async usage job.
    await this.assertSeatAvailable(auth.tenant_id, 'inviting another');

    // Fall back to the tenant's configured default invite role when the caller didn't specify
    // one, and to the least-privileged working role when the tenant has not configured one.
    // A null role must never reach the database — see DEFAULT_AUTH_ROLE.
    let role: string = input.role ?? '';
    if (!role) {
      const defaultRole = await this.getTenantSetting(auth.tenant_id, 'access.default_role');
      // Only honour a recognised role; an unknown setting value would land a role that
      // no permission check accounts for.
      if (isAuthRole(defaultRole?.toString().trim())) role = String(defaultRole).trim();
    }
    if (!role) role = DEFAULT_AUTH_ROLE;
    if (callerRole === 'admin' && role === 'owner') {
      throw new ForbiddenError('Admins cannot invite users with the Owner role.');
    }

    // Campaigns §15 — the invitee's admin-assigned campaign; null = office context.
    const campaignId = await this.resolveAssignableCampaignId(auth.tenant_id, input.campaign_id);

    const tempPassword = this.generateTempPassword();
    const password = await hashPassword(tempPassword);
    const repo = this.getRepo();

    const created = await repo.transaction().execute(async (trx) => {
      const row = {
        tenant_id: auth.tenant_id,
        email,
        password,
        first_name: input.first_name,
        // Also on the profile below. The activity log, team leads, lists and emails read it from here.
        last_name: input.last_name ?? null,
        role,
        campaign_id: campaignId,
        verified: false,
        createdby_id: auth.user_id,
        updatedby_id: auth.user_id,
      } as OperationDataType<'authusers', 'insert'>;
      const user = await repo.add({ row }, trx);
      if (!user) throw new InternalError('User creation failed');

      const profileRow = {
        id: user.id,
        tenant_id: auth.tenant_id,
        auth_id: user.id,
        last_name: input.last_name ?? null,
        createdby_id: auth.user_id,
        updatedby_id: auth.user_id,
      } as OperationDataType<'profiles', 'insert'>;
      await this.profiles.add({ row: profileRow }, trx);

      // An invitation is activated by setting a password, so its code is a password-reset code.
      const codeObj = await repo.addPasswordResetCode(user.id, 'password-reset', trx);
      await this.enqueueInviteEmail(trx, {
        to: email,
        tenantId: auth.tenant_id,
        firstName: input.first_name,
        inviterName: auth.name,
        tempPassword,
        code: codeObj?.password_reset_code,
      });

      await this.userActivity.log(
        {
          tenant_id: auth.tenant_id,
          user_id: auth.user_id,
          activity: 'create',
          entity: 'authusers',
          entity_id: String(user.id),
          quantity: 1,
          metadata: {
            id: String(user.id),
            entity_label: `${user.first_name} ${input.last_name || ''}`.trim(),
          },
        },
        trx,
      );

      return user;
    });

    const db = repo.db;
    try {
      const { queueUsageLimitCheck } = await import('../../billing/usage-limits');
      await queueUsageLimitCheck(auth.tenant_id, db);
    } catch (err) {
      logger.error({ err }, 'Failed to trigger usage check in inviteUser');
    }

    return this.sanitizeUser({ ...created, last_name: input.last_name });
  }

  private async buildUserStats(auth: IAuthKeyPayload, userId: string) {
    const defaults = {
      emails_assigned: { total: 0, open: 0, closed: 0 },
      contacts_added: { total: 0, last_created_at: null as Date | null },
      files_imported: { count: 0, total_rows: 0, last_activity_at: null as Date | null },
      files_exported: { count: 0, total_rows: 0, last_activity_at: null as Date | null },
    };

    try {
      const [emails, contacts, activity] = await Promise.all([
        this.emailsRepo.getAssignmentStats({ tenant_id: auth.tenant_id, user_id: userId }),
        this.personsRepo.getCreatedStats({ tenant_id: auth.tenant_id, user_id: userId }),
        this.userActivity.getStats({ tenant_id: auth.tenant_id, user_id: userId }),
      ]);

      const importActivity = activity['import'] ?? { count: 0, total_quantity: 0, last_activity_at: null };
      const exportActivity = activity['export'] ?? { count: 0, total_quantity: 0, last_activity_at: null };

      return {
        emails_assigned: emails,
        contacts_added: contacts,
        files_imported: {
          count: importActivity.count ?? 0,
          total_rows: importActivity.total_quantity ?? 0,
          last_activity_at: importActivity.last_activity_at ?? null,
        },
        files_exported: {
          count: exportActivity.count ?? 0,
          total_rows: exportActivity.total_quantity ?? 0,
          last_activity_at: exportActivity.last_activity_at ?? null,
        },
      };
    } catch (err) {
      logger.error({ err }, 'Failed to build user stats');
      return defaults;
    }
  }

  /** The invitation email — initial invite and admin resend share the copy. */
  private async enqueueInviteEmail(
    trx: Transaction<Models>,
    opts: {
      to: string;
      tenantId: string;
      firstName: string;
      inviterName: string | undefined;
      tempPassword: string;
      code: string | null | undefined;
    },
  ) {
    const inviter = opts.inviterName || 'your team';
    await this.mailService.enqueueMail(
      {
        to: opts.to,
        tenant_id: opts.tenantId,
        subject: `You've been invited to join ${inviter} on pplCRM`,
        text: `Hi ${opts.firstName},\n\nYou have been invited to join the campaign team by ${inviter}.\n\nYour temporary password is: ${opts.tempPassword}\n\nActivate your account at: ${env.appUrl}/new-password?code=${opts.code}\n\nThis invitation expires in 7 days.`,
        html: html`<h2>You've been invited</h2>
          <p>Hi ${opts.firstName},</p>
          <p>You have been invited to join the campaign team by <strong>${inviter}</strong>.</p>
          <p>To join the team, activate your account, and set up your password, click the button below:</p>
          <div class="btn-container">
            <a href="${env.appUrl}/new-password?code=${opts.code}" class="btn">Activate account</a>
          </div>
          <p>Your temporary password is: <code>${opts.tempPassword}</code></p>
          <p>This invitation expires in 7 days.</p>
          <p class="warning">If you did not expect this invitation, you can safely ignore this email.</p>`,
      },
      trx,
    );
  }

  /**
   * Campaigns §15 — validate a campaign-assignment id: it must be a live (not
   * archived) campaign of this tenant. Returns null for "the office context"
   * (no explicit assignment stored).
   */
  public async resolveAssignableCampaignId(
    tenant_id: string,
    campaign_id: string | null | undefined,
  ): Promise<string | null> {
    if (campaign_id == null || campaign_id === '') return null;
    const campaign = await this.getRepo()
      .db.selectFrom('campaigns')
      .select(['id', 'status', 'kind'])
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', campaign_id)
      .executeTakeFirst();
    if (!campaign) throw new NotFoundError('We couldn’t find that campaign.');
    if (campaign.status === 'archived') {
      throw new BadRequestError('Users cannot be assigned to an archived campaign.');
    }
    // The office is the default context; store it as NULL so office members are
    // unaffected if the office row is ever recreated.
    if (campaign.kind === 'office') return null;
    return String(campaign.id);
  }

  private generateTempPassword(length = 18) {
    return randomBytes(Math.max(12, Math.ceil(length / 2)))
      .toString('base64url')
      .slice(0, length);
  }
}
