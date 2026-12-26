import type { PcStatusType } from '@uxcommon/components/status-badge/status-badge';
import { canChangeAnotherUsersEmail, isEmailChangePending, isPrivilegedRole } from '../../../../../../libs/common/src';
import type { EmailChangeTarget } from '../../../../../../libs/common/src';
import type { DateFormatService } from '../../shared/services/date-format.service';

/** The part of `DateFormatService` these texts need. */
type UserDates = Pick<DateFormatService, 'format'>;

/**
 * Lifecycle/role derivations shared by the Users list and the user detail page,
 * so the two surfaces can never disagree about what "Deactivated" or a locked
 * role means. Date fields accept ISO strings (list rows) or Dates (detail).
 */
export interface UserStatusSource {
  verified: boolean;
  deletion_scheduled_at?: string | Date | null;
  deactivated_at?: string | Date | null;
  /** Set while the user confirms a new email address. They are unverified then, but not a new invitation. */
  previous_email?: string | null;
}

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Admin-deactivated OR self-scheduled deletion: either way the account is out of service. */
export function userIsDeactivated(u: UserStatusSource): boolean {
  return !!u.deactivated_at || !!u.deletion_scheduled_at;
}

/** Has not accepted the invitation yet. */
export function userIsInvited(u: UserStatusSource): boolean {
  return !u.verified && !isEmailChangePending(u) && !userIsDeactivated(u);
}

export function userStatus(u: UserStatusSource): { label: string; tone: PcStatusType } {
  if (userIsDeactivated(u)) return { label: 'Deactivated', tone: 'ghost' };
  if (userIsInvited(u)) return { label: 'Invited', tone: 'warning' };
  if (!u.verified) return { label: 'Confirming new email', tone: 'warning' };
  return { label: 'Active', tone: 'success' };
}

/**
 * Why this user's role can't be changed — null when it can. Doubles as the visible reason (§2 explained-disabled).
 * `targetRole` is their `effectiveAuthRole`, as everywhere on these pages.
 */
export function userRoleLockReason(opts: {
  isSelf: boolean;
  callerRole: string | null | undefined;
  targetRole: string | null | undefined;
  deactivated: boolean;
}): string | null {
  if (opts.isSelf) return "You can't change your own role";
  if (opts.deactivated) return 'Deactivated accounts keep their role';
  if (opts.callerRole === 'admin' && opts.targetRole === 'owner') return "Only an owner can change an owner's role";
  return null;
}

/**
 * Why the signed-in admin or owner can't edit this account's sign-in email — null when they can.
 * Doubles as the visible reason (§2 explained-disabled).
 *
 * The decision is the server's rule (`canChangeAnotherUsersEmail`, shared from libs/common, and
 * enforced in `AuthController.updateUser`): only the account holder changes a sign-in email,
 * except that an admin or owner may correct the address on an invitation that was never
 * accepted, unless the invited account is itself an admin or owner. This function only picks
 * the wording.
 */
export function userEmailLockReason(opts: {
  isSelf: boolean;
  callerRole: string | null | undefined;
  target: EmailChangeTarget;
}): string | null {
  if (opts.isSelf) return null;
  const { target } = opts;
  if (canChangeAnotherUsersEmail(target)) return null;
  if (isEmailChangePending(target)) {
    return 'An email change is waiting to be verified. Only the account holder can change or cancel it, from their own profile.';
  }
  if (target.verified === false && isPrivilegedRole(target.role)) {
    // Same condition as the page's delete action: an admin can't remove an owner's account.
    const callerCanDelete = !(opts.callerRole === 'admin' && target.role === 'owner');
    return callerCanDelete
      ? "The email on an admin or owner invitation can't be edited. To use another address, delete this user and invite them again."
      : "The email on an owner invitation can't be edited. An owner can delete this user and invite them again.";
  }
  return 'Only the account holder can change this email address, from their own profile.';
}

/**
 * Why no password reset can be sent to this user, or null when it can. Doubles as the visible reason
 * (§2 explained-disabled).
 */
export function userPasswordResetLockReason(opts: {
  callerRole: string | null | undefined;
  targetRole: string | null | undefined;
  target: UserStatusSource;
}): string | null {
  if (opts.callerRole === 'admin' && opts.targetRole === 'owner') {
    return 'Only an owner can send an owner a password reset';
  }
  if (userIsDeactivated(opts.target)) return 'Reactivate this user before you send a password reset';
  // The reset would also end the invitation link that they still have.
  if (userIsInvited(opts.target)) return 'This user has not accepted the invitation yet. Resend the invite instead';
  return null;
}

/** Roles the caller may assign; includes the target's current role so the select never shows blank. */
export function userRoleOptions(
  callerRole: string | null | undefined,
  targetRole: string | null | undefined,
): string[] {
  const options = callerRole === 'owner' ? ['owner', 'admin', 'user', 'viewer'] : ['admin', 'user', 'viewer'];
  if (targetRole && !options.includes(targetRole)) return [targetRole, ...options];
  return options;
}

export function userShortDate(value: string | Date | null | undefined, dates: UserDates): string {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return dates.format(date, 'short');
}

export function userRelativeTime(value: string | Date, dates: UserDates): string {
  const date = value instanceof Date ? value : new Date(value);
  const diff = Date.now() - date.getTime();
  if (Number.isNaN(diff)) return '—';
  if (diff < MINUTE) return 'Just now';
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)} min ago`;
  if (diff < DAY) return `${Math.floor(diff / HOUR)}h ago`;
  if (diff < 2 * DAY) return 'Yesterday';
  return userShortDate(date, dates);
}

/** "Last active" cell/fact: invited accounts show when the invite went out instead of a dash. */
export function userLastActiveLabel(
  u: UserStatusSource & { created_at?: string | Date | null; last_active_at?: string | Date | null },
  dates: UserDates,
): string {
  if (userIsInvited(u)) {
    const sent = userShortDate(u.created_at, dates);
    return sent ? `Invite sent ${sent}` : 'Invite sent';
  }
  if (!u.last_active_at) return '—';
  return userRelativeTime(u.last_active_at, dates);
}
