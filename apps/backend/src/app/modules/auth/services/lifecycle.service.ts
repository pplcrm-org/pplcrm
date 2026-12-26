import {
  workspaceDeletionScheduledEmail,
  workspaceKeptEmail,
  workspacePausedEmail,
  workspaceResumedEmail,
} from '../../../lib/mail/messages/workspace';
import { accountDeletionScheduledEmail, accountKeptEmail } from '../../../lib/mail/messages/account';
import { createHmac, timingSafeEqual } from 'crypto';
import type { Transaction } from 'kysely';
import { WORKSPACE_DELETION_GRACE_DAYS } from '../../../../../../../libs/common/src';
import type { IAuthKeyPayload, ReauthProofType } from '../../../../../../../libs/common/src';
import type { AuthUsersType, Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { env } from '../../../../env';
import { BadRequestError, NotFoundError } from '../../../errors/app-errors';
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
            ...accountKeptEmail({ firstName: authUser.first_name, signedIn: false }),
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
            ...workspaceKeptEmail({ firstName: ownerEmail.first_name }),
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
            ...workspaceKeptEmail({ firstName: ownerEmail.first_name }),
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
            ...workspacePausedEmail({ firstName: ownerEmail.first_name }),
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
            ...workspaceResumedEmail({ firstName: ownerEmail.first_name }),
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
          ...accountDeletionScheduledEmail({ firstName: authUser.first_name, day: deletionDay }),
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
            ...workspaceDeletionScheduledEmail({
              firstName: ownerEmail.first_name,
              when: deletionDateStr,
              graceDays: WORKSPACE_DELETION_GRACE_DAYS,
              cancelUrl,
            }),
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
