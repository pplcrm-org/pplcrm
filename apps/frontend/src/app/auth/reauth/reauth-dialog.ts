import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormField, form, required } from '@angular/forms/signals';
import { Input } from '@uxcommon/components/input/input';
import { ModalShell } from '@uxcommon/components/modal-shell/modal-shell';
import { Notice } from '@uxcommon/components/notice/notice';
import { REAUTH_FAILED_REASON, type ReauthProofType } from '../../../../../../libs/common/src';

import { getServerErrorReason, getUserErrorMessage } from '../../services/api/user-message';
import { AuthService } from '../auth-service';
import { ReauthRequest, ReauthService } from './reauth.service';

/** The one dialog that asks for a password or a passkey before a protected change. See ReauthService. */
@Component({
  selector: 'pc-reauth-dialog',
  imports: [FormField, Input, ModalShell, Notice],
  templateUrl: './reauth-dialog.html',
})
export class ReauthDialog {
  private readonly auth = inject(AuthService);
  private readonly reauth = inject(ReauthService);

  protected readonly request = this.reauth.request;
  protected readonly open = computed(() => this.request() !== null);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly canUsePasskey = signal(false);

  protected readonly payload = signal({ password: '' });
  protected readonly form = form(this.payload, (p) => {
    required(p.password, { message: 'Enter your password.' });
  });

  /** The dialog was closed while a change was on its way to the server. */
  private closedWhileBusy = false;

  constructor() {
    effect(() => {
      const request = this.request();
      untracked(() => this.reset(request));
    });
  }

  protected async submitPassword(event: Event): Promise<void> {
    event.preventDefault();
    this.form().markAsTouched();
    if (this.form().invalid()) return;
    const { password } = this.payload();
    await this.attempt(() => Promise.resolve({ method: 'password', password }));
  }

  protected async usePasskey(): Promise<void> {
    const request = this.request();
    if (!request) return;
    await this.attempt(() => this.auth.getPasskeyProof(request.purpose));
  }

  protected onClosed(): void {
    if (this.busy()) this.closedWhileBusy = true;
    else this.request()?.cancel();
  }

  private async attempt(getProof: () => Promise<ReauthProofType>): Promise<void> {
    const request = this.request();
    if (!request || this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      let proof: ReauthProofType;
      try {
        proof = await getProof();
      } catch (err) {
        if (this.closedWhileBusy) request.cancel();
        else this.error.set(passkeyErrorMessage(err));
        return;
      }
      // Closed during the passkey prompt: nothing has been sent, so nothing is changed.
      if (this.closedWhileBusy) {
        request.cancel();
        return;
      }
      await request.attempt(proof);
    } catch (err) {
      if (getServerErrorReason(err) === REAUTH_FAILED_REASON && !this.closedWhileBusy) {
        this.error.set(getUserErrorMessage(err, 'We couldn’t confirm it’s you. Try again.'));
        this.clearPassword();
      } else {
        request.fail(err);
      }
    } finally {
      this.busy.set(false);
    }
  }

  private reset(request: ReauthRequest | null): void {
    this.closedWhileBusy = false;
    this.error.set(null);
    this.canUsePasskey.set(false);
    this.clearPassword();
    if (request) void this.offerPasskey(request);
  }

  private async offerPasskey(request: ReauthRequest): Promise<void> {
    const usable = await this.auth.canUsePasskey();
    if (this.request() === request) this.canUsePasskey.set(usable);
  }

  private clearPassword(): void {
    this.payload.set({ password: '' });
    this.form().reset();
  }
}

function passkeyErrorMessage(err: unknown): string {
  // What the browser throws when the prompt is cancelled or times out.
  if (err instanceof Error && err.name === 'NotAllowedError') {
    return 'The passkey check was cancelled. Try again, or enter your password.';
  }
  return getUserErrorMessage(err, 'The passkey check did not work. Try again, or enter your password.');
}
