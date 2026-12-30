import { Component, DestroyRef, ElementRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { Notice } from '@uxcommon/components/notice/notice';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { countOf, formatNumber } from '@uxcommon/number-text';
import { createRequestGuard } from '@uxcommon/request-guard';
import { form, required, email, disabled } from '@angular/forms/signals';
import {
  IAuthUserDetail,
  IUserStatsSnapshot,
  UpdateAuthUserType,
  authRoleLabel,
  effectiveAuthRole,
  isEmailChangePending,
} from '../../../../../../../libs/common/src';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { initialsOf } from '@uxcommon/components/user-avatar/user-avatar';
import { Icon } from '@uxcommon/components/icons/icon';
import { RecordActivities } from '@experiences/activity/ui/record-activities/record-activities';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { CampaignContextService } from '../../../services/campaign-context.service';
import { UserAdminService } from '../services/useradmin-service';
import { AuthService } from 'apps/frontend/src/app/auth/auth-service';
import { ReauthService } from 'apps/frontend/src/app/auth/reauth/reauth.service';
import { StatCard } from '@uxcommon/components/stat-card/stat-card';
import { StatusBadge } from '@uxcommon/components/status-badge/status-badge';
import { DetailLayout } from '@uxcommon/components/detail-layout/detail-layout';
import type { PcBreadcrumb } from '@uxcommon/components/breadcrumbs/breadcrumbs';
import { DetailItem } from '@uxcommon/components/detail-item/detail-item';
import { Input as PcInput } from '@uxcommon/components/input/input';
import { injectRecordNavigation } from '@frontend/services/record-navigation.service';
import { focusFirstInvalidField } from '@frontend/services/focus-first-invalid-field';
import { injectUnsavedChanges } from '@frontend/services/unsaved-changes-guard';
import { getServerErrorCode, getUserErrorMessage, loadFailureReason } from '../../../services/api/user-message';
import { changedValues } from '../../../shared/changed-values';
import { markSaved, showStoredValues } from '../../../shared/saved-form';
import {
  userEmailLockReason,
  userIsDeactivated,
  userIsInvited,
  userLastActiveLabel,
  userPasswordResetLockReason,
  userRoleLockReason,
  userRoleOptions,
  userShortDate,
  userStatus,
} from '../user-status';
import { PcDatePipe } from '../../../shared/pipes/pc-date.pipe';
import { PcDateTimePipe } from '../../../shared/pipes/pc-date-time.pipe';
import { DateFormatService } from '../../../shared/services/date-format.service';
import { RecordColumns } from '@uxcommon/components/record-columns/record-columns';
import { Section } from '@uxcommon/components/section/section';

/**
 * The one user page — view and edit in place, no separate edit route (approved design,
 * 2026-07-10 mockup). Rolodex records keep the view/edit split; account-ish pages
 * (Profile, Users) edit in place:
 * - identity fields save explicitly with narrated dirty state (the Profile-page idiom),
 * - role applies instantly with explained locks (the Users-list idiom),
 * - lifecycle actions (password reset, resend invite, deactivate/reactivate, delete)
 *   live where the doctrine puts them (§4).
 */
/** The page shows its own message, and only while the record is still wanted. */
const QUIET = { skipErrorHandler: true };

@Component({
  selector: 'pc-user-view',
  imports: [
    DetailItem,
    DetailLayout,
    Icon,
    Notice,
    PcDatePipe,
    PcDateTimePipe,
    PcInput,
    RecordActivities,
    RecordColumns,
    Section,
    StatCard,
    StatusBadge,
  ],
  templateUrl: './user-view.html',
})
export class UserViewComponent {
  readonly id = input.required<string>();

  protected readonly recordNav = injectRecordNavigation('user', this.id);

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly dates = inject(DateFormatService);
  private readonly alerts = inject(AlertService);
  private readonly router = inject(Router);
  private readonly users = inject(UserAdminService);
  private readonly auth = inject(AuthService);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly reauth = inject(ReauthService);
  private readonly campaignContext = inject(CampaignContextService);

  protected readonly _loading = createLoadingGate();
  private readonly _requestGuard = createRequestGuard(inject(DestroyRef));
  protected readonly error = signal<string | null>(null);
  protected readonly stats = signal<IUserStatsSnapshot | null>(null);
  protected readonly detail = signal<IAuthUserDetail | null>(null);

  /** The user on screen. While the next one loads, `id()` already names that next one. */
  protected readonly recordId = computed<string | null>(() => {
    const record = this.detail();
    return record?.id == null ? null : String(record.id);
  });

  protected readonly saving = signal(false);
  protected readonly resettingPassword = signal(false);
  protected readonly roleSaving = signal(false);
  /** One-shot saved flash on the role select after an instant-apply role change. */
  protected readonly roleFlash = signal(false);
  /** In-flight resend-invite / deactivate / reactivate action. */
  protected readonly lifecycleBusy = signal(false);

  protected readonly payload = signal({ email: '', first_name: '', last_name: '' });

  /**
   * Why the email field is locked for the signed-in user, or null when they may edit it. Only
   * the account holder changes a sign-in email; an admin or owner may correct the address on an
   * invitation that was never accepted. The server enforces this (it refuses the save) — the
   * lock only says so up front. Declared before `form`, whose `disabled()` rule reads it.
   */
  protected readonly emailLock = computed(() => {
    const user = this.detail();
    if (!user) return null;
    const me = this.auth.getUser();
    return userEmailLockReason({
      isSelf: me?.id != null && String(me.id) === this.recordId(),
      callerRole: me?.role ?? null,
      target: user,
    });
  });

  protected readonly form = form(this.payload, (p) => {
    required(p.email);
    email(p.email);
    required(p.first_name);
    disabled(p.email, () => this.emailLock() !== null);
  });

  protected readonly countOf = countOf;
  protected readonly unsavedChanges = injectUnsavedChanges(this.form, this.payload);

  protected readonly currentUserRole = computed(() => this.auth.getUser()?.role ?? null);
  protected readonly currentUserId = computed(() => {
    const id = this.auth.getUser()?.id;
    return id != null ? String(id) : null;
  });

  protected readonly isSelf = computed(() => this.recordId() !== null && this.recordId() === this.currentUserId());
  protected readonly isDeactivated = computed(() => {
    const user = this.detail();
    return !!user && userIsDeactivated(user);
  });
  protected readonly isInvited = computed(() => {
    const user = this.detail();
    return !!user && userIsInvited(user);
  });

  /** Their real role. While they confirm a new email address the stored one reads 'viewer'. */
  protected readonly targetRole = computed(() => {
    const user = this.detail();
    return user ? effectiveAuthRole(user) : null;
  });

  /** Admins may not manage owner accounts — only another owner can. */
  protected readonly canManageTarget = computed(
    () => !(this.currentUserRole() === 'admin' && this.targetRole() === 'owner'),
  );
  protected readonly canDelete = computed(() => !!this.detail() && !this.isSelf() && this.canManageTarget());
  protected readonly showDeactivateAction = computed(
    () => !!this.detail() && !this.isSelf() && this.canManageTarget() && !this.isDeactivated(),
  );

  protected readonly status = computed(() => {
    const user = this.detail();
    return user ? userStatus(user) : null;
  });

  protected readonly roleLabel = computed(() => authRoleLabel(this.targetRole()));

  protected readonly roleLock = computed(() => {
    const user = this.detail();
    if (!user) return null;
    return userRoleLockReason({
      isSelf: this.isSelf(),
      callerRole: this.currentUserRole(),
      targetRole: this.targetRole(),
      deactivated: this.isDeactivated(),
    });
  });

  /** Why this user cannot be sent a password reset, or null when they can. */
  protected readonly resetLock = computed(() => {
    const user = this.detail();
    if (!user) return null;
    return userPasswordResetLockReason({
      callerRole: this.currentUserRole(),
      targetRole: this.targetRole(),
      target: user,
    });
  });

  protected readonly roleChoices = computed(() => userRoleOptions(this.currentUserRole(), this.targetRole()));

  protected roleLabelFor(role: string): string {
    return authRoleLabel(role);
  }

  // Campaigns §15 — assignment select (instant-apply, same idiom as Role).
  protected readonly campaignSaving = signal(false);
  protected readonly campaignFlash = signal(false);
  protected readonly assignableCampaigns = computed(() =>
    this.campaignContext.campaigns().filter((c) => c.status === 'active'),
  );
  /**
   * What the select offers: the active campaigns, plus the ARCHIVED campaign this user is still
   * pinned to, labelled as such. Leaving it out made the control read "Office" while the pin kept
   * scoping the user to the archived campaign.
   */
  protected readonly campaignOptions = computed(() => {
    const active = this.assignableCampaigns();
    const assignedId = this.detail()?.campaign_id ?? null;
    if (!assignedId || active.some((c) => String(c.id) === String(assignedId))) return active;
    const archived = this.campaignContext.campaigns().find((c) => String(c.id) === String(assignedId));
    return archived ? [...active, { ...archived, name: `${archived.name} (archived)` }] : active;
  });
  /** Only worth showing once an election campaign exists alongside the office. */
  protected readonly showCampaignControl = computed(() => this.campaignOptions().length > 1);
  /** Admins/owners can work in every campaign, so the assignment doesn't scope them. */
  protected readonly targetIsCampaignScoped = computed(() => {
    const role = this.targetRole();
    return role !== 'admin' && role !== 'owner';
  });
  private campaignName(id: string | null): string {
    if (id == null) return 'Office';
    return this.campaignOptions().find((c) => String(c.id) === id)?.name ?? 'Office';
  }

  protected async changeCampaign(event: Event): Promise<void> {
    const select = event.target as HTMLSelectElement;
    const campaignId = select.value || null;
    const id = this.recordId();
    const user = this.detail();
    if (!id || !user || campaignId === (user.campaign_id ?? null)) return;
    // The name is read now: another user can be on screen when the answer arrives.
    const name = this.displayName();

    this.campaignSaving.set(true);
    try {
      await this.users.update(id, { campaign_id: campaignId } as UpdateAuthUserType);
      this.patchDetail(id, { campaign_id: campaignId });
      this.users.triggerRefresh();
      this.campaignFlash.set(true);
      const FLASH_MS = 1300;
      setTimeout(() => this.campaignFlash.set(false), FLASH_MS);
      this.alerts.showSuccess(`${name} now works in ${this.campaignName(campaignId)}`);
    } catch (err) {
      if (this.recordId() === id) select.value = user.campaign_id ?? '';
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t change the campaign. Try again.'));
    } finally {
      this.campaignSaving.set(false);
    }
  }

  protected readonly lastActiveLabel = computed(() => {
    const user = this.detail();
    return user ? userLastActiveLabel(user, this.dates) : '—';
  });

  /**
   * Lifecycle context strip in the Access card: names the limbo state and carries its one
   * next step (§3 offer the exit). Null for active accounts.
   */
  protected readonly lifecycleStrip = computed<{
    tone: 'warning' | 'ghost';
    text: string;
    action: 'resend' | 'reactivate' | null;
    actionLabel: string;
  } | null>(() => {
    const user = this.detail();
    if (!user) return null;
    const canAct = this.canManageTarget();
    if (user.deactivated_at) {
      const since = userShortDate(user.deactivated_at, this.dates);
      return {
        tone: 'ghost',
        text: `Deactivated${since ? ` ${since}` : ''}. Can't sign in`,
        action: canAct ? 'reactivate' : null,
        actionLabel: 'Reactivate user',
      };
    }
    if (user.deletion_scheduled_at) {
      const when = userShortDate(user.deletion_scheduled_at, this.dates);
      return {
        tone: 'ghost',
        text: `Deletion scheduled${when ? ` for ${when}` : ''}. Signing back in cancels it`,
        action: canAct ? 'reactivate' : null,
        actionLabel: 'Reactivate user',
      };
    }
    if (isEmailChangePending(user)) {
      return {
        tone: 'warning',
        text: `Has not confirmed ${user.email} yet. They can only view until they do`,
        action: null,
        actionLabel: '',
      };
    }
    if (!user.verified) {
      const sent = userShortDate(user.created_at, this.dates);
      return {
        tone: 'warning',
        text: `Invite sent${sent ? ` ${sent}` : ''}. Hasn't signed in yet`,
        action: canAct ? 'resend' : null,
        actionLabel: 'Resend invite',
      };
    }
    return null;
  });

  protected readonly displayName = computed(() => {
    const user = this.detail();
    if (!user) return '';
    const tokens = [user.first_name, user.last_name].filter((t) => !!t && t.trim().length > 0);
    const name = tokens.join(' ').trim();
    return name || user.email;
  });

  protected readonly initials = computed(() => (this.detail() ? initialsOf(this.displayName()) : null));

  protected readonly crumbs = computed<PcBreadcrumb[]>(() => [
    { label: 'Users', route: '/users' },
    { label: this.displayName() || 'User' },
  ]);

  protected readonly activityCards = computed(() => {
    const s = this.stats();
    if (!s) return [];
    return [
      {
        key: 'emails',
        title: 'Emails assigned',
        value: s.emails_assigned.total,
        subtitle: `${formatNumber(s.emails_assigned.open)} open · ${formatNumber(s.emails_assigned.closed)} closed`,
        asOf: null,
      },
      {
        key: 'contacts',
        title: 'Contacts added',
        value: s.contacts_added.total,
        subtitle: s.contacts_added.last_created_at ? 'Last new contact' : 'No contacts yet',
        asOf: s.contacts_added.last_created_at,
      },
      {
        key: 'imports',
        title: 'Files imported',
        value: s.files_imported.count,
        subtitle: countOf(s.files_imported.total_rows, 'person imported', 'people imported'),
        asOf: s.files_imported.last_activity_at,
      },
      {
        key: 'exports',
        title: 'Files exported',
        value: s.files_exported.count,
        subtitle: countOf(s.files_exported.total_rows, 'row exported', 'rows exported'),
        asOf: s.files_exported.last_activity_at,
      },
    ];
  });

  constructor() {
    effect(() => {
      const currentId = this.id();
      untracked(() => {
        if (!currentId) {
          this.error.set('We couldn’t tell which user this is. Open them again from the Users page.');
          return;
        }
        void this.load();
      });
    });
  }

  /** Route-level unsaved-changes guard (the edit form lives on this page now). */
  public canDeactivate(): Promise<boolean> {
    // save() never navigates on this page, so the guard can call it as-is.
    return this.unsavedChanges.confirmDiscardIfDirty(this.displayName() || 'this user', () => this.save());
  }

  protected async save(event?: Event): Promise<boolean> {
    event?.preventDefault();

    // The id and the values are read before the questions below: the page can move to another user
    // while one is open.
    const id = this.recordId();
    this.form().markAsTouched();
    if (this.form().invalid()) {
      focusFirstInvalidField(this.host.nativeElement);
      return false;
    }
    if (!id) return false;
    const user = this.detail();
    // Only what differs from the values on screen, so a change made elsewhere meanwhile is kept.
    const payload = changedValues(user ? this.toUpdate(this.formValues(user)) : null, this.toUpdate(this.payload()));
    const sent = this.payload();
    if (Object.keys(payload).length === 0) {
      this.form().reset();
      this.alerts.showInfo('There are no changes to save.');
      return true;
    }

    // Changing a teammate's email address ends every session they have open and refuses their
    // sign-in until they verify the new address. That is deliberate, but it used to happen behind
    // a plain "User updated" toast, so say it before it happens.
    const previousEmail = this.detail()?.email?.trim().toLowerCase() ?? '';
    const nextEmail = this.payload().email?.trim().toLowerCase() ?? '';
    // A locked email is never sent (see toUpdate), so there is nothing to confirm.
    const emailChanging = this.emailLock() === null && !!previousEmail && !!nextEmail && previousEmail !== nextEmail;
    const ownEmailChanging = emailChanging && this.isSelf();
    // Correcting the address on an invitation mails the new address a verification link only.
    // The activation link went to the old one, so name the next step.
    const correctedInvite = this.isInvited() && emailChanging;
    if (emailChanging && !ownEmailChanging) {
      const confirmed = await this.dialogs.confirm({
        title: 'Change this sign-in email?',
        message:
          `${this.displayName() || 'This user'} will be signed out everywhere and cannot sign in again ` +
          `until they open the verification email sent to ${nextEmail}.`,
        variant: 'warning',
        confirmText: 'Change email',
        cancelText: 'Keep current email',
        emphasizeCancel: true,
      });
      if (!confirmed) return false;
    }

    this.saving.set(true);
    try {
      const updated = ownEmailChanging
        ? await this.reauth.confirmEmailChange(nextEmail, (proof) => this.users.update(id, payload, proof))
        : await this.users.update(id, payload);
      // Null when the person closed the dialog instead of confirming.
      if (updated === null) return false;
      this.alerts.showSuccess(
        correctedInvite ? `Email updated. Use Resend invite to send the invitation to ${nextEmail}` : 'User updated',
      );
      this.users.triggerRefresh();
      if (this.recordId() === id) markSaved(this.form, this.payload, sent);
      // Known without the read below, which can fail: the next save compares with what is stored now.
      this.patchDetail(id, { ...sent, email: payload.email ?? user?.email ?? sent.email });
      await this.load(true);
      return true;
    } catch (err) {
      // Only a message: `error` replaces the form, and what was typed must stay in it.
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t update the user. Try again.'));
      return false;
    } finally {
      this.saving.set(false);
    }
  }

  protected resetForm() {
    const user = this.detail();
    if (!user) return;
    this.payload.set(this.formValues(user));
    this.form().reset();
  }

  /**
   * Role is instant-apply (same idiom as the Users list) so a role change never gets
   * tangled with unsaved identity edits. The detail signal is patched in place rather
   * than reloaded, to keep any in-progress form edits intact.
   */
  protected async changeRole(eventTarget: Event) {
    const select = eventTarget.target as HTMLSelectElement;
    const role = select.value;
    const id = this.recordId();
    const previousRole = this.targetRole();
    if (!role || !id || role === previousRole) return;
    const name = this.displayName();

    this.roleSaving.set(true);
    try {
      await this.users.update(id, { role } as UpdateAuthUserType);
      // The server stores the new role in both places while an email change waits.
      this.detail.update((d) =>
        d && String(d.id) === id ? { ...d, role, ...(isEmailChangePending(d) ? { previous_role: role } : {}) } : d,
      );
      this.users.triggerRefresh();
      this.flashRole();
      this.alerts.showSuccess(`Role updated. ${name} is now ${authRoleLabel(role)}`);
    } catch (err) {
      if (this.recordId() === id) select.value = previousRole ?? '';
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t change the role. Try again.'));
    } finally {
      this.roleSaving.set(false);
    }
  }

  protected async triggerPasswordReset() {
    const id = this.recordId();
    if (!id) return;
    const email = this.detail()?.email ?? 'the user';
    this.resettingPassword.set(true);
    try {
      await this.users.adminTriggerPasswordReset(id);
      this.alerts.showSuccess(`Password reset email sent to ${email}`);
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t send the password reset email. Try again.'));
    } finally {
      this.resettingPassword.set(false);
    }
  }

  protected async resendInvite() {
    const id = this.recordId();
    if (!id || this.lifecycleBusy()) return;
    const email = this.detail()?.email ?? 'the user';
    this.lifecycleBusy.set(true);
    try {
      await this.users.resendInvite(id);
      this.alerts.showSuccess(`Invitation email sent to ${email}`);
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t resend the invitation. Try again.'));
    } finally {
      this.lifecycleBusy.set(false);
    }
  }

  protected async deactivateUser() {
    const id = this.recordId();
    if (!id || this.lifecycleBusy()) return;
    const name = this.displayName();

    const confirmed = await this.dialogs.confirm({
      title: 'Deactivate user',
      message: `${name} won't be able to sign in until an admin or owner reactivates them. Their role and history are kept.`,
      variant: 'warning',
      confirmText: 'Deactivate user',
    });
    if (!confirmed) return;

    this.lifecycleBusy.set(true);
    try {
      await this.users.deactivate(id);
      this.patchDetail(id, { deactivated_at: new Date() });
      this.users.triggerRefresh();
      this.alerts.showSuccess(`${name} deactivated. They can no longer sign in`);
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t deactivate the user. Try again.'));
    } finally {
      this.lifecycleBusy.set(false);
    }
  }

  protected async reactivateUser() {
    const id = this.recordId();
    if (!id || this.lifecycleBusy()) return;
    const name = this.displayName();
    this.lifecycleBusy.set(true);
    try {
      const { nextSeatCost } = await this.users.getSeatUsage({ skipErrorHandler: true });
      if (nextSeatCost !== null) {
        const confirmed = await this.dialogs.confirm({
          title: 'Reactivate user',
          message: `All your seats are in use, so reactivating ${name} adds ${nextSeatCost}. We charge your card today for the rest of this billing period.`,
          variant: 'warning',
          confirmText: `Reactivate for ${nextSeatCost}`,
        });
        if (!confirmed) return;
      }
      await this.users.reactivate(id, nextSeatCost !== null);
      this.patchDetail(id, { deactivated_at: null, deletion_scheduled_at: null });
      this.users.triggerRefresh();
      this.alerts.showSuccess(`${name} reactivated. They can sign in again`);
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t reactivate the user. Try again.'));
    } finally {
      this.lifecycleBusy.set(false);
    }
  }

  protected async deleteUser() {
    // Read before the question: the page can move to another user while it is open.
    const id = this.recordId();
    if (!id || !this.canDelete()) return;

    const confirmed = await this.dialogs.confirm({
      title: 'Delete user',
      message: `Delete ${this.displayName()}? Their sign-in is removed permanently and cannot be undone. Their past contributions remain, shown as 'Deleted user'. To keep their history but block access, deactivate instead.`,
      variant: 'danger',
      confirmText: 'Delete user',
    });
    if (!confirmed) return;
    using _ = this._loading.begin();
    try {
      const success = await this.users.delete(id);
      if (!success) {
        throw new Error('User deletion is not supported');
      }
      // There is no user left to save, so leaving must not ask. Edits of another user stay.
      if (this.recordId() === id) this.form().reset();
      this.alerts.showSuccess('User deleted');
      await this.router.navigate(['/users']);
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t delete the user. Try again.'));
    }
  }

  protected formatAsOf(date: Date | null): string {
    return this.dates.formatDateTime(date, 'compact') || '—';
  }

  /** Show a saved change, unless another user is on screen by now. */
  private patchDetail(id: string, change: Partial<IAuthUserDetail>): void {
    if (this.recordId() === id) this.detail.update((d) => (d ? { ...d, ...change } : d));
  }

  /** @param keepEdits leave unsaved text in the fields when the same user is read again, after a save. */
  protected async load(keepEdits = false): Promise<void> {
    const id = this.id();
    const isCurrent = this._requestGuard.begin();
    using _ = this._loading.begin();
    this.error.set(null);
    try {
      const [user] = await Promise.all([
        this.users.getById(id, QUIET),
        this.campaignContext.ensureLoaded({ silent: true }),
      ]);
      if (!isCurrent()) return; // superseded — do not land stale data
      if (!keepEdits || this.recordId() !== id) this.form().reset();
      this.detail.set(user);
      this.stats.set(user.stats);
      showStoredValues(this.form, this.payload, this.formValues(user));
    } catch (err) {
      if (!isCurrent()) return;
      if (this.recordId() !== id) {
        // The address already names this user, so the previous one must not stay on screen.
        this.detail.set(null);
        this.form().reset(); // nothing of the previous user is left to save
        const code = getServerErrorCode(err);
        if (code === 'FORBIDDEN') {
          this.error.set(getUserErrorMessage(err, 'We couldn’t load this user.'));
        } else if (code !== 'NOT_FOUND') {
          // With nothing on screen the page says it itself, and offers to try again.
          this._loading.fail(loadFailureReason(err));
        }
        return;
      }
      this._loading.fail(loadFailureReason(err));
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t load the user. Refresh the page to try again.'));
    }
  }

  private formValues(user: IAuthUserDetail) {
    return {
      email: user.email,
      first_name: user.first_name,
      last_name: user.last_name ?? '',
    };
  }

  private toUpdate(raw: ReturnType<typeof this.formValues>): UpdateAuthUserType {
    const lastName = raw.last_name?.trim() ?? '';
    const identity = {
      first_name: raw.first_name?.trim() ?? '',
      last_name: lastName.length ? lastName : null,
    };
    // A locked email is not ours to send. Leaving it out also keeps a save made from a stale
    // page (the holder changed their email meanwhile) from asking to change it back.
    if (this.emailLock() !== null) return identity as UpdateAuthUserType;
    return { email: raw.email?.trim() ?? '', ...identity } as UpdateAuthUserType;
  }

  private flashRole(): void {
    this.roleFlash.set(true);
    const FLASH_MS = 1300;
    setTimeout(() => this.roleFlash.set(false), FLASH_MS);
  }
}
