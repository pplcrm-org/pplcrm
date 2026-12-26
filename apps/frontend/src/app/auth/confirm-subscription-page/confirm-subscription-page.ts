import { Component, OnInit, inject, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { createLoadingGate } from '@uxcommon/loading-gate';

import { getUserErrorMessage, isTemporaryFailure } from '../../services/api/user-message';
import { PublicMessage } from '../../shared/components/public-page/public-message';
import { PublicPage } from '../../shared/components/public-page/public-page';
import { ConfirmSubscriptionService } from './confirm-subscription-service';

@Component({
  selector: 'pc-confirm-subscription',
  imports: [PublicMessage, PublicPage],
  templateUrl: './confirm-subscription-page.html',
})
export class ConfirmSubscriptionPage implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly confirmSvc = inject(ConfirmSubscriptionService);

  private readonly _loading = createLoadingGate();
  protected readonly isLoading = this._loading.visible;

  protected readonly status = signal<'idle' | 'success' | 'retry' | 'error'>('idle');
  protected readonly errorMessage = signal<string>('');
  /** Who the reader subscribed to. Empty until the server has said so. */
  protected readonly orgName = signal('');

  public ngOnInit(): void {
    void this.loadOnInit();
  }

  protected async loadOnInit(): Promise<void> {
    const token = this.route.snapshot.queryParamMap.get('token');

    if (!token) {
      this.status.set('error');
      this.errorMessage.set('This link is incomplete. Open the full link in your confirmation email.');
      return;
    }

    const end = this._loading.begin();
    this.status.set('idle');

    try {
      const result = await this.confirmSvc.confirmSubscription(token);
      if (result && result.success) {
        this.orgName.set(result.orgName ?? '');
        this.status.set('success');
      } else {
        this.status.set('error');
        this.errorMessage.set(
          'We couldn’t confirm your subscription. The link may be invalid or expired. Sign up again to get a new one.',
        );
      }
    } catch (err) {
      const temporary = isTemporaryFailure(err);
      this.status.set(temporary ? 'retry' : 'error');
      this.errorMessage.set(
        temporary
          ? 'We couldn’t confirm your subscription because of a connection or server problem. Try again in a moment.'
          : getUserErrorMessage(err, ''),
      );
    } finally {
      end();
    }
  }
}
