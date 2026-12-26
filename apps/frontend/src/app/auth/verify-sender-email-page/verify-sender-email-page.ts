import { Component, OnInit, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { Icon } from '@icons/icon';
import { createLoadingGate } from '@uxcommon/loading-gate';

import { AuthLayoutComponent } from 'apps/frontend/src/app/auth/auth-layout';
import { getUserErrorMessage, isTemporaryFailure } from '../../services/api/user-message';
import { SettingsService } from '../../experiences/settings/services/settings-service';

@Component({
  selector: 'pc-verify-sender-email',
  imports: [RouterLink, AuthLayoutComponent, Icon],
  templateUrl: './verify-sender-email-page.html',
})
export class VerifySenderEmailPage implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly settingsSvc = inject(SettingsService);

  private readonly _loading = createLoadingGate();
  protected readonly isLoading = this._loading.visible;

  protected readonly status = signal<'idle' | 'success' | 'retry' | 'error'>('idle');
  protected readonly errorMessage = signal<string>('');
  protected readonly verifiedEmail = signal<string>('');

  public ngOnInit(): void {
    void this.loadOnInit();
  }

  protected async loadOnInit(): Promise<void> {
    const token = this.route.snapshot.queryParamMap.get('token');

    if (!token) {
      this.status.set('error');
      this.errorMessage.set('This link is incomplete. Open the full link in your verification email.');
      return;
    }

    const end = this._loading.begin();
    this.status.set('idle');

    try {
      const result = await this.settingsSvc.verifySenderEmail(token);
      if (result && result.success) {
        this.status.set('success');
        this.verifiedEmail.set(result.email || '');
      } else {
        this.status.set('error');
        this.errorMessage.set(
          'This verification link no longer works. Request a new one under Workspace → Communications.',
        );
      }
    } catch (err) {
      const temporary = isTemporaryFailure(err);
      this.status.set(temporary ? 'retry' : 'error');
      this.errorMessage.set(
        temporary
          ? 'We couldn’t verify your email because of a connection or server problem. Try again in a moment.'
          : getUserErrorMessage(err, ''),
      );
    } finally {
      end();
    }
  }
}
