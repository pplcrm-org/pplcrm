import type { Transaction } from 'kysely';
import type {
  DataRegionChoice,
  IAuthKeyPayload,
  InviteAuthUserType,
  ReauthProofType,
  UpdateAuthUserType,
  getAllOptionsType,
  signInInputType,
  signUpInputType,
  TourStateType,
} from '../../../../../../libs/common/src';
import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import type { ActiveSessionRow } from './repositories/sessions.repo';
import { BaseController } from '../../lib/base.controller';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { StorageService } from '../../lib/storage.service';
import { EmailRepo } from '../emails/repositories/email.repo';
import { PersonsRepo } from '../persons/repositories/persons.repo';
import { UserProfiles } from '../userprofiles/repositories/userprofiles.repo';
import { AuthUsersRepo } from './repositories/authusers.repo';
import { SessionsRepo } from './repositories/sessions.repo';
import { TenantsRepo } from './repositories/tenants.repo';
import type { AuthServiceDeps } from './services/auth-service-base';
import { AuthLifecycleService } from './services/lifecycle.service';
import { AuthProfileService } from './services/profile.service';
import { AuthSessionService } from './services/session.service';
import { AuthSignUpService } from './services/sign-up.service';
import { AuthUserAdminService } from './services/user-admin.service';
import { AuthVerificationService } from './services/verification.service';

/**
 * The entry point for everything under `auth`. It owns the repositories and the one mail service,
 * and hands each call to the service that holds the code:
 *
 * - `services/sign-up.service.ts`: sign-up and workspace creation
 * - `services/session.service.ts`: sign-in, two-factor, token renewal, sessions
 * - `services/verification.service.ts`: email verification and password reset
 * - `services/user-admin.service.ts`: administering the workspace's users
 * - `services/profile.service.ts`: the signed-in user's own account
 * - `services/lifecycle.service.ts`: deleting or pausing an account or a workspace
 */
export class AuthController extends BaseController<'authusers', AuthUsersRepo> {
  private emailsRepo: EmailRepo = new EmailRepo();
  private mailService = new TransactionalEmailService({ defaultAudience: 'account' });
  private personsRepo: PersonsRepo = new PersonsRepo();
  private profiles: UserProfiles = new UserProfiles();
  private sessions: SessionsRepo = new SessionsRepo();
  private storage = new StorageService();
  private tenants: TenantsRepo = new TenantsRepo();

  private readonly lifecycleService: AuthLifecycleService;
  private readonly profileService: AuthProfileService;
  private readonly sessionService: AuthSessionService;
  private readonly signUpService: AuthSignUpService;
  private readonly userAdminService: AuthUserAdminService;
  private readonly verificationService: AuthVerificationService;

  constructor() {
    super(new AuthUsersRepo());

    // The same instances this controller holds, so every service shares them.
    const deps: AuthServiceDeps = {
      repo: this.getRepo(),
      emailsRepo: this.emailsRepo,
      mailService: this.mailService,
      personsRepo: this.personsRepo,
      profiles: this.profiles,
      sessions: this.sessions,
      storage: this.storage,
      tenants: this.tenants,
      userActivity: this.userActivity,
    };
    this.userAdminService = new AuthUserAdminService(deps);
    this.sessionService = new AuthSessionService(deps);
    this.verificationService = new AuthVerificationService(deps);
    this.profileService = new AuthProfileService(deps, this.userAdminService);
    this.lifecycleService = new AuthLifecycleService(deps, this.userAdminService);
    this.signUpService = new AuthSignUpService(deps, this.sessionService, this.verificationService, {
      // Through this controller's own member, so that replacing it on a controller instance
      // (specs do) also replaces what sign-up calls.
      enqueueTenantApprovalRequest: (trx, opts) => this.enqueueTenantApprovalRequest(trx, opts),
    });
  }

  public adminDeactivateUser(auth: IAuthKeyPayload, userId: string) {
    return this.userAdminService.adminDeactivateUser(auth, userId);
  }

  public adminReactivateUser(auth: IAuthKeyPayload, userId: string, confirmExtraSeat?: boolean) {
    return this.userAdminService.adminReactivateUser(auth, userId, confirmExtraSeat);
  }

  public adminResendInvite(auth: IAuthKeyPayload, userId: string) {
    return this.userAdminService.adminResendInvite(auth, userId);
  }

  public adminTriggerPasswordReset(auth: IAuthKeyPayload, userId: string) {
    return this.userAdminService.adminTriggerPasswordReset(auth, userId);
  }

  public cancelAccountDeletion(auth: IAuthKeyPayload) {
    return this.lifecycleService.cancelAccountDeletion(auth);
  }

  public cancelEmailChange(auth: IAuthKeyPayload) {
    return this.profileService.cancelEmailChange(auth);
  }

  public cancelTenantDeletion(auth: IAuthKeyPayload) {
    return this.lifecycleService.cancelTenantDeletion(auth);
  }

  public cancelTenantDeletionByToken(tenantId: string, token: string) {
    return this.lifecycleService.cancelTenantDeletionByToken(tenantId, token);
  }

  public currentUser(auth: IAuthKeyPayload) {
    return this.profileService.currentUser(auth);
  }

  public getTourState(auth: IAuthKeyPayload): Promise<TourStateType> {
    return this.profileService.getTourState(auth);
  }

  public setTourState(auth: IAuthKeyPayload, patch: Partial<TourStateType>): Promise<TourStateType> {
    return this.profileService.setTourState(auth, patch);
  }

  public deleteAvatar(auth: IAuthKeyPayload) {
    return this.profileService.deleteAvatar(auth);
  }

  public deleteUser(auth: IAuthKeyPayload, userId: string) {
    return this.userAdminService.deleteUser(auth, userId);
  }

  public dismissPasskeyPrompt(auth: IAuthKeyPayload) {
    return this.profileService.dismissPasskeyPrompt(auth);
  }

  public ensureAtLeastOneOwner(tenantId: string, trx: Transaction<Models>, excludeUserId?: string) {
    return this.userAdminService.ensureAtLeastOneOwner(tenantId, trx, excludeUserId);
  }

  public getAllUsers(auth: IAuthKeyPayload, options?: getAllOptionsType) {
    return this.userAdminService.getAllUsers(auth, options);
  }

  public getTenantAccountStatus(auth: IAuthKeyPayload) {
    return this.lifecycleService.getTenantAccountStatus(auth);
  }

  public getSeatUsage(auth: IAuthKeyPayload) {
    return this.userAdminService.getSeatUsage(auth);
  }

  public getUserById(auth: IAuthKeyPayload, id: string) {
    return this.userAdminService.getUserById(auth, id);
  }

  public getUsersList(auth: IAuthKeyPayload) {
    return this.userAdminService.getUsersList(auth);
  }

  public inviteUser(auth: IAuthKeyPayload, input: InviteAuthUserType) {
    return this.userAdminService.inviteUser(auth, input);
  }

  public makeDeletionCancelToken(tenantId: string, expiresAt?: Date): string {
    return this.lifecycleService.makeDeletionCancelToken(tenantId, expiresAt);
  }

  public pauseTenant(auth: IAuthKeyPayload) {
    return this.lifecycleService.pauseTenant(auth);
  }

  public renewAuthToken(refreshToken: string | undefined) {
    return this.sessionService.renewAuthToken(refreshToken);
  }

  public resendVerificationEmail(email: string) {
    return this.verificationService.resendVerificationEmail(email);
  }

  public resetPassword(plaintextPassword: string, code: string) {
    return this.verificationService.resetPassword(plaintextPassword, code);
  }

  public resumeTenant(auth: IAuthKeyPayload) {
    return this.lifecycleService.resumeTenant(auth);
  }

  public scheduleAccountDeletion(auth: IAuthKeyPayload) {
    return this.lifecycleService.scheduleAccountDeletion(auth);
  }

  public scheduleTenantDeletion(auth: IAuthKeyPayload, reauth?: ReauthProofType) {
    return this.lifecycleService.scheduleTenantDeletion(auth, reauth);
  }

  public sendPasswordResetEmail(email: string) {
    return this.verificationService.sendPasswordResetEmail(email);
  }

  public signIn(input: signInInputType, ipAddress?: string, userAgent?: string) {
    return this.sessionService.signIn(input, ipAddress, userAgent);
  }

  public signOut(auth: IAuthKeyPayload | null) {
    return this.sessionService.signOut(auth);
  }

  public listSessions(auth: IAuthKeyPayload): Promise<ActiveSessionRow[]> {
    return this.sessionService.listSessions(auth);
  }

  public revokeSession(auth: IAuthKeyPayload, id: string): Promise<{ success: true; was_current: boolean }> {
    return this.sessionService.revokeSession(auth, id);
  }

  public revokeOtherSessions(auth: IAuthKeyPayload): Promise<{ revoked: number }> {
    return this.sessionService.revokeOtherSessions(auth);
  }

  public checkWorkspaceAddress(address: string) {
    return this.signUpService.checkAddress(address);
  }

  public signUp(input: signUpInputType) {
    return this.signUpService.signUp(input);
  }

  public updateUser(auth: IAuthKeyPayload, id: string, data: UpdateAuthUserType, reauth?: ReauthProofType) {
    return this.profileService.updateUser(auth, id, data, reauth);
  }

  public uploadAvatar(auth: IAuthKeyPayload, input: { dataBase64: string; mimeType: string; filename: string }) {
    return this.profileService.uploadAvatar(auth, input);
  }

  public verify2FA(email: string, code: string, ipAddress?: string, userAgent?: string, rememberMe?: boolean) {
    return this.sessionService.verify2FA(email, code, ipAddress, userAgent, rememberMe);
  }

  public verifyEmail(code: string) {
    return this.verificationService.verifyEmail(code);
  }

  private enqueueTenantApprovalRequest(
    trx: Transaction<Models>,
    opts: {
      tenant_id: string;
      token: string;
      organization: string;
      first_name: string;
      email: string;
      data_region: DataRegionChoice;
    },
  ) {
    return this.signUpService.enqueueTenantApprovalRequest(trx, opts);
  }
}
