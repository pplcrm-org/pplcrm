import { createHmac, timingSafeEqual } from 'crypto';
import type { Transaction } from 'kysely';
import { WORKSPACE_DELETION_GRACE_DAYS } from '../../../../../../../libs/common/src';
import type { IAuthKeyPayload, ReauthProofType } from '../../../../../../../libs/common/src';
import type { AuthUsersType, Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { env } from '../../../../env';
import { BadRequestError, NotFoundError } from '../../../errors/app-errors';
import { html } from '../../../lib/html-escape';
import { formatZonedDate, formatZonedDateTime, loadTenantTimeZone } from '../../../lib/local-time';
import { enqueueSubscriptionCollectionSync } from '../../billing/subscription-sync';
import { assertReauthenticated } from '../reauth';
import { DELETION_CANCEL_TOKEN_TTL_MS } from '../auth-constants';
import { AuthServiceBase } from './auth-service-base';
import type { AuthServiceDeps } from './auth-service-base';
import type { AuthUserAdminService } from './user-admin.service';

/** Scheduling and cancelling deletion of an account or a workspace, and pausing a workspace. */
export class AuthLifecycleService extends AuthServiceBase {
  constructor(
    deps: AuthServiceDeps,
    private readonly userAdmin: AuthUserAdminService,
  ) {
    super(deps);
  }

  public async cancelAccountDeletion(auth: IAuthKeyPayload) {
    const user = await this.getRepo().getOneBy('id', { tenant_id: auth.tenant_id, value: auth.user_id });
    if (!user) throw new NotFoundError('We couldn’t find that user. They may have been deleted.');
    const authUser = user as AuthUsersType;

    await this.getRepo()
      .transaction()
      .execute(async (trx) => {
        const restored = await this.getRepo().cancelScheduledDeletion(
          { user_id: auth.user_id, tenant_id: auth.tenant_id },
          trx,
        );
        if (!restored) throw new NotFoundError('This account has already been deleted.');

        await this.mailService.enqueueMail(
          {
            to: authUser.email,
            tenant_id: auth.tenant_id,
            subject: 'Your account deletion was canceled',
            text: `Your request to delete your account has been canceled, and your account is fully restored.`,
            html: `<h2>Account deletion canceled</h2>
<p>Your request to delete your account has been canceled, and your account is fully restored. Welcome back!</p>`,
          },
          trx,
        );
      });

    return { success: true };
  }

  public async cancelTenantDeletion(auth: IAuthKeyPayload) {
    const db = this.getRepo().db;

    const tenant = await db
      .selectFrom('tenants')
      .select(['id', 'deletion_scheduled_at'])
      .where('id', '=', auth.tenant_id)
      .executeTakeFirst();

    if (!tenant) throw new NotFoundError('We couldn’t find this workspace.');
    if (!tenant.deletion_scheduled_at) throw new BadRequestError('No deletion is scheduled for this account.');
    if (tenant.deletion_scheduled_at <= new Date()) {
      throw new BadRequestError('The deletion window has already passed and data has been removed.');
    }

    const ownerEmail = await this.findActiveOwner(auth.tenant_id);

    await db.transaction().execute(async (trx) => {
      await trx.updateTable('tenants').set({ deletion_scheduled_at: null }).where('id', '=', auth.tenant_id).execute();
      // Invoices restart, unless the workspace is also paused.
      await enqueueSubscriptionCollectionSync(trx, String(auth.tenant_id));

      if (ownerEmail?.email) {
        await this.mailService.enqueueMail(
          {
            to: ownerEmail.email,
            tenant_id: String(auth.tenant_id),
            subject: 'Your account deletion was canceled',
            text: `Hi ${ownerEmail.first_name},\n\nYour account deletion request has been canceled. Your account and all data remain intact.`,
            html: html`<h2>Account deletion canceled</h2>
              <p>Hi ${ownerEmail.first_name},</p>
              <p>
                Your account deletion request has been canceled. Your account and all data remain intact. Welcome back!
              </p>`,
          },
          trx,
        );
      }
    });

    return { success: true };
  }

  public async cancelTenantDeletionByToken(tenantId: string, token: string) {
    const [expiresMs, mac] = token.split('.');
    if (!expiresMs || !mac || !/^\d+$/.test(expiresMs)) {
      throw new BadRequestError('This cancellation link is invalid or has expired.');
    }
    // Verify the signature over the SAME expiry the caller presented, then check that
    // expiry — so a tampered timestamp fails the MAC and a genuine but stale one fails here.
    const expectedToken = this.makeDeletionCancelToken(tenantId, new Date(Number(expiresMs)));
    const expected = Buffer.from(expectedToken);
    const provided = Buffer.from(token);
    // Lengths in bytes: timingSafeEqual throws when they differ, and one character can be several bytes.
    if (provided.length !== expected.length || !timingSafeEqual(expected, provided)) {
      throw new BadRequestError('This cancellation link is invalid or has expired.');
    }
    if (Number(expiresMs) < Date.now()) {
      throw new BadRequestError('This cancellation link is invalid or has expired.');
    }

    const db = this.getRepo().db;
    const tenant = await db
      .selectFrom('tenants')
      .select(['id', 'deletion_scheduled_at'])
      .where('id', '=', tenantId)
      .executeTakeFirst();

    if (!tenant) throw new NotFoundError('Account not found.');
    if (!tenant.deletion_scheduled_at) throw new BadRequestError('No deletion is pending for this account.');
    if (tenant.deletion_scheduled_at <= new Date()) {
      throw new BadRequestError('The deletion window has already passed and data has been removed.');
    }

    const ownerEmail = await this.findActiveOwner(tenantId);

    await db.transaction().execute(async (trx) => {
      await trx.updateTable('tenants').set({ deletion_scheduled_at: null }).where('id', '=', tenantId).execute();
      // Invoices restart, unless the workspace is also paused.
      await enqueueSubscriptionCollectionSync(trx, tenantId);

      if (ownerEmail?.email) {
        await this.mailService.enqueueMail(
          {
            to: ownerEmail.email,
            tenant_id: tenantId,
            subject: 'Your account deletion was canceled',
            text: `Hi ${ownerEmail.first_name},\n\nYour account deletion has been canceled. Your account and all data remain intact. You can sign back in at any time.`,
            html: html`<h2>Account deletion canceled</h2>
              <p>Hi ${ownerEmail.first_name},</p>
              <p>Your account deletion has been canceled. Your account and all data remain intact.</p>
              <p><a href="${env.appUrl}/signin">Sign back in</a> to continue using pplCRM.</p>`,
          },
          trx,
        );
      }
    });

    return { success: true };
  }

  public async getTenantAccountStatus(auth: IAuthKeyPayload) {
    const tenant = await this.getRepo()
      .db.selectFrom('tenants')
      .select(['deletion_scheduled_at', 'suspended_at', 'paused_at'])
      .where('id', '=', auth.tenant_id)
      .executeTakeFirst();

    if (!tenant) throw new NotFoundError('We couldn’t find this workspace.');

    return {
      deletion_scheduled_at: tenant.deletion_scheduled_at ?? null,
      suspended_at: tenant.suspended_at ?? null,
      paused_at: tenant.paused_at ?? null,
    };
  }

  /**
   * Mint the "undo the scheduled deletion" link token.
   *
   * SECURITY (M5): this used to be a bare HMAC of the tenant id — deterministic and
   * therefore PERMANENT. One leaked cancellation email (a forwarded message, a shared
   * inbox, a mail archive) was a capability to un-delete that account forever, and the
   * procedure that consumes it is unauthenticated. The expiry is now inside the signed
   * payload, so the link stops working on its own.
   */
  public makeDeletionCancelToken(tenantId: string, expiresAt?: Date): string {
    const expiry = expiresAt ?? new Date(Date.now() + DELETION_CANCEL_TOKEN_TTL_MS);
    const expiresMs = String(expiry.getTime());
    const mac = createHmac('sha256', env.sharedSecret).update(`cancel-deletion:${tenantId}:${expiresMs}`).digest('hex');
    return `${expiresMs}.${mac}`;
  }

  public async pauseTenant(auth: IAuthKeyPayload) {
    const db = this.getRepo().db;

    const tenant = await db
      .selectFrom('tenants')
      .select(['id', 'paused_at'])
      .where('id', '=', auth.tenant_id)
      .executeTakeFirst();

    if (!tenant) throw new NotFoundError('We couldn’t find this workspace.');
    if (tenant.paused_at) throw new BadRequestError('This account is already paused.');

    const ownerEmail = await this.findCaller(auth);

    await db.transaction().execute(async (trx) => {
      await trx.updateTable('tenants').set({ paused_at: new Date() }).where('id', '=', auth.tenant_id).execute();

      // Sign out all users immediately so the pause takes effect for active sessions
      await trx.deleteFrom('sessions').where('tenant_id', '=', auth.tenant_id).execute();

      // Stop Stripe invoices while the workspace is paused: the email below promises that (T1-1).
      await enqueueSubscriptionCollectionSync(trx, String(auth.tenant_id));

      if (ownerEmail?.email) {
        await this.mailService.enqueueMail(
          {
            to: ownerEmail.email,
            tenant_id: String(auth.tenant_id),
            subject: 'Your account has been paused',
            text: `Hi ${ownerEmail.first_name},\n\nYour account has been paused. Your data is preserved and billing has been paused. You can reactivate your account at any time by logging back in and visiting your account settings.`,
            html: html`<h2>Account paused</h2>
              <p>Hi ${ownerEmail.first_name},</p>
              <p>
                Your account has been paused as requested. Your data is safely preserved and you will not be billed
                during this period.
              </p>
              <p>
                You can reactivate your account at any time by signing back in and visiting your account settings.
              </p>`,
          },
          trx,
        );
      }
    });

    return { success: true };
  }

  public async resumeTenant(auth: IAuthKeyPayload) {
    const db = this.getRepo().db;

    const tenant = await db
      .selectFrom('tenants')
      .select(['id', 'paused_at'])
      .where('id', '=', auth.tenant_id)
      .executeTakeFirst();

    if (!tenant) throw new NotFoundError('We couldn’t find this workspace.');
    if (!tenant.paused_at) throw new BadRequestError('This account is not paused.');

    const ownerEmail = await this.findActiveOwner(auth.tenant_id);

    await db.transaction().execute(async (trx) => {
      await trx.updateTable('tenants').set({ paused_at: null }).where('id', '=', auth.tenant_id).execute();
      // Invoices restart on the same price and quantity, unless deletion is still scheduled (T1-1).
      await enqueueSubscriptionCollectionSync(trx, String(auth.tenant_id));

      if (ownerEmail?.email) {
        await this.mailService.enqueueMail(
          {
            to: ownerEmail.email,
            tenant_id: String(auth.tenant_id),
            subject: 'Your account has been reactivated',
            text: `Hi ${ownerEmail.first_name},\n\nYour account has been successfully reactivated. Welcome back!`,
            html: html`<h2>Account reactivated</h2>
              <p>Hi ${ownerEmail.first_name},</p>
              <p>Your account has been reactivated. Everything is back to normal. Welcome back!</p>`,
          },
          trx,
        );
      }
    });

    return { success: true };
  }

  public async scheduleAccountDeletion(auth: IAuthKeyPayload) {
    const repo = this.getRepo();
    const user = await repo.getOneBy('id', { tenant_id: auth.tenant_id, value: auth.user_id });
    if (!user) throw new NotFoundError('We couldn’t find that user. They may have been deleted.');
    const authUser = user as AuthUsersType;
    const deletionDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

    const deletionDay = formatZonedDate(deletionDate, await loadTenantTimeZone(repo.db, auth.tenant_id));

    await repo.transaction().execute(async (trx) => {
      await this.assertAnotherUserCanSignIn(auth.tenant_id, String(authUser.id), trx);

      await trx
        .updateTable('authusers')
        .set({ deletion_scheduled_at: deletionDate })
        .where('id', '=', authUser.id)
        .execute();

      await this.userAdmin.ensureAtLeastOneOwner(auth.tenant_id, trx, String(authUser.id));

      await this.mailService.enqueueMail(
        {
          to: authUser.email,
          tenant_id: auth.tenant_id,
          subject: 'Your account is scheduled for deletion',
          text: `Hi ${authUser.first_name},\n\nYour account has been scheduled for deletion on ${deletionDay}.\n\nIf this was a mistake, you can cancel the deletion at any time before this date by signing back in.`,
          html: html`<h2>Account scheduled for deletion</h2>
            <p>Hi ${authUser.first_name},</p>
            <p>
              As requested, your pplCRM account has been scheduled for permanent deletion on
              <strong>${deletionDay}</strong>.
            </p>
            <p>
              Your sign-in and personal details (email, name, credentials) will be permanently removed. Work you
              contributed to your organization's workspace stays with that workspace, attributed to "Deleted user". If
              you change your mind, you can cancel this request at any time before the deletion date by simply signing
              back in.
            </p>
            <p class="warning">
              If you did not make this request, please sign in immediately to cancel the deletion and secure your
              account.
            </p>`,
        },
        trx,
      );
    });

    return { success: true, deletion_scheduled_at: deletionDate };
  }

  /**
   * Refuses when nobody else could open the workspace once this user is gone. The tenant row is
   * locked, so two users who schedule their deletion at the same moment cannot both pass. In demo
   * mode every other user is a sample with a password nobody knows, and invitations are blocked.
   *
   * NO KEY UPDATE, like AuthUserAdminService.lockForStaffChange: a renewal holds the user's row while it
   * inserts a session, which refers to the workspace. With FOR UPDATE the two would wait for each other.
   */
  private async assertAnotherUserCanSignIn(tenantId: string, userId: string, trx: Transaction<Models>): Promise<void> {
    const tenant = await trx
      .selectFrom('tenants')
      .select('demo_mode_at')
      .where('id', '=', tenantId)
      .forNoKeyUpdate()
      .executeTakeFirst();
    const other = await trx
      .selectFrom('authusers')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .where('id', '!=', userId)
      .where('deletion_scheduled_at', 'is', null)
      .where('deactivated_at', 'is', null)
      .where('deleted_at', 'is', null)
      .limit(1)
      .executeTakeFirst();
    if (tenant?.demo_mode_at != null || !other) {
      throw new BadRequestError(
        'You are the only person who can sign in to this workspace. Delete the workspace instead of your account.',
      );
    }
  }

  public async scheduleTenantDeletion(auth: IAuthKeyPayload, reauth?: ReauthProofType) {
    const db = this.getRepo().db;

    const tenant = await db
      .selectFrom('tenants')
      .select(['id', 'name', 'deletion_scheduled_at'])
      .where('id', '=', auth.tenant_id)
      .executeTakeFirst();

    if (!tenant) throw new NotFoundError('We couldn’t find this workspace.');
    if (tenant.deletion_scheduled_at) throw new BadRequestError('Account deletion is already scheduled.');

    await assertReauthenticated(auth, 'delete-workspace', reauth);

    const ownerEmail = await this.findCaller(auth);

    const deletionDate = new Date(Date.now() + WORKSPACE_DELETION_GRACE_DAYS * 24 * 60 * 60 * 1000);
    const cancelToken = this.makeDeletionCancelToken(String(auth.tenant_id));
    const cancelUrl = `${env.appUrl}/cancel-deletion?tid=${auth.tenant_id}&token=${cancelToken}`;
    const deletionDateStr = formatZonedDateTime(deletionDate, await loadTenantTimeZone(db, auth.tenant_id));

    await db.transaction().execute(async (trx) => {
      await trx
        .updateTable('tenants')
        .set({ deletion_scheduled_at: deletionDate })
        .where('id', '=', auth.tenant_id)
        .execute();

      // Invalidate every active session for the tenant so all users are signed out immediately
      await trx.deleteFrom('sessions').where('tenant_id', '=', auth.tenant_id).execute();

      // No invoices during the days in which the deletion can still be cancelled.
      await enqueueSubscriptionCollectionSync(trx, String(auth.tenant_id));

      if (ownerEmail?.email) {
        await this.mailService.enqueueMail(
          {
            to: ownerEmail.email,
            tenant_id: String(auth.tenant_id),
            subject: `Your account is scheduled for deletion in ${WORKSPACE_DELETION_GRACE_DAYS} days`,
            text: `Hi ${ownerEmail.first_name},\n\nYour organization account has been scheduled for permanent deletion. All data will be permanently removed on ${deletionDateStr}.\n\nChanged your mind? You have ${WORKSPACE_DELETION_GRACE_DAYS} days to cancel:\n${cancelUrl}\n\nIf you have a paid plan, its invoices are stopped during this time. They start again if you cancel the deletion.\n\nAfter that, all data will be permanently removed and cannot be recovered.`,
            html: html`<h2>Account scheduled for deletion</h2>
              <p>Hi ${ownerEmail.first_name},</p>
              <p>
                Your organization account has been scheduled for permanent deletion on
                <strong>${deletionDateStr}</strong>. All data associated with your account (contacts, emails, campaigns,
                and everything else) will be permanently and irreversibly removed.
              </p>
              <p>
                <strong>Changed your mind?</strong> You have ${WORKSPACE_DELETION_GRACE_DAYS} days to cancel this
                request:
              </p>
              <div class="btn-container">
                <a href="${cancelUrl}" class="btn">Cancel account deletion</a>
              </div>
              <p>
                If you have a paid plan, its invoices are stopped during this time. They start again if you cancel the
                deletion.
              </p>
              <p class="warning">
                After those ${WORKSPACE_DELETION_GRACE_DAYS} days, all data will be permanently deleted and cannot be
                recovered.
              </p>`,
          },
          trx,
        );
      }
    });

    return { success: true };
  }

  /** The owner who made the request, for the emails about something only an owner can do. */
  private findCaller(auth: IAuthKeyPayload) {
    return this.getRepo()
      .db.selectFrom('authusers')
      .select(['email', 'first_name'])
      .where('tenant_id', '=', auth.tenant_id)
      .where('id', '=', auth.user_id)
      .executeTakeFirst();
  }

  /** The longest-standing owner who can still sign in, for requests that an owner need not have made. */
  private findActiveOwner(tenantId: string) {
    return this.getRepo()
      .db.selectFrom('authusers')
      .select(['email', 'first_name'])
      .where('tenant_id', '=', tenantId)
      .where('role', '=', 'owner')
      .where('deleted_at', 'is', null)
      .where('deactivated_at', 'is', null)
      .orderBy('id')
      .limit(1)
      .executeTakeFirst();
  }
}
