import { Component, OnInit, inject, signal, DestroyRef } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { CampaignContextService } from '../../../services/campaign-context.service';
import { TRPCService } from '../../../services/api/trpc-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { mailboxConnectErrorMessage } from '../mailbox-connect-error';

/** Failed status checks in a row after which polling stops and the buttons are enabled again. */
const MAX_POLL_FAILURES = 3;

@Component({
  selector: 'pc-google-sync-settings',
  imports: [Icon],
  templateUrl: './google-sync-settings.html',
})
export class GoogleSyncSettings extends TRPCService<unknown> implements OnInit {
  private readonly alertSvc = inject(AlertService);
  private readonly route = inject(ActivatedRoute);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly campaignContext = inject(CampaignContextService);

  /** Campaigns §15 — a mailbox connection belongs to the active context. */
  private campaignId(): string {
    const id = this.campaignContext.activeCampaignId();
    if (!id) throw new Error('No active campaign selected');
    return id;
  }

  protected readonly status = signal<{
    /** False when the server has no Google OAuth credentials (sync is optional per deployment). */
    configured?: boolean;
    connected: boolean;
    googleEmail: string | null;
    syncedAt: Date | string | null;
    syncing?: boolean;
    lastSyncError?: string | null;
    lastSyncErrorAt?: Date | string | null;
    /** True when the provider refuses the stored permission and the user must connect again. */
    needsReconnect?: boolean;
  } | null>(null);
  protected readonly isLoading = signal(true);
  protected readonly isConnecting = signal(false);
  protected readonly isSyncing = signal(false);
  protected readonly connectError = signal<string | null>(null);
  protected readonly lastSyncResult = signal<{ inserted: number } | null>(null);
  private pollingTimer: ReturnType<typeof setInterval> | null = null;

  constructor() {
    super();
    this.destroyRef.onDestroy(() => this.stopPollingStatus());
  }

  public ngOnInit(): void {
    void this.loadOnInit();
  }

  private async loadOnInit(): Promise<void> {
    // Connections are per-campaign, so the active context must be resolved first.
    await this.campaignContext.ensureLoaded();

    // Handle OAuth redirect result (google_connected or google_error query params)
    const params = this.route.snapshot.queryParamMap;
    if (params.has('google_connected')) {
      this.alertSvc.showSuccess('Google account connected.');
    } else if (params.has('google_error')) {
      // Fixed text only: the code comes from the URL, which anyone can craft.
      this.connectError.set(mailboxConnectErrorMessage(params.get('google_error') ?? '', 'Google'));
    }

    await this.loadStatus();
  }

  protected async connect() {
    this.isConnecting.set(true);
    this.connectError.set(null);
    try {
      const returnTo = window.location.pathname + window.location.search;
      const result = await this.api.googleSync.getAuthUrl.query({ campaignId: this.campaignId(), returnTo });
      window.location.href = result.url;
    } catch {
      this.connectError.set('Failed to initiate Google sign-in. Please try again.');
      this.isConnecting.set(false);
    }
  }

  protected async syncNow() {
    this.isSyncing.set(true);
    this.lastSyncResult.set(null);
    try {
      await this.api.googleSync.syncNow.mutate({ campaignId: this.campaignId() });
      await this.loadStatus();
    } catch {
      this.alertSvc.showError('Sync failed. Please try reconnecting your account.');
      this.isSyncing.set(false);
    }
  }

  protected async forceFullResync() {
    const confirmed = await this.dialogs.confirm({
      title: 'Re-sync recent mail',
      message:
        'This resets the sync position and pulls the last 48 hours again from scratch. Older messages already in your inbox are left alone. Continue?',
      variant: 'warning',
      confirmText: 'Re-sync',
    });
    if (!confirmed) return;

    this.isSyncing.set(true);
    this.lastSyncResult.set(null);
    try {
      const campaignId = this.campaignId();
      await this.api.googleSync.resetSync.mutate({ campaignId });
      await this.api.googleSync.syncNow.mutate({ campaignId });
      await this.loadStatus();
    } catch {
      this.alertSvc.showError('Failed to start re-sync. Please try again.');
      this.isSyncing.set(false);
    }
  }

  protected async disconnect() {
    const confirmed = await this.dialogs.confirm({
      title: 'Disconnect Google Suite',
      message: 'Are you sure you want to disconnect your Google Suite account?',
      variant: 'warning',
      confirmText: 'Disconnect',
    });
    if (!confirmed) return;

    const removeLocal = await this.dialogs.confirm({
      title: 'Delete synced emails',
      message: 'Would you also like to delete all locally stored emails that were synced from this account?',
      variant: 'danger',
      confirmText: 'Delete emails',
      cancelText: 'Keep Emails',
    });
    try {
      await this.api.googleSync.disconnect.mutate({ campaignId: this.campaignId(), removeLocalEmails: removeLocal });
      this.status.set({ connected: false, googleEmail: null, syncedAt: null });
      this.lastSyncResult.set(null);
      this.alertSvc.showSuccess('Google Suite account disconnected.');
    } catch {
      this.alertSvc.showError('Failed to disconnect. Please try again.');
    }
  }

  protected formatDate(date: Date | string | null) {
    if (!date) return 'Never';
    return new Date(date).toLocaleString();
  }

  private async loadStatus() {
    try {
      const s = await this.api.googleSync.getConnectionStatus.query({ campaignId: this.campaignId() });
      if (this.destroyRef.destroyed) return; // a timer started now would never be stopped
      this.status.set(s);
      if (s?.syncing) {
        this.isSyncing.set(true);
        this.startPollingStatus();
      } else {
        this.isSyncing.set(false);
        this.stopPollingStatus();
      }
    } catch (err) {
      console.error('Failed to load connection status:', err);
      this.isSyncing.set(false);
    } finally {
      this.isLoading.set(false);
    }
  }

  /** Status checks in a row that failed; polling stops at MAX_POLL_FAILURES. */
  private pollFailures = 0;

  private startPollingStatus() {
    if (this.pollingTimer) return;
    this.pollFailures = 0;
    this.pollingTimer = setInterval(() => void this.pollStep(), 4000);
  }

  private async pollStep(): Promise<void> {
    try {
      const s = await this.api.googleSync.getConnectionStatus.query({ campaignId: this.campaignId() });
      if (this.destroyRef.destroyed) return;
      this.pollFailures = 0;
      this.status.set(s);
      if (!s?.syncing) {
        this.isSyncing.set(false);
        this.stopPollingStatus();
        if (s?.needsReconnect) {
          this.alertSvc.showError('This Google Suite mailbox must be reconnected.');
        } else if (s?.lastSyncError) {
          this.alertSvc.showError('Google Suite mailbox sync finished with errors.');
        } else {
          this.alertSvc.showSuccess('Google Suite mailbox sync completed.');
        }
      }
    } catch (err) {
      if (this.destroyRef.destroyed) return;
      console.error('Error polling sync status:', err);
      // One failed check can be a network blip, so keep polling a few more times. Stopping at the
      // first failure left isSyncing on, with every button disabled until the page was reloaded.
      this.pollFailures++;
      if (this.pollFailures >= MAX_POLL_FAILURES) {
        this.stopPollingStatus();
        this.isSyncing.set(false);
        this.alertSvc.showError('The sync status could not be checked. Reload the page to see it.');
      }
    }
  }

  private stopPollingStatus() {
    if (this.pollingTimer) {
      clearInterval(this.pollingTimer);
      this.pollingTimer = null;
    }
  }
}
