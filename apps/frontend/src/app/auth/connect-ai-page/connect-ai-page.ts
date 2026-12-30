import { DOCUMENT } from '@angular/common';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { createLoadingGate } from '@uxcommon/loading-gate';

import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { getUserErrorMessage } from '../../services/api/user-message';
import { AuthLayoutComponent } from '../auth-layout';
import { AuthService } from '../auth-service';
import { mayOpenApp } from '../auth-utils';
import { ConnectAiService } from './connect-ai-service';

type PageState =
  | { status: 'loading' }
  | { status: 'signed-out' }
  | { status: 'asking'; clientName: string; returnHost: string }
  | { status: 'leaving' }
  | { status: 'error'; message: string };

/**
 * Where a person allows their AI app to read pplCRM as them. The AI app sends the browser here
 * (backend: modules/ai-connector). Either answer sends it back.
 */
@Component({
  selector: 'pc-connect-ai-page',
  imports: [AuthLayoutComponent, RouterLink],
  templateUrl: './connect-ai-page.html',
})
export class ConnectAiPage implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly auth = inject(AuthService);
  private readonly connectSvc = inject(ConnectAiService);
  private readonly alerts = inject(AlertService);
  private readonly document = inject(DOCUMENT);

  private readonly _loading = createLoadingGate();
  protected readonly isLoading = this._loading.visible;

  protected readonly state = signal<PageState>({ status: 'loading' });
  protected readonly answering = signal(false);
  protected readonly email = computed(() => this.auth.getUserSignal()()?.email ?? '');

  private readonly requestId = this.route.snapshot.queryParamMap.get('request') ?? '';

  public ngOnInit(): void {
    void this.load();
  }

  protected allow(): Promise<void> {
    return this.answer((id) => this.connectSvc.approve(id));
  }

  protected cancel(): Promise<void> {
    return this.answer((id) => this.connectSvc.decline(id));
  }

  protected reload(): void {
    this.document.location.reload();
  }

  private async load(): Promise<void> {
    const user = this.auth.getUser();
    if (!user || !mayOpenApp(user)) {
      this.state.set({ status: 'signed-out' });
      return;
    }
    using _ = this._loading.begin();
    try {
      const request = await this.connectSvc.getRequest(this.requestId);
      this.state.set({ status: 'asking', ...request });
    } catch (err) {
      this.state.set({
        status: 'error',
        message: getUserErrorMessage(err, 'We couldn’t load this request. Start again from your AI app.'),
      });
    }
  }

  private async answer(send: (id: string) => Promise<{ redirectTo: string }>): Promise<void> {
    if (this.answering()) return;
    this.answering.set(true);
    try {
      const { redirectTo } = await send(this.requestId);
      this.state.set({ status: 'leaving' });
      this.document.location.assign(redirectTo);
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t send your answer. Try again.'));
    } finally {
      this.answering.set(false);
    }
  }
}
