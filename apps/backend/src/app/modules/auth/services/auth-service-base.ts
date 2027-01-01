import type { AuthUsersType } from '../../../../../../../libs/common/src/lib/kysely.models';
import { ConflictError, NotFoundError } from '../../../errors/app-errors';
import { runAcrossTenants } from '../../../lib/tenant-context';
import { parseProfilePreferences } from '../../../lib/profile-preferences';
import type { StorageService } from '../../../lib/storage.service';
import type { TransactionalEmailService } from '../../../lib/mail/transactional-mail.service';
import type { UserActivityRepo } from '../../../lib/user-activity.repo';
import type { EmailRepo } from '../../emails/repositories/email.repo';
import type { PersonsRepo } from '../../persons/repositories/persons.repo';
import type { UserProfiles } from '../../userprofiles/repositories/userprofiles.repo';
import type { AuthUsersRepo } from '../repositories/authusers.repo';
import type { SessionsRepo } from '../repositories/sessions.repo';
import type { TenantsRepo } from '../repositories/tenants.repo';

/**
 * What every auth service shares. The controller builds this once from the repositories and
 * services it already owns and hands the same object to each service, so there is exactly one
 * instance of each: one mail service, one sessions repository, and so on.
 */
export interface AuthServiceDeps {
  readonly repo: AuthUsersRepo;
  readonly emailsRepo: EmailRepo;
  readonly mailService: TransactionalEmailService;
  readonly personsRepo: PersonsRepo;
  readonly profiles: UserProfiles;
  readonly sessions: SessionsRepo;
  readonly storage: StorageService;
  readonly tenants: TenantsRepo;
  readonly userActivity: UserActivityRepo;
}

/**
 * Base of the auth services: exposes the shared dependencies under the names the code used when it
 * all lived in `AuthController`, and holds the lookups that more than one service needs.
 */
export abstract class AuthServiceBase {
  protected readonly emailsRepo: EmailRepo;
  protected readonly mailService: TransactionalEmailService;
  protected readonly personsRepo: PersonsRepo;
  protected readonly profiles: UserProfiles;
  protected readonly sessions: SessionsRepo;
  protected readonly storage: StorageService;
  protected readonly tenants: TenantsRepo;
  protected readonly userActivity: UserActivityRepo;

  private readonly repo: AuthUsersRepo;

  constructor(deps: AuthServiceDeps) {
    this.repo = deps.repo;
    this.emailsRepo = deps.emailsRepo;
    this.mailService = deps.mailService;
    this.personsRepo = deps.personsRepo;
    this.profiles = deps.profiles;
    this.sessions = deps.sessions;
    this.storage = deps.storage;
    this.tenants = deps.tenants;
    this.userActivity = deps.userActivity;
  }

  protected getRepo(): AuthUsersRepo {
    return this.repo;
  }

  protected coerceBoolean(value: unknown): boolean {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return value !== 0;
    if (typeof value === 'string') return value === '1' || value.toLowerCase() === 'true';
    return false;
  }

  protected coerceDate(value: unknown): Date | null {
    if (!value) return null;
    if (value instanceof Date) return new Date(value.getTime());
    const date = new Date(value as string);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  /** Reads a single tenant configuration value from the settings key/value table. */
  protected async getTenantSetting(tenant_id: string | number | null | undefined, key: string): Promise<unknown> {
    if (tenant_id === null || tenant_id === undefined) return undefined;
    const row = await this.getRepo()
      .db.selectFrom('settings')
      .select('value')
      .where('tenant_id', '=', String(tenant_id))
      .where('key', '=', key)
      .executeTakeFirst();
    return row?.value;
  }

  // NOTE (SECURITY-REVIEW 4.7): `authusers.email` is UNIQUE globally, not per-tenant, and this lookup
  // is intentionally tenant-agnostic (sign-in has no tenant context yet). Consequence: one email
  // address belongs to exactly one tenant — a person cannot be a member of two organizations under
  // the same email. This is the current, intended product constraint; making email per-tenant would
  // be a schema-level change (drop the global unique, add UNIQUE(tenant_id, email), and thread a
  // tenant selector through sign-in).
  protected async getUserByEmail(email: string) {
    const user = (await this.getRepo().getByEmail(email)) as AuthUsersType;

    if (!user) {
      throw new NotFoundError('We couldn’t find that user. They may have been deleted.');
    }
    return user;
  }

  // Same lookup as getUserByEmail but returns null instead of throwing, for the pre-auth flows
  // (sign-in, 2FA) that must not reveal — via a distinct error code or path — whether an email
  // is registered. Callers equalize behavior for the found/not-found cases themselves.
  protected async getUserByEmailOrNull(email: string): Promise<AuthUsersType | null> {
    const user = (await this.getRepo().getByEmail(email)) as AuthUsersType | undefined;
    return user ?? null;
  }

  protected sanitizeUser(record: Record<string, unknown>) {
    const lastName: string =
      (record['last_name'] as string | null | undefined) ??
      (record['profile_last_name'] as string | null | undefined) ??
      (record['effective_last_name'] as string | null | undefined) ??
      ((record['profile'] as Record<string, unknown>)?.['last_name'] as string | null | undefined) ??
      '';

    let notificationPreferences = {
      mention_in_comment: true,
      mention_in_comment_in_app: true,
      task_assigned: true,
      task_assigned_in_app: true,
      task_due: true,
      task_due_in_app: true,
      person_assigned: true,
      person_assigned_in_app: true,
      email_assigned: true,
      email_assigned_in_app: true,
      export_ready: true,
      export_ready_in_app: true,
      statements_ready: true,
      statements_ready_in_app: true,
      donor_pledge_cancelled: true,
      donor_pledge_cancelled_in_app: true,
      donor_pledge_failed: true,
      donor_pledge_failed_in_app: true,
      import_summary: true,
      companion_approval_sms: true,
    };

    const rawPreferences = (record['profile'] as Record<string, unknown>)?.['preferences'] ?? record['preferences'];
    const parsedPreferences = parseProfilePreferences(rawPreferences);
    if (parsedPreferences?.notifications) {
      notificationPreferences = {
        ...notificationPreferences,
        ...parsedPreferences.notifications,
      };
    }

    return {
      id: record['id'] != null ? String(record['id']) : '',
      email: (record['email'] as string | null | undefined) ?? '',
      first_name: (record['first_name'] as string | null | undefined) ?? '',
      last_name: lastName,
      role: record['role'] != null ? String(record['role']) : null,
      campaign_id: record['campaign_id'] != null ? String(record['campaign_id']) : null,
      // Lives on the profile, not authusers — a flat row (the users list) simply has no mobile.
      mobile:
        (((record['profile'] as Record<string, unknown>)?.['mobile'] ?? record['mobile']) as
          string | null | undefined) ?? null,
      verified: this.coerceBoolean(record['verified']),
      email_verified: this.coerceBoolean(record['verified']),
      two_factor_enabled: this.coerceBoolean(record['two_factor_enabled']),
      deletion_scheduled_at: this.coerceDate(record['deletion_scheduled_at']),
      deactivated_at: this.coerceDate(record['deactivated_at']),
      last_active_at: this.coerceDate(record['last_active_at']),
      created_at: this.coerceDate(record['created_at']),
      updated_at: this.coerceDate(record['updated_at']),
      previous_email: (record['previous_email'] as string | null | undefined) ?? null,
      previous_role: (record['previous_role'] as string | null | undefined) ?? null,
      notification_preferences: notificationPreferences,
    };
  }

  /**
   * An email address belongs to one account in all of pplCRM (`authusers_email_key`), so the lookup
   * reads every workspace: inside a request it would otherwise see the caller's workspace only, and
   * the insert would then fail on the constraint. Only whether a row exists is read.
   */
  protected async verifyUserDoesNotExist(email: string) {
    const exists = await runAcrossTenants(() => this.getRepo().existsByEmail(email));
    if (exists) {
      throw new ConflictError(EMAIL_HAS_ACCOUNT_MESSAGE);
    }
  }

  /**
   * Runs a write of an account's email address. The lookup before it cannot rule out that another
   * request takes the address in between; the database then refuses the write, which is a conflict
   * with `message` and not a fault.
   */
  protected async refusingTakenEmail<T>(message: string, write: () => Promise<T>): Promise<T> {
    try {
      return await write();
    } catch (err) {
      if (isEmailTakenViolation(err)) throw new ConflictError(message, undefined, { cause: err });
      throw err;
    }
  }
}

export const EMAIL_HAS_ACCOUNT_MESSAGE = 'An account with this email already exists. Did you want to sign in?';

const UNIQUE_VIOLATION_CODE = '23505';
const AUTHUSERS_EMAIL_CONSTRAINT = 'authusers_email_key';

/** Whether `err` is the database refusing a second account with the same email address. */
export function isEmailTakenViolation(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const code: unknown = 'code' in err ? err.code : undefined;
  const constraint: unknown = 'constraint' in err ? err.constraint : undefined;
  return code === UNIQUE_VIOLATION_CODE && constraint === AUTHUSERS_EMAIL_CONSTRAINT;
}
