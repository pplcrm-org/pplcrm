import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { createRequestGuard } from '@uxcommon/request-guard';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { CanWriteDirective } from '@uxcommon/write-access';

import { AuthService } from '../../../auth/auth-service';
import { DonationsService } from '../../../services/api/donations-service';
import { getUserErrorMessage } from '../../../services/api/user-message';
import { PcDatePipe } from '../../../shared/pipes/pc-date.pipe';

/** What `donorPortal.getLinkStatus` reports for one person. Dates arrive as Date or ISO string. */
interface PortalLinkStatus {
  live_count: number;
  last_created_at: Date | string | null;
  last_used_at: Date | string | null;
  expires_at: Date | string | null;
}

/** Shown when a link was made but the server did not return it and did not email it. */
const LINK_NOT_SHOWN_MESSAGE = 'Link created. Only an admin or owner can copy it.';

/**
 * The giving-portal panel on the person record's Donations tab. Narrates the link state honestly:
 * Send ADDS a link without turning off older ones, Revoke stops ALL live links immediately. In a
 * demo workspace emailing donors is locked (the reason is under the buttons), but minting is not mail —
 * Create and copy link stays live so staff can still hand the donor their page.
 */
@Component({
  selector: 'pc-donor-portal-panel',
  imports: [CanWriteDirective, LoadFailed, PcDatePipe],
  template: `
    <div class="flex flex-col gap-3">
      <h3 class="text-sm font-semibold text-base-content">Giving portal</h3>

      @if (!loaded()) {
        <div class="skeleton h-10 w-full"></div>
      } @else {
        @if (status(); as s) {
          @if (s.live_count === 0) {
            <p class="text-xs text-muted">No giving-portal link has been sent.</p>
            <div *pcCanWrite class="flex flex-wrap items-center gap-2">
              @if (isDemo()) {
                <button
                  type="button"
                  class="btn btn-outline btn-primary btn-sm"
                  aria-describedby="donor-portal-demo-reason"
                  disabled
                >
                  Send portal link
                </button>
                <button
                  type="button"
                  class="btn btn-outline btn-primary btn-sm"
                  [disabled]="busy()"
                  (click)="createAndCopy()"
                >
                  Create and copy link
                </button>
              } @else {
                <button type="button" class="btn btn-outline btn-primary btn-sm" [disabled]="busy()" (click)="send()">
                  Send portal link
                </button>
              }
            </div>
          } @else {
            <p class="text-xs text-base-content">
              Portal link sent {{ s.last_created_at | pcDate: 'compact' }} · expires
              {{ s.expires_at | pcDate: 'compact' }}
              @if (s.last_used_at) {
                · last opened {{ s.last_used_at | pcDate: 'compact' }}
              }
            </p>
            <p class="text-xs text-muted">
              Sending again adds a new link without turning off
              {{ s.live_count === 1 ? 'the live one' : 'the ' + s.live_count + ' live ones' }}. Revoke stops every live
              link immediately.
            </p>
            <div *pcCanWrite class="flex flex-wrap items-center gap-2">
              @if (isDemo()) {
                <button
                  type="button"
                  class="btn btn-outline btn-primary btn-sm"
                  aria-describedby="donor-portal-demo-reason"
                  disabled
                >
                  Send new link
                </button>
                <button
                  type="button"
                  class="btn btn-outline btn-primary btn-sm"
                  [disabled]="busy()"
                  (click)="createAndCopy()"
                >
                  Create and copy link
                </button>
              } @else {
                <button type="button" class="btn btn-outline btn-primary btn-sm" [disabled]="busy()" (click)="send()">
                  Send new link
                </button>
              }
              <button type="button" class="btn btn-outline btn-error btn-sm" [disabled]="busy()" (click)="revoke()">
                Revoke
              </button>
            </div>
          }
          @if (isDemo()) {
            <p *pcCanWrite id="donor-portal-demo-reason" class="text-xs text-base-content/70">{{ demoReason }}</p>
          }
          @if (lastUrl(); as url) {
            <div class="flex items-center gap-2">
              <button type="button" class="btn btn-outline btn-primary btn-xs" (click)="copy(url)">Copy link</button>
              <span class="truncate font-mono text-2xs text-faint">{{ url }}</span>
            </div>
          }
        } @else {
          <pc-load-failed message="We couldn’t load the link status." [compact]="true" (retry)="reload()" />
        }
      }
    </div>
  `,
})
export class DonorPortalPanel {
  readonly personId = input.required<string>();

  private readonly donations = inject(DonationsService);
  private readonly alerts = inject(AlertService);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly auth = inject(AuthService);
  private readonly userSignal = this.auth.getUserSignal();

  /** Emailing donors is blocked server-side during demo mode; the page says so (§2). */
  protected readonly isDemo = computed(() => !!this.userSignal()?.tenant_demo_mode_at);
  protected readonly demoReason =
    'Emailing donors is locked during the demo. Remove the demo data to unlock it. You can still copy the link.';

  protected readonly loaded = signal(false);
  protected readonly status = signal<PortalLinkStatus | null>(null);
  protected readonly busy = signal(false);

  /** The raw URL from the last mint this session — offered as Copy link (it is shown only once). */
  protected readonly lastUrl = signal<string | null>(null);

  constructor() {
    effect(() => {
      const id = this.personId();
      untracked(() => {
        this.lastUrl.set(null);
        void this.load(id);
      });
    });
  }

  protected copy(url: string): void {
    navigator.clipboard
      .writeText(url)
      .then(() => this.alerts.showSuccess('Link copied to clipboard'))
      .catch(() => this.alerts.showError('We couldn’t copy the link. Try again.'));
  }

  /** The demo-mode path: minting is not mail, so this stays live while Send is locked. */
  protected async createAndCopy(): Promise<void> {
    this.busy.set(true);
    const personId = this.personId();
    try {
      const res = await this.donations.sendPortalLink(personId);
      // The link opens this donor's giving history, so it must not appear on another person's page.
      if (this.personId() === personId) this.lastUrl.set(res.url);
      // The server keeps the link from a user who is limited to one campaign.
      if (res.url == null) this.alerts.showInfo(LINK_NOT_SHOWN_MESSAGE);
      else this.copy(res.url);
      await this.load(this.personId());
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t create the link. Try again.'));
    } finally {
      this.busy.set(false);
    }
  }

  protected reload(): void {
    this.loaded.set(false);
    void this.load(this.personId());
  }

  protected async revoke(): Promise<void> {
    // Read before the question: the page can move to another person while it is open.
    const personId = this.personId();
    const confirmed = await this.dialogs.confirm({
      variant: 'danger',
      title: 'Revoke all giving-portal links?',
      message:
        'Every live link this donor has stops working immediately, including links in emails they already received. ' +
        'You can send a fresh link at any time.',
      confirmText: 'Revoke all links',
      cancelText: 'Keep links active',
    });
    if (!confirmed) return;

    this.busy.set(true);
    try {
      await this.donations.revokePortalLinks(personId);
      if (this.personId() === personId) this.lastUrl.set(null);
      this.alerts.showSuccess('All giving-portal links revoked.');
      await this.load(this.personId());
    } catch {
      this.alerts.showError('We couldn’t revoke the links. Try again.');
    } finally {
      this.busy.set(false);
    }
  }

  protected async send(): Promise<void> {
    this.busy.set(true);
    const personId = this.personId();
    try {
      const res = await this.donations.sendPortalLink(personId);
      // The link opens this donor's giving history, so it must not appear on another person's page.
      if (this.personId() === personId) this.lastUrl.set(res.url);
      if (res.emailed) {
        this.alerts.showSuccess('Portal link emailed to the donor.');
      } else if (res.url == null) {
        this.alerts.showInfo(LINK_NOT_SHOWN_MESSAGE);
      } else {
        this.alerts.showInfo('Link created, but this person has no email on file. Copy it instead.');
      }
      await this.load(this.personId());
    } catch (err) {
      // The server says why when it refuses, for example a donor who also gives to another campaign.
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t send the link. Try again.'));
    } finally {
      this.busy.set(false);
    }
  }

  private readonly loadGuard = createRequestGuard();

  private async load(id: string): Promise<void> {
    const isCurrent = this.loadGuard.begin();
    try {
      const status = await this.donations.getPortalLinkStatus(id);
      if (isCurrent()) this.status.set(status);
    } catch {
      if (isCurrent()) this.status.set(null);
    } finally {
      if (isCurrent()) this.loaded.set(true);
    }
  }
}
