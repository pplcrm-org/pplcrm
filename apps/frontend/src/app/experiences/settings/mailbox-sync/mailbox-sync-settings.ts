import { getUserErrorMessage, loadFailureReason } from '@frontend/services/api/user-message';
import { Component, OnInit, inject, signal, DestroyRef, computed, effect, input, untracked } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { CampaignContextService } from '../../../services/campaign-context.service';
import { TRPCService } from '../../../services/api/trpc-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { mailboxCampaign } from '../mailbox-campaign';
import { mailboxConnectErrorMessage, type MailboxProviderName } from '../mailbox-connect-error';
import { mailboxReturnAddress } from '../mailbox-return-address';
import { DateFormatService } from '../../../shared/services/date-format.service';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { LoadingBlock } from '@uxcommon/components/loading-block/loading-block';
import { Notice } from '@uxcommon/components/notice/notice';
import { StatusBadge } from '@uxcommon/components/status-badge/status-badge';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { countOf } from '@uxcommon/number-text';
import { MailboxDisconnectDialog } from '../mailbox-disconnect-dialog';
import { MailboxProviderLogo } from './mailbox-provider-logo';

/** Failed status checks in a row after which polling stops and the buttons are enabled again. */
const MAX_POLL_FAILURES = 3;

interface MailboxStatus {
  /** False when the server has no OAuth credentials for the provider (sync is optional per deployment). */
  configured?: boolean;
  connected: boolean;
  /** The address of the connected mailbox. */
  email: string | null;
  syncedAt: Date | string | null;
  syncing?: boolean;
  lastSyncError?: string | null;
  lastSyncErrorAt?: Date | string | null;
  /** True when the provider refuses the stored permission and the user must connect again. */
  needsReconnect?: boolean;
  /** The mailbox this person signed in to and has not confirmed yet. Nothing of it is synced. */
  pending?: PendingMailbox | null;
}

interface PendingMailbox {
  id: string;
  email: string | null;
  /** The address is also this person's own pplCRM login. */
  isOwnLogin: boolean;
}

/** The connection of one campaign's mailbox with Google or Microsoft: connect, sync, disconnect. */
@Component({
  selector: 'pc-mailbox-sync-settings',
  imports: [Icon, LoadFailed, LoadingBlock, MailboxDisconnectDialog, MailboxProviderLogo, Notice, StatusBadge],
  templateUrl: './mailbox-sync-settings.html',
})
export class MailboxSyncSettings extends TRPCService implements OnInit {
  protected readonly countOf = countOf;
  private readonly dates = inject(DateFormatService);
  private readonly alertSvc = inject(AlertService);
  private readonly route = inject(ActivatedRoute);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly campaignContext = inject(CampaignContextService);

  public readonly provider = input.required<MailboxProviderName>();
  /** Names the provider in the address after a sign-in, and in the ids of the buttons. */
  protected readonly prefix = computed(() => (this.provider() === 'Google' ? 'google' : 'ms'));
  /** The campaign named by the link that opened the page, if any. */
  public readonly campaign = input<string>();
  /** Campaigns §15 — a mailbox connection belongs to one campaign: the linked one, else the selected one. */
  protected readonly target = mailboxCampaign(this.campaign);
  /** The campaign whose status is on screen. */
  private shownId: string | null = null;

  private get sync() {
    return this.provider() === 'Google' ? this.api.googleSync : this.api.msSync;
  }

  private async readStatus(options?: { context: { skipErrorHandler: boolean } }): Promise<MailboxStatus> {
    const campaignId = this.campaignId();
    if (this.provider() === 'Google') {
      const { googleEmail, ...rest } = await this.api.googleSync.getConnectionStatus.query({ campaignId }, options);
      return { ...rest, email: googleEmail };
    }
    const { msEmail, ...rest } = await this.api.msSync.getConnectionStatus.query({ campaignId }, options);
    return { ...rest, email: msEmail };
  }

  private campaignId(): string {
    const id = this.target()?.id;
    if (!id) throw new Error('Choose a campaign first.');
    return id;
  }

  protected readonly status = signal<MailboxStatus | null>(null);
  protected readonly isLoading = signal(true);
  /** Reads the status. A status that could not be read is not "not connected". */
  protected readonly statusLoad = createLoadingGate();
  protected readonly isConnecting = signal(false);
  /** The answer to "Is this the right mailbox?" is being saved. */
  protected readonly isAnswering = signal(false);
  protected readonly isSyncing = signal(false);
  protected readonly connectError = signal<string | null>(null);
  protected readonly lastSyncResult = signal<{ inserted: number } | null>(null);
  /**
   * The mailbox the open disconnect question is about: its campaign and the address the question names.
   * Kept from the moment the button was pressed, so the answer disconnects that mailbox even when the
   * page shows another campaign by then.
   */
  protected readonly disconnectAsked = signal<{ campaignId: string; address: string | null } | null>(null);
  private pollingTimer: ReturnType<typeof setInterval> | null = null;

  constructor() {
    super();
    this.destroyRef.onDestroy(() => this.stopPollingStatus());
    // A link to another campaign's mailbox was followed while this page was open.
    effect(() => {
      const id = this.target()?.id;
      if (id && this.shownId && id !== this.shownId) untracked(() => this.showOtherCampaign());
    });
  }

  private showOtherCampaign(): void {
    this.stopPollingStatus();
    this.status.set(null);
    this.connectError.set(null);
    this.lastSyncResult.set(null);
    this.isLoading.set(true);
    void this.loadStatus();
  }

  public ngOnInit(): void {
    void this.loadOnInit();
  }

  private async loadOnInit(): Promise<void> {
    // Handle OAuth redirect result (google_connected or google_error query params, or ms_… for Microsoft)
    const params = this.route.snapshot.queryParamMap;
    // The error is read first: the address can still hold an earlier success.
    if (params.has(`${this.prefix()}_error`)) {
      // Fixed text only: the code comes from the URL, which anyone can craft.
      this.connectError.set(mailboxConnectErrorMessage(params.get(`${this.prefix()}_error`) ?? '', this.provider()));
    } else if (params.has(`${this.prefix()}_connected`)) {
      this.alertSvc.showSuccess(`${this.provider()} account connected.`);
    }

    await this.loadStatus();
  }

  protected async connect() {
    this.isConnecting.set(true);
    this.connectError.set(null);
    try {
      const returnTo = mailboxReturnAddress();
      const result = await this.sync.getAuthUrl.query({ campaignId: this.campaignId(), returnTo });
      window.location.href = result.url;
    } catch {
      this.connectError.set(`We couldn’t open the ${this.provider()} sign-in page. Try again.`);
      this.isConnecting.set(false);
    }
  }

  /** Connect the mailbox on screen. Only now does its mail start to arrive in the team's inbox. */
  protected async confirmPending(pending: PendingMailbox): Promise<void> {
    await this.answerPending(async (campaignId) => {
      await this.sync.confirmConnection.mutate({ campaignId, pendingId: pending.id });
      this.alertSvc.showSuccess(`${this.provider()} account connected.`);
    }, 'We couldn’t connect the mailbox. Try again.');
  }

  protected async cancelPending(pending: PendingMailbox): Promise<void> {
    await this.answerPending(async (campaignId) => {
      await this.sync.cancelConnection.mutate({ campaignId, pendingId: pending.id });
    }, 'We couldn’t cancel the connection. Try again.');
  }

  private async answerPending(send: (campaignId: string) => Promise<void>, failed: string): Promise<void> {
    const campaignId = this.campaignId();
    this.isAnswering.set(true);
    try {
      await send(campaignId);
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, failed));
    }
    // Also after a failure: the sign-in may have expired or been replaced by a newer one.
    try {
      if (this.target()?.id === campaignId) await this.loadStatus();
    } finally {
      this.isAnswering.set(false);
    }
  }

  protected async syncNow() {
    this.isSyncing.set(true);
    this.lastSyncResult.set(null);
    try {
      await this.sync.syncNow.mutate({ campaignId: this.campaignId() });
      await this.loadStatus();
    } catch {
      this.alertSvc.showError('We couldn’t start the sync. Try again in a few minutes.');
      this.isSyncing.set(false);
    }
  }

  protected async forceFullResync() {
    // Read before the question: a link to another campaign's mailbox can be followed while it is open,
    // and the mailbox that is reset must be the one that was on screen when the button was pressed.
    const campaignId = this.campaignId();
    const shown = (): boolean => this.target()?.id === campaignId;
    const confirmed = await this.dialogs.confirm({
      title: 'Re-sync recent mail',
      message:
        'This resets the sync position and pulls the last 48 hours again from scratch. Older messages already in your inbox are left alone. Continue?',
      variant: 'warning',
      confirmText: 'Re-sync',
    });
    if (!confirmed) return;

    if (shown()) {
      this.isSyncing.set(true);
      this.lastSyncResult.set(null);
    }
    try {
      await this.sync.resetSync.mutate({ campaignId });
      await this.sync.syncNow.mutate({ campaignId });
      if (shown()) await this.loadStatus();
    } catch {
      this.alertSvc.showError('We couldn’t start the re-sync. Try again.');
      if (shown()) this.isSyncing.set(false);
    }
  }

  /** Remembers which mailbox the disconnect question is about, then asks it. */
  protected askDisconnect(dialog: MailboxDisconnectDialog): void {
    const campaignId = this.target()?.id;
    if (!campaignId) return;
    this.disconnectAsked.set({ campaignId, address: this.status()?.email ?? null });
    dialog.open();
  }

  protected async disconnect(deleteEmails: boolean): Promise<void> {
    const asked = this.disconnectAsked();
    if (!asked) return;
    this.disconnectAsked.set(null);
    try {
      await this.sync.disconnect.mutate({ campaignId: asked.campaignId, removeLocalEmails: deleteEmails });
      // The page may show another campaign's mailbox by now; that one is still connected.
      if (this.target()?.id === asked.campaignId) {
        this.status.set({ connected: false, email: null, syncedAt: null });
        this.lastSyncResult.set(null);
      }
      this.alertSvc.showSuccess(`${this.provider()} account disconnected.`);
    } catch {
      this.alertSvc.showError('We couldn’t disconnect the mailbox. Try again.');
    }
  }

  protected formatDate(date: Date | string | null) {
    return this.dates.formatDateTime(date, 'compact') || 'Never';
  }

  /** Also the Try again of a status that could not be read. */
  protected async loadStatus(): Promise<void> {
    // With nothing on screen the page itself says that the status could not be read.
    const context = { skipErrorHandler: this.status() === null };
    const end = this.statusLoad.begin();
    let campaignId = this.target()?.id ?? null;
    this.shownId = campaignId;
    try {
      // Connections are per-campaign, so the active context must be resolved first.
      await this.campaignContext.ensureLoaded({ silent: true });
      campaignId = this.target()?.id ?? null;
      this.shownId = campaignId;
      const s = await this.readStatus({ context });
      if (this.destroyRef.destroyed) return; // a timer started now would never be stopped
      if (campaignId !== this.shownId) return; // the page shows another campaign by now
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
      if (campaignId !== this.shownId) return;
      this.statusLoad.fail(loadFailureReason(err));
      this.isSyncing.set(false);
    } finally {
      end();
      if (campaignId === this.shownId) this.isLoading.set(false);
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
    const campaignId = this.shownId;
    try {
      const s = await this.readStatus();
      if (this.destroyRef.destroyed || campaignId !== this.shownId) return;
      this.pollFailures = 0;
      this.status.set(s);
      if (!s?.syncing) {
        this.isSyncing.set(false);
        this.stopPollingStatus();
        if (s?.needsReconnect) {
          this.alertSvc.showError(
            `${this.provider()} no longer gives pplCRM access to this mailbox. Reconnect it to receive new email here.`,
          );
        } else if (s?.lastSyncError) {
          this.alertSvc.showError(
            `The ${this.provider()} mailbox sync had errors, so some email may be missing. Try again in a few minutes.`,
          );
        } else {
          this.alertSvc.showSuccess(`${this.provider()} mailbox sync completed.`);
        }
      }
    } catch (err) {
      if (this.destroyRef.destroyed || campaignId !== this.shownId) return;
      console.error('Error polling sync status:', err);
      // One failed check can be a network blip, so keep polling a few more times. Stopping at the
      // first failure left isSyncing on, with every button disabled until the page was reloaded.
      this.pollFailures++;
      if (this.pollFailures >= MAX_POLL_FAILURES) {
        this.stopPollingStatus();
        this.isSyncing.set(false);
        this.alertSvc.showError('We couldn’t check the sync status. Reload the page to see it.');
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
