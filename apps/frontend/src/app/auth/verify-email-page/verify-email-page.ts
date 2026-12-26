import { Component, OnInit, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { Icon } from '@icons/icon';
import { createLoadingGate } from '@uxcommon/loading-gate';

import { AuthLayoutComponent } from 'apps/frontend/src/app/auth/auth-layout';
import { getUserErrorMessage, isTemporaryFailure } from '../../services/api/user-message';
import { AuthService } from '../auth-service';

@Component({
  selector: 'pc-verify-email',
  imports: [RouterLink, AuthLayoutComponent, Icon],
  templateUrl: './verify-email-page.html',
})
export class VerifyEmailPage implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly auth = inject(AuthService);

  private readonly _loading = createLoadingGate();
  protected readonly isLoading = this._loading.visible;

  protected readonly status = signal<'idle' | 'success' | 'retry' | 'error'>('idle');
  protected readonly errorMessage = signal<string>('');

  public ngOnInit(): void {
    void this.loadOnInit();
  }

  protected async loadOnInit(): Promise<void> {
    const code = this.route.snapshot.queryParamMap.get('code');

    if (!code) {
      this.status.set('error');
      this.errorMessage.set('This link is incomplete. Open the full link in your verification email.');
      return;
    }

    const end = this._loading.begin();
    this.status.set('idle');

    try {
      const result = await this.auth.verifyEmail({ code });
      if (result && result.success) {
        this.status.set('success');
      } else {
        this.status.set('error');
        this.errorMessage.set(
          'We couldn’t verify your email. The link may be invalid or expired. Sign in to get a new one.',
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
