import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { Notice } from '@uxcommon/components/notice/notice';
import { StatusBadge } from '@uxcommon/components/status-badge/status-badge';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { Icon } from '@icons/icon';
import { WORKSPACE_DELETION_GRACE_DAYS } from '@common';
import { TRPCService } from '../../../services/api/trpc-service';
import { AuthService } from '../../../auth/auth-service';
import { ReauthService } from '../../../auth/reauth/reauth.service';
import { PcDatePipe } from '../../../shared/pipes/pc-date.pipe';
import { PcDateTimePipe } from '../../../shared/pipes/pc-date-time.pipe';
import { getUserErrorMessage, loadFailureReason } from '../../../services/api/user-message';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { LoadingBlock } from '@uxcommon/components/loading-block/loading-block';

export interface TenantAccountStatus {
  deletion_scheduled_at: Date | null;
  suspended_at: Date | null;
  paused_at: Date | null;
}

@Component({
  selector: 'pc-account-settings',
  imports: [Icon, LoadFailed, LoadingBlock, Notice, PcDatePipe, PcDateTimePipe, StatusBadge],
  templateUrl: './account-settings.html',
})
export class AccountSettingsComponent extends TRPCService<any> implements OnInit {
  private readonly alerts = inject(AlertService);
  private readonly dialog = inject(ConfirmDialogService);
  private readonly auth = inject(AuthService);
  private readonly reauth = inject(ReauthService);

  protected readonly _loading = createLoadingGate();
  protected readonly failed = this._loading.failed;
  protected readonly reading = this._loading.active;
  protected readonly actionPending = signal(false);
  /** The server lets only the owner pause or delete the workspace. Undoing either is open to admins. */
  protected readonly isOwner = computed(() => this.auth.getUserSignal()()?.role === 'owner');
  protected readonly status = signal<TenantAccountStatus | null>(null);

  ngOnInit(): void {
    void this.loadStatus();
  }

  protected async loadStatus() {
    using _ = this._loading.begin();
    try {
      const data = await this.api.auth.getTenantAccountStatus.query(undefined, {
        context: { skipErrorHandler: true },
      });
      this.status.set({
        deletion_scheduled_at: data.deletion_scheduled_at ? new Date(data.deletion_scheduled_at) : null,
        suspended_at: data.suspended_at ? new Date(data.suspended_at) : null,
        paused_at: data.paused_at ? new Date(data.paused_at) : null,
      });
    } catch (err) {
      this._loading.fail(loadFailureReason(err));
      // Before the first answer the section says so itself, in place of the status.
      if (this.status()) {
        this.alerts.showError(
          getUserErrorMessage(err, 'We couldn’t load your account status. Refresh the page to try again.'),
        );
      }
    }
  }

  protected async pauseAccount() {
    const confirmed = await this.dialog.confirm({
      title: 'Pause account',
      message:
        'Are you sure you want to pause your account? Your data will be preserved and billing paused, but all users will lose access until the account is reactivated.',
      variant: 'warning',
      confirmText: 'Pause',
      cancelText: 'Cancel',
    });
    if (!confirmed) return;

    this.actionPending.set(true);
    try {
      await this.api.auth.pauseTenant.mutate();
      // A sign-out that could not reach the server leaves the user on this page (it says so in
      // its own dialog), so give them the buttons back instead of a permanently pending page.
      const result = await this.auth.signOut();
      if (result.status === 'still-signed-in') this.actionPending.set(false);
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t pause your account. Try again.'));
      this.actionPending.set(false);
    }
  }

  protected async resumeAccount() {
    const confirmed = await this.dialog.confirm({
      title: 'Reactivate account',
      message: 'Reactivate your account? All users will regain access immediately.',
      variant: 'success',
      confirmText: 'Reactivate',
      cancelText: 'Cancel',
    });
    if (!confirmed) return;

    this.actionPending.set(true);
    try {
      await this.api.auth.resumeTenant.mutate();
      await this.loadStatus();
      this.alerts.showSuccess('Account reactivated. Welcome back!');
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t reactivate your account. Try again.'));
    } finally {
      this.actionPending.set(false);
    }
  }

  protected async deleteAccount() {
    // First confirmation — make scope crystal clear
    const firstConfirm = await this.dialog.confirm({
      title: 'Delete Entire Organization?',
      message:
        'This will permanently delete your entire organization: all users, contacts, emails, campaigns, imports, and every other piece of data. ' +
        'Every user in this account will lose access immediately.\n\n' +
        'If you only want to remove a single user, go to the Users page instead.',
      variant: 'danger',
      confirmText: 'Yes, delete the entire organization',
      cancelText: 'Cancel',
    });
    if (!firstConfirm) return;

    // Second confirmation — require typing "DELETE"
    const typed = await this.dialog.prompt({
      title: 'Type DELETE to confirm',
      message:
        'This cannot be undone. Your account will be queued for deletion and all users will be signed out immediately. ' +
        `You will have ${WORKSPACE_DELETION_GRACE_DAYS} days to cancel, either here or with the link sent to your email. ` +
        `If you have a paid plan, its invoices are stopped during this time and start again if you cancel the deletion.\n\nType DELETE to proceed.`,
      variant: 'danger',
      inputPlaceholder: 'DELETE',
      confirmText: 'Continue',
      cancelText: 'Cancel',
    });
    if (!typed || typed.trim() !== 'DELETE') {
      if (typed !== null) {
        this.alerts.showError('Type DELETE exactly to confirm. Nothing was deleted.');
      }
      return;
    }

    this.actionPending.set(true);
    try {
      const scheduled = await this.reauth.confirm(
        {
          purpose: 'delete-workspace',
          title: 'Confirm it’s you',
          message: 'You are scheduling this entire organization for deletion.',
          confirmText: 'Schedule deletion',
        },
        (reauth) => this.api.auth.scheduleTenantDeletion.mutate({ reauth }, { context: { skipErrorHandler: true } }),
      );
      if (!scheduled) {
        this.actionPending.set(false);
        return;
      }
      // All sessions are wiped server-side; this closes the one in this browser and redirects to
      // the sign-in page. If it cannot reach the server it says so and the user stays here, so
      // give them the buttons back.
      const result = await this.auth.signOut();
      if (result.status === 'still-signed-in') this.actionPending.set(false);
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t schedule the account deletion. Try again.'));
      this.actionPending.set(false);
    }
  }

  protected async cancelDeletion() {
    const confirmed = await this.dialog.confirm({
      title: 'Cancel account deletion',
      message: 'Cancel the scheduled deletion? Your account and all data will remain intact.',
      variant: 'info',
      confirmText: 'Cancel deletion',
      cancelText: 'Go Back',
    });
    if (!confirmed) return;

    this.actionPending.set(true);
    try {
      await this.api.auth.cancelTenantDeletion.mutate();
      await this.loadStatus();
      this.alerts.showSuccess('Account deletion cancelled. Your data is safe.');
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t cancel the deletion. Try again.'));
    } finally {
      this.actionPending.set(false);
    }
  }
}
