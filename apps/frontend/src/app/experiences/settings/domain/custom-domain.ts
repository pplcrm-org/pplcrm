import { DatePipe } from '@angular/common';
import { Component, LOCALE_ID, OnInit, computed, inject, signal } from '@angular/core';
import { FormField, form } from '@angular/forms/signals';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import {
  CUSTOM_DOMAIN_PROBLEM_MESSAGES,
  customDomainProblem,
  normCustomDomain,
  type CustomDomainDetail,
} from '@common';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { Input } from '@uxcommon/components/input/input';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { LoadingBlock } from '@uxcommon/components/loading-block/loading-block';
import { Notice } from '@uxcommon/components/notice/notice';
import { HelpLink } from '@uxcommon/directives/help-link.directive';
import { createLoadingGate } from '@uxcommon/loading-gate';

import { getUserErrorMessage, loadFailureReason } from '../../../services/api/user-message';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { SettingsService } from '../services/settings-service';

/** What Stripe puts in the address when it sends someone back after paying for the add-on. */
const PAID_PARAM = 'domain_success';

/**
 * The workspace's own domain for its public pages, in the Organization section of Workspace settings,
 * under the web address: buys the Custom domain add-on, connects a domain, shows the one DNS record the
 * customer has to add, and says when the domain is live. Self-contained, like the web address block.
 */
@Component({
  selector: 'pc-custom-domain',
  imports: [FormField, HelpLink, Input, LoadFailed, LoadingBlock, Notice, RouterLink],
  host: {
    '[class.hidden]': 'detail()?.available === false',
    '[class.block]': 'detail()?.available !== false',
  },
  template: `
    <div class="space-y-1">
      <h3 class="text-xs font-semibold text-base-content/90">Your own domain</h3>
      <p class="text-xs text-faint">
        Show your website, forms and event pages at a domain of your own, such as www.example.org, in place of your
        pplforms.com address.
        <a pcHelpLink="custom-domain" class="link text-primary">How to connect a domain</a>
      </p>
    </div>

    @if (detail(); as d) {
      <div class="mt-3 max-w-xl space-y-4">
        @if (!d.addon) {
          @if (d.canBuy) {
            <p class="text-sm">
              A custom domain is an add-on at <strong>{{ d.price }}</strong>, charged with your plan. You can end it at
              any time.
            </p>
            <button type="button" class="btn btn-primary" [disabled]="busy()" (click)="buy(d)">
              @if (busy()) {
                <span class="loading loading-spinner loading-xs"></span>
              } @else {
                Add a custom domain
              }
            </button>
          } @else {
            <pc-notice heading="A custom domain needs a paid plan">
              Choose Grassroots or Movement under
              <a class="link text-primary" routerLink="/workspace/billing">Billing</a>, then add a custom domain here.
            </pc-notice>
          }
        } @else {
          @if (d.addon.paymentFailed) {
            <pc-notice tone="warning" heading="The last payment for your custom domain did not go through">
              Update your payment method under
              <a class="link text-primary" routerLink="/workspace/billing">Billing</a> to keep your domain.
            </pc-notice>
          }

          @if (d.domain; as domain) {
            <div class="rounded-box border border-line p-4" data-testid="domain-card">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <span class="font-medium break-all">{{ domain.host }}</span>
                @if (domain.status === 'active') {
                  <span class="badge badge-success badge-sm" data-testid="domain-status">Live</span>
                } @else {
                  <span class="badge badge-warning badge-sm" data-testid="domain-status">Waiting for DNS</span>
                }
              </div>

              @if (domain.status === 'active') {
                <p class="mt-2 text-xs text-faint">
                  Visitors reach your pages at this domain. Your pplforms.com address keeps working too.
                </p>
              } @else {
                <p class="mt-3 text-sm">
                  Sign in where you manage this domain (for example GoDaddy, Namecheap or Cloudflare), open its DNS
                  settings and add this record:
                </p>
                <dl class="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm" data-testid="dns-record">
                  <dt class="text-faint">Type</dt>
                  <dd class="font-mono">{{ domain.record.type }}</dd>
                  <dt class="text-faint">Name</dt>
                  <dd class="font-mono break-all">{{ domain.record.name }}</dd>
                  <dt class="text-faint">Value</dt>
                  <dd class="font-mono break-all">{{ domain.record.target }}</dd>
                </dl>
                <p class="mt-3 text-xs text-faint">
                  It usually takes a few minutes, and can take up to a day. This page says “Live” once it has worked.
                </p>
                @if (domain.problem) {
                  <p class="mt-2 text-xs text-warning" data-testid="domain-problem">{{ domain.problem }}</p>
                }
              }

              <div class="mt-3 flex flex-wrap gap-2">
                @if (domain.status !== 'active') {
                  <button type="button" class="btn btn-sm" [disabled]="busy()" (click)="load()">Check again</button>
                }
                <button
                  type="button"
                  class="btn btn-sm btn-ghost"
                  [disabled]="busy()"
                  (click)="disconnect(domain.host)"
                >
                  Disconnect
                </button>
              </div>
            </div>
          } @else {
            <div class="flex flex-col gap-3 sm:flex-row sm:items-start">
              <pc-input
                class="flex-1"
                ariaLabel="Your domain"
                placeholder="www.example.org"
                autocomplete="off"
                [formField]="hostField"
              />
              <button type="button" class="btn btn-primary" [disabled]="busy() || !host().trim()" (click)="connect()">
                @if (busy()) {
                  <span class="loading loading-spinner loading-xs"></span>
                } @else {
                  Connect domain
                }
              </button>
            </div>
            @if (hostProblem(); as problem) {
              <p class="text-xs text-error" role="status" data-testid="domain-error">{{ problem }}</p>
            }
          }

          <p class="text-xs text-faint" data-testid="addon-line">
            @if (d.addon.cancelled) {
              {{ endingLine(d.addon.endsAt) }}
              <button type="button" class="link text-primary" [disabled]="busy()" (click)="resume()">Keep it</button>
            } @else {
              {{ renewalLine(d.price, d.addon.endsAt) }}
              <button type="button" class="link text-primary" [disabled]="busy()" (click)="end(d)">
                End the add-on
              </button>
            }
          </p>
        }
      </div>
    } @else if (gate.failed()) {
      <pc-load-failed
        message="We couldn’t load your custom domain."
        [compact]="true"
        [reason]="gate.failedReason()"
        [busy]="gate.active()"
        (retry)="load()"
      />
    } @else {
      <pc-loading-block label="Loading your custom domain" [count]="1" />
    }
  `,
})
export class CustomDomain implements OnInit {
  private readonly settingsSvc = inject(SettingsService);
  private readonly alerts = inject(AlertService);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  protected readonly gate = createLoadingGate();
  protected readonly detail = signal<CustomDomainDetail | null>(null);
  protected readonly host = signal('');
  protected readonly hostField = form(this.host);
  protected readonly busy = signal(false);
  /** Set by a refused attempt to connect, and cleared by the next one. */
  private readonly refusal = signal('');

  protected readonly hostProblem = computed(() => this.refusal());

  private readonly dates = new DatePipe(inject(LOCALE_ID));

  /** "$10 a month, next charged on March 14, 2027." */
  protected renewalLine(price: string, endsAt: string | null): string {
    const day = endsAt ? this.dates.transform(endsAt, 'longDate') : null;
    return day ? `${price}, next charged on ${day}.` : `${price}.`;
  }

  protected endingLine(endsAt: string | null): string {
    const day = endsAt ? this.dates.transform(endsAt, 'longDate') : null;
    const when = day ? `on ${day}` : 'at the end of the period you paid for';
    return `The custom domain add-on ends ${when}. Your domain stops working then.`;
  }

  public ngOnInit(): void {
    void this.start();
  }

  private async start(): Promise<void> {
    if (this.route.snapshot.queryParamMap.get(PAID_PARAM) != null) {
      // The payment can be ahead of Stripe's message to us: ask Stripe now.
      try {
        await this.settingsSvc.syncBilling();
        this.alerts.showSuccess('The custom domain add-on is on. Connect your domain below.');
      } catch (err) {
        console.error('Failed to sync billing after the custom domain checkout', err);
        this.alerts.showError('Your payment went through, but this page is not up to date yet. Reload it in a minute.');
      }
      await this.router.navigate([], { relativeTo: this.route, queryParams: {}, replaceUrl: true });
    }
    await this.load();
  }

  protected async load(): Promise<void> {
    using _ = this.gate.begin();
    try {
      this.detail.set(await this.settingsSvc.getCustomDomain({ skipErrorHandler: true }));
    } catch (err) {
      console.error('Failed to load the custom domain', err);
      this.gate.fail(loadFailureReason(err));
    }
  }

  protected async buy(detail: CustomDomainDetail): Promise<void> {
    const confirmed = await this.dialogs.confirm({
      title: 'Add a custom domain?',
      message: `The add-on costs ${detail.price}. You pay on the next page, and then connect your domain here. You can end it at any time, and it runs until the end of the period you paid for.`,
      confirmText: 'Continue to payment',
      cancelText: 'Cancel',
    });
    if (!confirmed) return;
    await this.run('We couldn’t start the payment. Try again.', async () => {
      const { url } = await this.settingsSvc.startCustomDomainAddon();
      this.redirectTo(url);
    });
  }

  protected async connect(): Promise<void> {
    const host = normCustomDomain(this.host());
    const problem = customDomainProblem(host);
    if (problem !== null) {
      this.refusal.set(CUSTOM_DOMAIN_PROBLEM_MESSAGES[problem]);
      return;
    }
    this.refusal.set('');
    this.busy.set(true);
    try {
      this.detail.set(await this.settingsSvc.connectCustomDomain(host));
      this.host.set('');
      this.alerts.showSuccess(`${host} is connected. Add the DNS record shown to finish.`);
    } catch (err) {
      this.refusal.set(getUserErrorMessage(err, 'We couldn’t connect that domain. Try again.'));
    } finally {
      this.busy.set(false);
    }
  }

  protected async disconnect(host: string): Promise<void> {
    const confirmed = await this.dialogs.confirm({
      title: `Disconnect ${host}?`,
      message:
        'Visitors to this domain will no longer reach your pages. Your pplforms.com address keeps working, and you can connect this or another domain again.',
      variant: 'warning',
      confirmText: 'Disconnect',
      cancelText: 'Cancel',
    });
    if (!confirmed) return;
    await this.run('We couldn’t disconnect the domain. Try again.', async () => {
      this.detail.set(await this.settingsSvc.disconnectCustomDomain());
      this.alerts.showSuccess(`${host} is disconnected.`);
    });
  }

  protected async end(detail: CustomDomainDetail): Promise<void> {
    const confirmed = await this.dialogs.confirm({
      title: 'End the custom domain add-on?',
      message: detail.domain
        ? `${detail.domain.host} keeps working until the end of the period you paid for, and stops then. Nothing is refunded. Your pplforms.com address keeps working.`
        : 'The add-on runs until the end of the period you paid for. Nothing is refunded.',
      variant: 'warning',
      confirmText: 'End the add-on',
      cancelText: 'Keep it',
    });
    if (!confirmed) return;
    await this.run('We couldn’t end the add-on. Try again.', async () => {
      await this.settingsSvc.cancelCustomDomainAddon();
      await this.load();
      this.alerts.showSuccess('The custom domain add-on will end when the period you paid for is over.');
    });
  }

  protected async resume(): Promise<void> {
    await this.run('We couldn’t keep the add-on. Try again.', async () => {
      await this.settingsSvc.resumeCustomDomainAddon();
      await this.load();
      this.alerts.showSuccess('The custom domain add-on will renew as before.');
    });
  }

  /** Runs one action with the buttons off, and says why it failed. */
  private async run(failure: string, action: () => Promise<void>): Promise<void> {
    this.busy.set(true);
    try {
      await action();
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, failure));
    } finally {
      this.busy.set(false);
    }
  }

  /** The one place this block hands the browser to Stripe, apart so that a test can watch it. */
  protected redirectTo(url: string): void {
    window.location.href = url;
  }
}
