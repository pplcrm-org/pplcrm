import { addressChangingEmail, verifyNewAddressEmail } from '../../../lib/mail/messages/account';
import { createHash, randomUUID } from 'crypto';
import {
  DEFAULT_ORG_MODE,
  MODULE_VISIBILITY_SETTINGS_KEY,
  ORG_MODE_SETTINGS_KEY,
  campaignAddonIsOn,
  getPlanDef,
  hasSettledPlan,
  isOrgMode,
  parseModuleOverrides,
  DEFAULT_AUTH_ROLE,
  TourStateObj,
  isAuthRole,
  canChangeAnotherUsersEmail,
  effectiveAuthRole,
  isEmailChangePending,
  isPrivilegedRole,
} from '../../../../../../../libs/common/src';
import type {
  IAuthKeyPayload,
  ModuleId,
  OrgMode,
  PlanKey,
  ReauthProofType,
  UpdateAuthUserType,
  TourStateType,
} from '../../../../../../../libs/common/src';
import type { AuthUsersType, Models, OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';
import { signedFileDownloadUrl } from '../../../lib/signed-download';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  InternalError,
  NotFoundError,
  UnauthorizedError,
} from '../../../errors/app-errors';
import { countUsersBeyondFree } from '../../billing/staff-seats';
import type { QueryParams } from '../../../lib/base.repo';
import { deleteFileRowIfUnreferenced } from '../../../lib/file-references';
import { parseProfilePreferences } from '../../../lib/profile-preferences';
import { normalizeE164 } from '../../../lib/sms/phone';
import { logger } from '../../../logger';
import { assertReauthenticated } from '../reauth';
import { AVATAR_ALLOWED_TYPES, AVATAR_MAX_BYTES } from '../auth-constants';
import { assertStaffAccountMailAllowed } from '../../../lib/staff-account-mail-limit';
import { runAcrossTenants } from '../../../lib/tenant-context';
import { AuthServiceBase } from './auth-service-base';
import type { AuthServiceDeps } from './auth-service-base';
import type { AuthUserAdminService } from './user-admin.service';

const EMAIL_IN_USE_MESSAGE = 'That email address is already in use.';

/** The signed-in user's own account: profile, email change, avatar, tour progress. */
export class AuthProfileService extends AuthServiceBase {
  constructor(
    deps: AuthServiceDeps,
    private readonly userAdmin: AuthUserAdminService,
  ) {
    super(deps);
  }

  public async cancelEmailChange(auth: IAuthKeyPayload) {
    if (!auth?.user_id) {
      throw new UnauthorizedError();
    }

    const repo = this.getRepo();
    const user = await repo.getOneBy('id', { tenant_id: auth.tenant_id, value: auth.user_id });
    if (!user) {
      throw new NotFoundError('We couldn’t find that user. They may have been deleted.');
    }
    const authUser = user;

    if (!authUser.previous_email) {
      throw new BadRequestError('There is no email change in progress.');
    }

    const previousEmail = authUser.previous_email;

    await repo.transaction().execute(async (trx) => {
      await trx
        .updateTable('authusers')
        .set({
          email: previousEmail,
          // previous_role is nullable; never restore a null role (see DEFAULT_AUTH_ROLE).
          role: isAuthRole(authUser.previous_role) ? authUser.previous_role : DEFAULT_AUTH_ROLE,
          verified: true,
          previous_email: null,
          previous_role: null,
          password_reset_code: null,
          password_reset_code_created_at: null,
          updated_at: new Date(),
          updatedby_id: auth.user_id,
        })
        .where('id', '=', authUser.id)
        .execute();
    });

    return { success: true };
  }

  public async currentUser(auth: IAuthKeyPayload) {
    // There's no user ID, which means that the user is unauthorized
    if (!auth?.user_id) {
      throw new UnauthorizedError();
    }
    const options = {
      columns: [
        'id',
        'email',
        // The app stays open while a changed address waits for confirmation, so that it can be undone.
        'previous_email',
        'first_name',
        'role',
        'campaign_id',
        'verified',
        'passkey_setup_dismissed_at',
      ],
    } as QueryParams<'authusers'>;

    try {
      const user = await this.getRepo().getOneBy('id', {
        tenant_id: auth.tenant_id,
        value: auth.user_id,
        options,
      });
      if (!user) return null;

      const typedUser = user as { id: string; verified: boolean; passkey_setup_dismissed_at: Date | null };
      const profile = (await this.profiles.getOneByAuthId(String(typedUser.id))) as Models['profiles'] | undefined;
      const avatar_url = profile?.['avatar_file_id']
        ? signedFileDownloadUrl(String(profile['avatar_file_id']), auth.tenant_id)
        : null;

      let tenant_deletion_scheduled_at: Date | null = null;
      let tenant_paused_at: Date | null = null;
      let tenant_demo_mode_at: Date | null = null;
      let tenant_plan_selected = false;
      let tenant_plan: PlanKey = 'free';
      let tenant_campaign_addon = false;
      let tenant_slug: string | null = null;
      let tenant_org_mode: OrgMode = DEFAULT_ORG_MODE;
      let tenant_module_overrides: Partial<Record<ModuleId, boolean>> = {};
      if (auth.tenant_id) {
        const tenant = await this.getRepo()
          .db.selectFrom('tenants')
          .select([
            'deletion_scheduled_at',
            'paused_at',
            'demo_mode_at',
            'slug',
            'subscription_status',
            'subscription_plan',
            'campaign_addon_status',
          ])
          .where('id', '=', auth.tenant_id)
          .executeTakeFirst();
        if (tenant?.deletion_scheduled_at) {
          tenant_deletion_scheduled_at = tenant.deletion_scheduled_at;
        }
        if (tenant?.paused_at) {
          tenant_paused_at = tenant.paused_at;
        }
        tenant_demo_mode_at = tenant?.demo_mode_at ?? null;
        tenant_plan_selected = hasSettledPlan(tenant?.subscription_status);
        // Resolved plan key (unknown/absent fails closed to free) — the sidebar and the inbox
        // page use it to present plan-gated modules honestly instead of erroring on load.
        tenant_plan = getPlanDef(tenant?.subscription_plan)?.key ?? 'free';
        tenant_campaign_addon = campaignAddonIsOn(tenant?.campaign_addon_status);
        tenant_slug = tenant?.slug ?? null;

        // Organization mode rides on the session so the sidebar can label itself before
        // the settings snapshot loads (which no page requests at boot). Both keys in one
        // read; either being absent is normal — every workspace predating modes has neither.
        const modeRows = await this.getRepo()
          .db.selectFrom('settings')
          .select(['key', 'value'])
          .where('tenant_id', '=', auth.tenant_id)
          .where('key', 'in', [ORG_MODE_SETTINGS_KEY, MODULE_VISIBILITY_SETTINGS_KEY])
          .execute();
        for (const row of modeRows) {
          if (row.key === ORG_MODE_SETTINGS_KEY && isOrgMode(row.value)) {
            tenant_org_mode = row.value;
          } else if (row.key === MODULE_VISIBILITY_SETTINGS_KEY) {
            tenant_module_overrides = parseModuleOverrides(row.value);
          }
        }
      }

      return {
        ...user,
        avatar_url,
        email_verified: this.coerceBoolean(typedUser.verified),
        passkey_setup_dismissed_at: typedUser.passkey_setup_dismissed_at ?? null,
        tenant_deletion_scheduled_at,
        tenant_paused_at,
        tenant_demo_mode_at,
        tenant_plan_selected,
        tenant_plan,
        tenant_campaign_addon,
        tenant_slug,
        tenant_org_mode,
        tenant_module_overrides,
      };
    } catch (err) {
      throw new InternalError('Something went wrong, please try again', undefined, { cause: err });
    }
  }

  /**
   * Product-tour progress for the signed-in user.
   *
   * Per user and on the profile, not in localStorage: a person learns the app once, not once per
   * browser. (The go-live wizard is the mirror image — per tenant, because a workspace is
   * configured once by whoever gets there first.)
   */
  public async getTourState(auth: IAuthKeyPayload): Promise<TourStateType> {
    const profile = await this.profiles.getOneByAuthId(auth.user_id);
    const prefs = parseProfilePreferences(profile?.preferences);
    return TourStateObj.parse(prefs?.tour ?? {});
  }

  /** Merge a patch into the stored tour state, leaving every other preference untouched. */
  public async setTourState(auth: IAuthKeyPayload, patch: Partial<TourStateType>): Promise<TourStateType> {
    const stored = await this.profiles.changePreferences(
      { tenant_id: auth.tenant_id, auth_id: auth.user_id, updatedby_id: auth.user_id },
      (current) => ({
        ...current,
        tour: TourStateObj.parse({ ...TourStateObj.parse(current['tour'] ?? {}), ...patch }),
      }),
    );
    // No profile row yet (a user who has never saved one). Tour progress is a convenience, not
    // a reason to create a profile as a side effect, so report the merged value without storing.
    return TourStateObj.parse(stored ? stored['tour'] : patch);
  }

  public async deleteAvatar(auth: IAuthKeyPayload) {
    const existingProfile = await this.profiles.getOneByAuthId(auth.user_id);
    if (!existingProfile?.avatar_file_id) return { success: true };

    const fileId = String(existingProfile.avatar_file_id);
    // Blob key of the removed photo, deleted only after the transaction commits — see below.
    let removedAvatarKey: string | null = null;

    await this.getRepo()
      .db.transaction()
      .execute(async (trx) => {
        // Clear the pointer FIRST. Removing your own photo must always succeed, so this never
        // refuses; it just stops pointing at the file. Clearing first also means the only holders
        // the check can still find are genuinely other features.
        await trx
          .updateTable('profiles')
          .set({ avatar_file_id: null, updated_at: new Date(), updatedby_id: auth.user_id })
          .where('tenant_id', '=', auth.tenant_id)
          .where('auth_id', '=', auth.user_id)
          .execute();

        // Uploads are sha256-deduped, so this row can also be an email attachment or a newsletter
        // image. Deleting it unconditionally destroyed those; now it is kept if anything holds it.
        try {
          removedAvatarKey = await deleteFileRowIfUnreferenced(trx, auth.tenant_id, fileId, {
            includeEntityOwnership: true,
          });
        } catch (err) {
          logger.error({ err }, `Failed to clean up removed avatar file ${fileId}`);
        }
      });

    // Blob delete only after commit: a rolled-back transaction must never leave the row pointing
    // at a blob that is already gone. The reverse failure just leaks bytes.
    if (removedAvatarKey) {
      try {
        await this.storage.delete(removedAvatarKey);
      } catch (err) {
        logger.error({ err, storageKey: removedAvatarKey }, 'Failed to delete removed avatar blob');
      }
    }

    return { success: true };
  }

  public async dismissPasskeyPrompt(auth: IAuthKeyPayload) {
    await this.getRepo()
      .db.updateTable('authusers')
      .set({ passkey_setup_dismissed_at: new Date() })
      .where('id', '=', auth.user_id)
      .where('tenant_id', '=', auth.tenant_id)
      .execute();
    return { success: true };
  }

  /**
   * `reauth` is needed only when the caller changes their own email or turns off their own two-factor
   * (AUTH-2). This method is the only place either is written on a person's request; both the `auth`
   * and the `users` routers call it.
   */
  public async updateUser(auth: IAuthKeyPayload, id: string, data: UpdateAuthUserType, reauth?: ReauthProofType) {
    const callerRole = auth.role;

    // Deny by default — anyone who is not an admin/owner may only edit themselves.
    // This previously tested `=== 'user'`, so a null-role account could edit anyone.
    if (!isPrivilegedRole(callerRole) && String(id) !== auth.user_id) {
      throw new ForbiddenError('You do not have permission to update other users.');
    }

    // A Viewer reaches this method only for the notification switches (see VIEWER_ALLOWED_MUTATIONS in
    // trpc.ts); the profile page shows them their name, email and mobile number read-only.
    if (
      callerRole === 'viewer' &&
      Object.entries(data).some(([field, value]) => value !== undefined && field !== 'notification_preferences')
    ) {
      throw new ForbiddenError('Viewers can change only their own notification settings here.');
    }

    const existing = await this.getRepo().getOneBy('id', { tenant_id: auth.tenant_id, value: String(id) });
    if (!existing) throw new NotFoundError('We couldn’t find that user. They may have been deleted.');
    const existingUser = existing;
    // The stored id, not the submitted one: "007" finds user 7 but would not compare equal to it, and
    // the rules about your own account below depend on that comparison.
    const userId = String(existingUser.id);

    // While somebody confirms a new email address their stored role reads 'viewer'.
    const currentRole = effectiveAuthRole(existingUser);
    const isRoleChange = data.role !== undefined && data.role !== currentRole;

    // Nobody edits their own role — not even an owner. Losing owner/admin by accident is a
    // lockout risk, and granting yourself more access must go through another admin/owner.
    if (isRoleChange && userId === auth.user_id) {
      throw new ForbiddenError('You cannot change your own role.');
    }

    if (isRoleChange && existingUser.deactivated_at) {
      throw new BadRequestError('Deactivated accounts keep their role. Reactivate the account first.');
    }

    // Deny by default — granting privilege is an admin/owner decision.
    if (isRoleChange && !isPrivilegedRole(callerRole)) {
      throw new ForbiddenError('You do not have permission to change roles.');
    }

    // A role, once set, must stay a real role: clearing it back to null would
    // reintroduce the account that no permission check accounts for.
    if (data.role !== undefined && !isAuthRole(data.role)) {
      throw new BadRequestError('Choose a valid role.');
    }

    if (callerRole === 'admin') {
      if (currentRole === 'owner') {
        if (data.role !== undefined && data.role !== 'owner') {
          throw new ForbiddenError('Admins cannot demote an owner.');
        }
      } else {
        if (data.role === 'owner') {
          throw new ForbiddenError('Admins cannot promote a non-owner to an owner.');
        }
      }
    }

    // Otherwise making everybody an owner would let them all sign in.
    if (isRoleChange && data.role === 'owner' && (await countUsersBeyondFree(auth.tenant_id, this.getRepo().db)) > 0) {
      throw new ForbiddenError(
        'You can’t make anyone an owner while the workspace has more users than the Free plan includes. ' +
          'Restore the paid plan or remove users first.',
      );
    }

    if (data.verified !== undefined && Boolean(data.verified) !== Boolean(existingUser.verified)) {
      throw new ForbiddenError('Verification status cannot be changed manually.');
    }

    // SECURITY (AUTH-1): the new address receives the verification link, so whoever picks it can
    // take the account over. The account holder changes their own email; an admin or owner may
    // correct somebody else's only on an account that was never verified and holds no admin or
    // owner role (see canChangeAnotherUsersEmail). Sending the current address back unchanged is
    // not a change and is never refused. FORBIDDEN, not UNAUTHORIZED: a 401 signs the caller out.
    const isEmailChange = !!data.email && data.email.toLowerCase() !== existingUser.email.toLowerCase();
    if (isEmailChange && userId !== auth.user_id && !canChangeAnotherUsersEmail(existingUser)) {
      throw new ForbiddenError(
        'Only the account holder can change the email address on this account, from their own profile.',
      );
    }

    // The per-account two-factor flag belongs to the account holder. There is no separate
    // procedure for it, so this update is the only place it is written; nobody else may switch
    // it, in either direction (AUTH-1: an admin could turn the owner's two-factor off).
    const isTwoFactorChange =
      data.two_factor_enabled !== undefined &&
      Boolean(data.two_factor_enabled) !== Boolean(existingUser.two_factor_enabled);
    if (isTwoFactorChange && userId !== auth.user_id) {
      throw new ForbiddenError('Only the account holder can change their own two-factor setting.');
    }

    // The mobile exists only to be texted (companion approvals, "send to my phone"), so store it
    // in the shape the sender needs and refuse one it could never reach — accepting an un-textable
    // number would just reproduce the "no mobile on file" dead end after saving.
    let profileData = data;
    if (data.mobile !== undefined) {
      const raw = data.mobile?.trim() ?? '';
      if (raw.length === 0) {
        profileData = { ...data, mobile: null };
      } else {
        const normalized = normalizeE164(raw);
        if (!normalized) {
          throw new BadRequestError(
            'Enter a mobile number we can text, including the area code. For a number outside North America, start with + and the country code.',
          );
        }
        profileData = { ...data, mobile: normalized };
      }
    }

    const row: Record<string, unknown> = {};

    const isOwnEmailChange = isEmailChange && userId === auth.user_id;
    const turnsOffTwoFactor = isTwoFactorChange && data.two_factor_enabled === false;

    // One proof allows one change.
    if (isOwnEmailChange && turnsOffTwoFactor) {
      throw new BadRequestError('Change your email and turn off two-factor in two separate steps.');
    }
    if (isOwnEmailChange) await assertReauthenticated(auth, 'change-email', reauth);
    if (turnsOffTwoFactor) await assertReauthenticated(auth, 'turn-off-two-factor', reauth);

    if (data.email) {
      const nextEmail = data.email.toLowerCase();
      if (nextEmail !== existingUser.email.toLowerCase()) {
        // An address belongs to one account in all of pplCRM, so every workspace is read. Only the id.
        const other = await runAcrossTenants(() => this.getRepo().getByEmail(nextEmail, { columns: ['id'] }));
        const otherUser = other as AuthUsersType | undefined;
        if (otherUser && String(otherUser.id) !== userId) {
          throw new ConflictError(EMAIL_IN_USE_MESSAGE);
        }
        row['email'] = nextEmail;
        row['verified'] = false;

        if (isOwnEmailChange) {
          // A change that is still waiting has already parked the confirmed address and the real
          // role; the row itself now holds the unconfirmed address and the viewer role.
          if (!existingUser.previous_email) {
            row['previous_email'] = existingUser.email;
            row['previous_role'] = existingUser.role;
          }
          row['role'] = 'viewer';
        }
      }
    }
    if (data.first_name !== undefined) row['first_name'] = data.first_name;
    if (data.last_name !== undefined) row['last_name'] = data.last_name ?? '';
    // Validated as a real role above — never coalesce to null here. Only a real change is written: an
    // unchanged role sent with an own email change must not undo the viewer role set above.
    if (isRoleChange) row['role'] = data.role;
    // Confirming a pending email change restores previous_role, which would undo this decision.
    if (isRoleChange && isEmailChangePending(existingUser)) row['previous_role'] = data.role;
    // Campaigns §15 — campaign assignment is an admin/owner decision; users never
    // reassign themselves (that would be self-service context switching).
    if (data.campaign_id !== undefined) {
      const nextAssignment = data.campaign_id != null ? String(data.campaign_id) : null;
      const currentAssignment = existingUser.campaign_id != null ? String(existingUser.campaign_id) : null;
      if (nextAssignment !== currentAssignment) {
        if (callerRole !== 'admin' && callerRole !== 'owner') {
          throw new ForbiddenError('Only admins and owners can assign users to campaigns.');
        }
        row['campaign_id'] = await this.userAdmin.resolveAssignableCampaignId(auth.tenant_id, nextAssignment);
      }
    }
    // Own account only (refused above for anybody else), and only when it differs from the value the
    // proof was decided on.
    if (isTwoFactorChange) {
      row['two_factor_enabled'] = data.two_factor_enabled;
    }
    if (Object.keys(row).length > 0) {
      row['updated_at'] = new Date();
      row['updatedby_id'] = auth.user_id;
    }

    // Last, after everything that can refuse the change. The new address gets a verification link.
    if (isEmailChange && !isOwnEmailChange && data.email) {
      await assertStaffAccountMailAllowed(auth.tenant_id, data.email);
    }

    let updated = existingUser;
    if (Object.keys(row).length > 0) {
      const write = (): Promise<AuthUsersType> =>
        this.getRepo()
          .transaction()
          .execute(async (trx) => {
            if (isRoleChange) await this.userAdmin.lockForStaffChange(auth, existingUser, trx);

            const result = await this.getRepo().update(
              {
                tenant_id: auth.tenant_id,
                id: userId,
                row: row as OperationDataType<'authusers', 'update'>,
              },
              trx,
            );
            if (!result) throw new InternalError('Update failed');
            const updatedUser = result as AuthUsersType;

            await this.userAdmin.ensureAtLeastOneOwner(auth.tenant_id, trx, userId);

            if (row['email']) {
              const oldEmail = existingUser.email;
              const nextEmail = row['email'];

              // The new address only has to be proven readable. This code must never be usable to set
              // a password (finding N-3), so it is minted as an email-verification code.
              const codeObj = await this.getRepo().addPasswordResetCode(userId, 'email-verify', trx);
              const code = codeObj?.password_reset_code;

              if (!isOwnEmailChange) {
                await this.sessions.deleteByUserId(userId, auth.tenant_id, trx);
              }

              await this.mailService.enqueueMail(
                {
                  to: nextEmail as string,
                  tenant_id: auth.tenant_id,
                  ...verifyNewAddressEmail({ code, byOwner: isOwnEmailChange }),
                },
                trx,
              );

              await this.mailService.enqueueMail(
                {
                  to: oldEmail,
                  tenant_id: auth.tenant_id,
                  ...addressChangingEmail({
                    firstName: existingUser.first_name,
                    newEmail: String(nextEmail),
                    byOwner: isOwnEmailChange,
                  }),
                },
                trx,
              );
            }

            const skipKeys = [
              'id',
              'tenant_id',
              'createdby_id',
              'updatedby_id',
              'created_at',
              'updated_at',
              'password',
            ];
            const changes: Record<string, unknown> = {};
            for (const key of Object.keys(row)) {
              if (skipKeys.includes(key)) continue;
              const oldVal = (existingUser as Record<string, unknown>)[key];
              const newVal = (row as Record<string, unknown>)[key];
              if (oldVal !== newVal) {
                changes[key] = { from: oldVal ?? null, to: newVal ?? null };
              }
            }
            await this.userActivity.log(
              {
                tenant_id: auth.tenant_id,
                user_id: auth.user_id,
                activity: 'update',
                entity: 'authusers',
                entity_id: userId,
                quantity: 1,
                metadata: {
                  id: userId,
                  entity_label: `${updatedUser.first_name} ${updatedUser.last_name || ''}`.trim(),
                  changes,
                },
              },
              trx,
            );

            return updatedUser;
          });
      updated = await this.refusingTakenEmail(EMAIL_IN_USE_MESSAGE, write);
    }

    await this.syncProfile(auth, userId, profileData);
    const profile = (await this.profiles.getOneByAuthId(userId)) as Models['profiles'] | undefined;
    return this.sanitizeUser({ ...updated, profile });
  }

  public async uploadAvatar(auth: IAuthKeyPayload, input: { dataBase64: string; mimeType: string; filename: string }) {
    const { dataBase64, mimeType, filename } = input;

    if (!AVATAR_ALLOWED_TYPES.includes(mimeType)) {
      throw new BadRequestError('That image type can’t be used. Choose a JPEG, PNG, GIF or WebP image.');
    }

    const buffer = Buffer.from(dataBase64, 'base64');
    if (buffer.length > AVATAR_MAX_BYTES) {
      throw new BadRequestError('That file is too large. Choose an image of 5 MB or less.');
    }

    const storageFileUUID = randomUUID();
    const ext = mimeType.split('/')[1] || 'jpg';
    const storageKey = `avatars/${auth.tenant_id}/${auth.user_id}/${storageFileUUID}.${ext}`;
    const sha256_hex = createHash('sha256').update(buffer).digest('hex');

    await this.storage.upload(storageKey, buffer, mimeType);

    let finalFileId = '';
    // Blob key of the previous avatar, deleted only after the transaction commits — see below.
    let replacedAvatarKey: string | null = null;

    const saveAvatar = this.getRepo()
      .db.transaction()
      .execute(async (trx) => {
        // Through trx: a second connection here made uploads at the same moment wait for each other
        // until every connection of the pool was taken.
        const existingProfile = await this.profiles.getOneByAuthId(auth.user_id, undefined, trx);
        const previousAvatarFileId = existingProfile?.avatar_file_id ? String(existingProfile.avatar_file_id) : null;

        // Insert new file record
        const fileResult = await trx
          .insertInto('files')
          .values({
            tenant_id: auth.tenant_id,
            filename,
            mime_type: mimeType,
            size_bytes: buffer.length,
            storage_key: storageKey,
            sha256_hex,
            uploaded_by: auth.user_id,
          })
          .returning('id')
          .executeTakeFirstOrThrow();

        const fileId = String(fileResult.id);
        finalFileId = fileId;

        // Update or insert profile
        if (existingProfile) {
          await trx
            .updateTable('profiles')
            .set({ avatar_file_id: fileId, updated_at: new Date(), updatedby_id: auth.user_id })
            .where('tenant_id', '=', auth.tenant_id)
            .where('auth_id', '=', auth.user_id)
            .execute();
        } else {
          await trx
            .insertInto('profiles')
            .values({
              // A profile has the id of its user everywhere. The column's own sequence would sooner or
              // later give out an id that another user's profile has.
              id: auth.user_id,
              tenant_id: auth.tenant_id,
              auth_id: auth.user_id,
              avatar_file_id: fileId,
              createdby_id: auth.user_id,
              updatedby_id: auth.user_id,
            })
            .execute();
        }

        // Clean up the previous avatar LAST, and only if nothing else points at that files row.
        // Order matters twice over:
        //  - the profile now points at the new file, so the old row's only remaining holders are
        //    genuinely other features;
        //  - an old avatar can be shared, because attachment and upload paths dedupe on sha256,
        //    so deleting it unconditionally destroyed whatever else resolved to those bytes.
        if (previousAvatarFileId) {
          try {
            replacedAvatarKey = await deleteFileRowIfUnreferenced(trx, auth.tenant_id, previousAvatarFileId, {
              includeEntityOwnership: true,
            });
          } catch (err) {
            logger.error({ err }, `Failed to clean up replaced avatar file ${previousAvatarFileId}`);
          }
        }
      });
    try {
      await saveAvatar;
    } catch (err) {
      // No row points at the new photo, so nothing else would ever delete it.
      await this.storage.delete(storageKey).catch((deleteErr: unknown) => {
        logger.error({ err: deleteErr, storageKey }, 'Failed to delete the photo of a failed avatar upload');
      });
      throw err;
    }

    // Blob delete only after commit: a rolled-back transaction must never leave the row pointing
    // at a blob that is already gone. The reverse failure just leaks bytes.
    if (replacedAvatarKey) {
      try {
        await this.storage.delete(replacedAvatarKey);
      } catch (err) {
        logger.error({ err, storageKey: replacedAvatarKey }, 'Failed to delete replaced avatar blob');
      }
    }

    return { file_id: finalFileId, avatar_url: signedFileDownloadUrl(String(finalFileId), auth.tenant_id) };
  }

  private async syncProfile(auth: IAuthKeyPayload, authUserId: string, data: UpdateAuthUserType) {
    const existingProfile = (await this.profiles.getOneByAuthId(authUserId)) as Models['profiles'] | undefined;
    const notifications = data.notification_preferences;

    if (existingProfile) {
      const row: Record<string, unknown> = {
        updatedby_id: auth.user_id,
        updated_at: new Date(),
      };
      if (data.last_name !== undefined) {
        row['last_name'] = data.last_name ?? null;
      }
      // Already E.164-normalized (or nulled) by updateUser — this only persists it.
      if (data.mobile !== undefined) {
        row['mobile'] = data.mobile ?? null;
      }
      if (data.last_name !== undefined || data.mobile !== undefined) {
        await this.profiles.update({ tenant_id: auth.tenant_id, id: String(existingProfile.id), row });
      }
      if (notifications) {
        await this.profiles.changePreferences(
          { tenant_id: auth.tenant_id, auth_id: authUserId, updatedby_id: auth.user_id },
          (current) => ({
            ...current,
            notifications: { ...(current['notifications'] as Record<string, unknown> | undefined), ...notifications },
          }),
        );
      }
      return;
    }

    const insertRow = {
      id: authUserId,
      tenant_id: auth.tenant_id,
      auth_id: authUserId,
      last_name: data.last_name ?? null,
      mobile: data.mobile ?? null,
      preferences: notifications ? JSON.stringify({ notifications }) : null,
      createdby_id: auth.user_id,
      updatedby_id: auth.user_id,
    } as OperationDataType<'profiles', 'insert'>;
    await this.profiles.add({ row: insertRow });
  }
}
