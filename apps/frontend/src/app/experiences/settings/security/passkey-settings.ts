import { Component, OnInit, inject, signal } from '@angular/core';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { Icon } from '@icons/icon';
import { AuthService } from '../../../auth/auth-service';
import { ReauthService } from '../../../auth/reauth/reauth.service';
import { PcDatePipe } from '../../../shared/pipes/pc-date.pipe';
import { getUserErrorMessage, loadFailureReason } from '../../../services/api/user-message';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { LoadingBlock } from '@uxcommon/components/loading-block/loading-block';

interface PasskeyRow {
  id: string;
  friendly_name: string | null;
  device_type: string;
  backed_up: boolean;
  created_at: Date;
  editingName: boolean;
  pendingName: string;
}

@Component({
  selector: 'pc-passkey-settings',
  imports: [LoadFailed, LoadingBlock, Icon, PcDatePipe],
  templateUrl: './passkey-settings.html',
})
export class PasskeySettingsComponent implements OnInit {
  private readonly authService = inject(AuthService);
  private readonly alerts = inject(AlertService);
  private readonly dialog = inject(ConfirmDialogService);
  private readonly reauth = inject(ReauthService);

  protected readonly _loading = createLoadingGate();
  /** The list has been read once. Before that an empty list means nothing. */
  protected readonly loaded = this._loading.loaded;
  protected readonly failed = this._loading.failed;
  protected readonly reading = this._loading.active;
  protected readonly adding = signal(false);
  protected readonly passkeys = signal<PasskeyRow[]>([]);

  ngOnInit(): void {
    void this.loadPasskeys();
  }

  protected async loadPasskeys() {
    const end = this._loading.begin();
    try {
      const rows = (await this.authService.listPasskeys({ skipErrorHandler: true })) as any[];
      this.passkeys.set(
        rows.map((r) => ({
          id: String(r.id),
          friendly_name: r.friendly_name ?? null,
          device_type: r.device_type,
          backed_up: r.backed_up,
          created_at: new Date(r.created_at),
          editingName: false,
          pendingName: r.friendly_name ?? '',
        })),
      );
    } catch (err) {
      this._loading.fail(loadFailureReason(err));
      // Before the first answer the section says so itself, in place of the list.
      if (this.loaded()) {
        this.alerts.showError(
          getUserErrorMessage(err, 'We couldn’t load your passkeys. Refresh the page to try again.'),
        );
      }
    } finally {
      end();
    }
  }

  protected async addPasskey() {
    this.adding.set(true);
    try {
      const result = await this.reauth.confirmAddPasskey((proof) => this.authService.registerPasskey(proof));
      if (result?.verified) {
        this.alerts.showSuccess('Passkey added.');
        await this.loadPasskeys();
      }
    } catch (err) {
      if (!(err instanceof Error && err.name === 'NotAllowedError')) {
        this.alerts.showError(getUserErrorMessage(err, 'We couldn’t add the passkey. Try again.'));
      }
    } finally {
      this.adding.set(false);
    }
  }

  protected async deletePasskey(passkey: PasskeyRow) {
    const confirmed = await this.dialog.confirm({
      title: 'Remove passkey',
      message: `Remove "${passkey.friendly_name || 'this passkey'}"? You will no longer be able to sign in with it.`,
      variant: 'danger',
      confirmText: 'Remove',
      cancelText: 'Cancel',
    });
    if (!confirmed) return;
    try {
      await this.authService.deletePasskey(passkey.id);
      this.alerts.showSuccess('Passkey removed.');
      this.passkeys.update((list) => list.filter((p) => p.id !== passkey.id));
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t remove the passkey. Try again.'));
    }
  }

  protected startEditName(passkey: PasskeyRow) {
    this.passkeys.update((list) =>
      list.map((p) => (p.id === passkey.id ? { ...p, editingName: true, pendingName: p.friendly_name ?? '' } : p)),
    );
  }

  protected cancelEditName(passkey: PasskeyRow) {
    this.passkeys.update((list) => list.map((p) => (p.id === passkey.id ? { ...p, editingName: false } : p)));
  }

  protected updatePendingName(passkey: PasskeyRow, value: string) {
    this.passkeys.update((list) => list.map((p) => (p.id === passkey.id ? { ...p, pendingName: value } : p)));
  }

  protected async savePasskeyName(passkey: PasskeyRow) {
    const name = passkey.pendingName.trim();
    if (!name) return;
    try {
      await this.authService.updatePasskeyName(passkey.id, name);
      this.passkeys.update((list) =>
        list.map((p) => (p.id === passkey.id ? { ...p, friendly_name: name, editingName: false } : p)),
      );
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t rename the passkey. Try again.'));
    }
  }
}
