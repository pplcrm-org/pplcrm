import { Component, OnInit, OnDestroy, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { Icon } from '@icons/icon';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { AuthLayoutComponent } from '../auth-layout';
import { TRPCService } from '../../services/api/trpc-service';
import { getUserErrorMessage, isTemporaryFailure } from '../../services/api/user-message';
import { AuthService } from '../auth-service';
import { PcDateTimePipe } from '../../shared/pipes/pc-date-time.pipe';

const MAX_SESSION_POLLS = 120;

@Component({
  selector: 'pc-cancel-deletion-page',
  imports: [RouterLink, AuthLayoutComponent, Icon, PcDateTimePipe],
  templateUrl: './cancel-deletion-page.html',
})
export class CancelDeletionPage extends TRPCService<any> implements OnInit, OnDestroy {
  private readonly route = inject(ActivatedRoute);
  protected readonly auth = inject(AuthService);

  private readonly _loading = createLoadingGate();
  protected readonly isLoading = this._loading.visible;
  protected readonly status = signal<'idle' | 'success' | 'retry' | 'error'>('idle');
  protected readonly errorMessage = signal('');
  protected readonly actionPending = signal(false);

  // Authenticated flow: user is logged in with a pending deletion
  protected readonly loggedInUser = this.auth.getUserSignal();
  protected get canCancel(): boolean {
    const role = this.loggedInUser()?.role;
    return role === 'admin' || role === 'owner';
  }
  protected get deletionDate(): Date | null {
    const d = this.loggedInUser()?.tenant_deletion_scheduled_at;
    return d ? new Date(d) : null;
  }

  // Token flow: arrived via email link (not logged in)
  private tenantId: string | null = null;
  private token: string | null = null;
  protected readonly isTokenFlow = signal(false);
  /** Ten minutes of checks. After that any click still finds out from the server. */
  private pollsLeft = MAX_SESSION_POLLS;
  private sessionPollInterval: ReturnType<typeof setInterval> | null = null;

  public ngOnInit(): void {
    void this.loadOnInit();
  }

  private async loadOnInit(): Promise<void> {
    this.tenantId = this.route.snapshot.queryParamMap.get('tid');
    this.token = this.route.snapshot.queryParamMap.get('token');

    if (this.tenantId && this.token) {
      // Email link flow — process immediately
      this.isTokenFlow.set(true);
      await this.cancelViaToken();
    } else if (this.auth.getUser()) {
      // Logged-in flow — poll every 5s so if the account is deleted while on this
      // page the session clears and the user is redirected to sign-in automatically.
      // Not while the tab is hidden: the next tick after it is shown does the check.
      this.sessionPollInterval = setInterval(() => {
        if (!document.hidden) void this.pollSession();
      }, 5000);
    }
  }

  public ngOnDestroy() {
    this.stopPolling();
  }

  private stopPolling(): void {
    if (this.sessionPollInterval) clearInterval(this.sessionPollInterval);
    this.sessionPollInterval = null;
  }

  private async pollSession(): Promise<void> {
    this.pollsLeft--;
    if (this.pollsLeft <= 0) this.stopPolling();
    // The account was deleted under us, so the session is already gone server-side. Drop the local
    // state rather than asking the server to sign us out: `signOut()` treats an unanswered request
    // as a failure and opens a dialog, and this poll runs every five seconds.
    if (await this.auth.hasSessionEnded()) {
      this.auth.discardSession();
    }
  }

  protected async cancelViaToken(): Promise<void> {
    const end = this._loading.begin();
    try {
      await this.api.auth.cancelTenantDeletionByToken.mutate({ tenantId: this.tenantId!, token: this.token! });
      this.status.set('success');
      // Refresh so authGuard doesn't re-redirect on subsequent navigation
      await this.auth.getCurrentUser().catch(() => null);
    } catch (err) {
      const temporary = isTemporaryFailure(err);
      this.status.set(temporary ? 'retry' : 'error');
      this.errorMessage.set(
        temporary
          ? 'We couldn’t confirm that the deletion is cancelled because of a connection or server problem. Try again in a moment.'
          : getUserErrorMessage(err, 'This link is invalid or the deletion window has already passed.'),
      );
    } finally {
      end();
    }
  }

  protected async cancelViaAuth() {
    this.actionPending.set(true);
    try {
      await this.api.auth.cancelTenantDeletion.mutate();
      // Refresh user so guard clears and we can navigate
      await this.auth.getCurrentUser();
      void this.router.navigate(['/']);
    } catch (err) {
      this.errorMessage.set(
        err instanceof Error && err.message ? err.message : 'Failed to cancel deletion. Please try again.',
      );
    } finally {
      this.actionPending.set(false);
    }
  }
}
