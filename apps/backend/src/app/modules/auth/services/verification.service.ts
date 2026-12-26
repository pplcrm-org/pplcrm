import type { QueryResult } from 'kysely';
import { DEFAULT_AUTH_ROLE, isAuthRole } from '../../../../../../../libs/common/src';
import type { INow } from '../../../../../../../libs/common/src';
import type { AuthUsersType } from '../../../../../../../libs/common/src/lib/kysely.models';
import { env } from '../../../../env';
import { BadRequestError, InternalError, NotFoundError, PreconditionFailedError } from '../../../errors/app-errors';
import { COMMON_PASSWORDS } from '../../../lib/common-passwords';
import { html } from '../../../lib/html-escape';
import { getPwnedCount } from '../../../lib/hibp';
import { hashPassword } from '../../../lib/password-hash';
import { clearSignInAttempts } from '../../../lib/signin-attempts';
import { authCodeLookupForms } from '../repositories/authusers.repo';
import type { AuthCodePurpose } from '../repositories/authusers.repo';
import { RESET_EFFECT_NOTE, PASSWORD_RESET_CODE_MAX_AGE_MS, INVITE_ACTIVATION_MAX_AGE_MS } from '../auth-constants';
import { AuthServiceBase } from './auth-service-base';

/** The same minimum as the sign-up and new-password pages. */
const MIN_PASSWORD_LENGTH = 8;

/** Email verification and password reset. */
export class AuthVerificationService extends AuthServiceBase {
  public async resendVerificationEmail(email: string) {
    // Never reveal whether an account exists (or is already verified): return a
    // uniform success for unknown/verified addresses to prevent enumeration.
    let user: AuthUsersType;
    try {
      user = await this.getUserByEmail(email);
    } catch (err) {
      if (err instanceof NotFoundError) return { success: true };
      throw err;
    }
    if (user.verified) {
      return { success: true };
    }
    return await this.getRepo()
      .transaction()
      .execute(async (trx) => {
        const codeObj = await this.getRepo().addPasswordResetCode(user.id, 'email-verify', trx);
        const code = codeObj?.password_reset_code;

        await this.mailService.enqueueMail(
          {
            to: email,
            tenant_id: user.tenant_id ? String(user.tenant_id) : null,
            subject: 'Verify your email address',
            text: `We need to verify your email address so you can use your pplCRM account. Verify it using this link: ${env.appUrl}/verify-email?code=${code}`,
            html: html`<h2>Verify your email address</h2>
              <p>
                We need to verify your email address so you can use your pplCRM account. Click the button below to
                verify it:
              </p>
              <div class="btn-container">
                <a href="${env.appUrl}/verify-email?code=${code}" class="btn">Verify email address</a>
              </div>
              <p class="warning">For security, this link expires in 24 hours.</p>`,
          },
          trx,
        );
        return { success: true };
      });
  }

  /**
   * Error contract with the new-password page: a link that can no longer be used throws
   * PreconditionFailedError, and the page then asks for a new link. A rejected password throws
   * BadRequestError before the code is used, so the same link still works for another password.
   */
  public async resetPassword(plaintextPassword: string, code: string) {
    const user = await this.getRepo()
      .db.selectFrom('authusers')
      .select(['email', 'first_name', 'tenant_id', 'verified'])
      // Password-reset form only: a code minted to verify an email address is stored in a
      // different form and never matches here (finding N-3).
      .where('password_reset_code', 'in', authCodeLookupForms(code, 'password-reset'))
      .executeTakeFirst();

    if (!user) {
      throw new PreconditionFailedError('This password reset link is invalid or has expired. Request a new one.');
    }

    // Check if the code is valid. An unverified user is activating an invitation — that link
    // lives 7 days; a password reset for an established account stays short-lived.
    const msec = await this.getCodeAge(code, 'password-reset');
    if (user.verified) {
      if (msec > PASSWORD_RESET_CODE_MAX_AGE_MS) {
        throw new PreconditionFailedError('That code has expired. Request a new one.');
      }
    } else if (msec > INVITE_ACTIVATION_MAX_AGE_MS) {
      throw new PreconditionFailedError('This invitation has expired. Ask an administrator to send a new one.');
    }

    // Only now: the breach lookup and the hash are expensive, and anybody can call this (AUTH-4).
    await this.validateNewPassword(plaintextPassword);
    const password = await hashPassword(plaintextPassword);

    await this.getRepo()
      .transaction()
      .execute(async (trx) => {
        // Invalidate all active sessions for this user
        const u = await trx
          .selectFrom('authusers')
          .select(['id', 'tenant_id', 'previous_email', 'previous_role'])
          .where('password_reset_code', 'in', authCodeLookupForms(code, 'password-reset'))
          // The user's row before the sessions, like AuthUsersRepo.lockForNewSession.
          .forUpdate()
          .executeTakeFirst();
        let passkeysRemoved = false;
        if (u) {
          await trx.deleteFrom('sessions').where('user_id', '=', u.id).execute();

          // A passkey signs in without the password, so one added by somebody else would survive the
          // reset meant to lock them out (AUTH-2).
          const removed = await trx
            .deleteFrom('passkeys')
            .where('user_id', '=', String(u.id))
            .where('tenant_id', '=', String(u.tenant_id))
            .executeTakeFirst();
          passkeysRemoved = Number(removed.numDeletedRows) > 0;
        }

        const result = await this.getRepo().updatePassword(password, code, trx);
        if (result.numUpdatedRows === BigInt(0)) {
          // Another request used the code after the lookup above.
          throw new PreconditionFailedError('This password reset link is invalid or has expired. Request a new one.');
        }

        // The code was mailed to the new address of a pending email change, so it confirms that address
        // like the verification link does (see verifyEmail), whose own code the reset replaced.
        if (u?.previous_email) {
          await trx
            .updateTable('authusers')
            .set({
              role: isAuthRole(u.previous_role) ? u.previous_role : DEFAULT_AUTH_ROLE,
              previous_email: null,
              previous_role: null,
            })
            .where('id', '=', u.id)
            .execute();
        }

        const passkeyNote = passkeysRemoved
          ? 'The passkeys saved on your account were removed. You can add them again in Settings after you sign in.'
          : '';
        await this.mailService.enqueueMail(
          {
            to: user.email,
            tenant_id: user.tenant_id ? String(user.tenant_id) : null,
            subject: 'Your pplCRM password was changed',
            text: `Hi ${user.first_name},\n\nThis is a confirmation that the password for your pplCRM account was recently changed.${passkeyNote ? ` ${passkeyNote}` : ''} If you did not make this change, please contact support immediately.`,
            html: html`<h2>Password changed</h2>
              <p>Hi ${user.first_name},</p>
              <p>This is a confirmation that the password for your pplCRM account was recently changed.</p>
              ${passkeyNote ? html`<p>${passkeyNote}</p>` : ''}
              <p class="warning">If you did not make this change, please contact support immediately.</p>`,
          },
          trx,
        );
      });

    // A reset usually follows a run of failed sign-ins. Those failures stay on the per-account
    // lockout counter, which answers with the generic "wrong password" message, so without this
    // the new password is refused for up to 15 minutes. Holding the emailed code proves the
    // caller controls the account, so the counter is cleared once the new password is saved.
    await clearSignInAttempts(user.email);
  }

  public async sendPasswordResetEmail(email: string) {
    // Never reveal whether an account exists: return success uniformly so an
    // attacker cannot enumerate registered emails via this endpoint.
    let user: AuthUsersType;
    try {
      user = await this.getUserByEmail(email);
    } catch (err) {
      if (err instanceof NotFoundError) return true;
      throw err;
    }
    await this.getRepo()
      .transaction()
      .execute(async (trx) => {
        const codeObj = await this.getRepo().addPasswordResetCode(user.id, 'password-reset', trx);
        const code = codeObj?.password_reset_code;

        // send the reset email
        await this.mailService.enqueueMail(
          {
            to: email,
            tenant_id: user.tenant_id ? String(user.tenant_id) : null,
            subject: 'Reset your pplCRM password',
            text: `We received a request to reset the password for your pplCRM account. Reset it using this link: ${env.appUrl}/new-password?code=${code}\n\n${RESET_EFFECT_NOTE}`,
            html: html`<h2>Reset your password</h2>
              <p>
                We received a request to reset the password for your pplCRM account. Click the button below to choose a
                new password:
              </p>
              <div class="btn-container">
                <a href="${env.appUrl}/new-password?code=${code}" class="btn">Reset password</a>
              </div>
              <p>${RESET_EFFECT_NOTE}</p>
              <p>If you did not request a password reset, no further action is required.</p>
              <p class="warning">This reset link is single-use and expires in 15 minutes.</p>`,
          },
          trx,
        );
      });
    return true;
  }

  public async verifyEmail(code: string) {
    const msec = await this.getCodeAge(code, 'email-verify');
    // 24 hours in milliseconds for verification links
    if (msec > 24 * 60 * 60 * 1000) {
      throw new BadRequestError('This verification link has expired. Request a new one.');
    }

    const repo = this.getRepo();
    const user = await repo.db
      .selectFrom('authusers')
      .select(['id', 'previous_email', 'previous_role'])
      .where('password_reset_code', 'in', authCodeLookupForms(code, 'email-verify'))
      .executeTakeFirst();

    if (!user) {
      throw new BadRequestError('This verification link is invalid or has expired. Request a new one.');
    }

    await repo.transaction().execute(async (trx) => {
      const updateData: Record<string, unknown> = {
        verified: true,
        password_reset_code: null,
        password_reset_code_created_at: null,
      };

      if (user.previous_email) {
        // Email change confirmation: restore role and clear pending state.
        // Every session is ended below — an old-email session token
        // should not remain valid after the address has been changed.
        // previous_role is nullable; never restore a null role (see DEFAULT_AUTH_ROLE).
        updateData['role'] = isAuthRole(user.previous_role) ? user.previous_role : DEFAULT_AUTH_ROLE;
        updateData['previous_email'] = null;
        updateData['previous_role'] = null;
      }

      await trx.updateTable('authusers').set(updateData).where('id', '=', user.id).execute();
      // After the user's row, like AuthUsersRepo.lockForNewSession.
      if (user.previous_email) await trx.deleteFrom('sessions').where('user_id', '=', user.id).execute();
    });

    return { success: true };
  }

  private async getCodeAge(code: string, purpose: AuthCodePurpose): Promise<number> {
    const nowData: QueryResult<INow> = await this.getRepo().nowTime();
    if (!nowData || !nowData?.rows[0]?.now) {
      throw new InternalError('Something went wrong, please try again');
    }

    const data: AuthUsersType = (await this.getRepo().getPasswordResetCodeTime(code, purpose)) as AuthUsersType;
    if (!data) {
      throw new PreconditionFailedError(
        purpose === 'email-verify'
          ? 'This verification link is not valid. It may have been used already.'
          : 'This password reset link is not valid. Request a new one.',
      );
    }
    const thenTimestamp = (data.password_reset_code_created_at || new Date().toString()) as string;
    const then = new Date(thenTimestamp);

    const now = new Date(nowData?.rows[0]?.now || new Date().toString());

    return now.getTime() - then.getTime();
  }

  public async validateNewPassword(password: string): Promise<void> {
    if (password.length < MIN_PASSWORD_LENGTH) {
      throw new BadRequestError(`Use at least ${MIN_PASSWORD_LENGTH} characters for your password.`);
    }
    if (COMMON_PASSWORDS.has(password.toLowerCase())) {
      throw new BadRequestError('This password is too common. Choose a different password.');
    }
    const count = await getPwnedCount(password);
    if (count > 0) {
      throw new BadRequestError('This password has appeared in a known data breach. Choose a different password.');
    }
  }
}
