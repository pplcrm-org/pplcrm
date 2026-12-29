import { Component, DestroyRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { RouterModule } from '@angular/router';
import { effectivePlanKey, planAllowsFeature, type EventCheckinLink } from '@common';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { Qr } from '@uxcommon/components/qr/qr';
import { Section } from '@uxcommon/components/section/section';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { createRequestGuard } from '@uxcommon/request-guard';
import { CanWriteDirective } from '@uxcommon/write-access';
import { Icon } from '@icons/icon';
import { getUserErrorMessage } from '@frontend/services/api/user-message';

import { AuthService } from '../../../auth/auth-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { PcDateTimePipe } from '../../../shared/pipes/pc-date-time.pipe';
import { JoinCodesService } from '../../volunteer-access/services/join-codes-service';

type LinkState =
  { status: 'loading' } | { status: 'failed' } | { status: 'none' } | { status: 'ready'; link: EventCheckinLink };

/**
 * The event's check-in link for door volunteers: create it, copy it or show its QR code, and turn
 * it off. A volunteer opens it on a phone, passes the usual volunteer approval, and marks guests as
 * arrived there. The link names this one event and stops working 12 hours after the event ends.
 */
@Component({
  selector: 'pc-event-checkin-link',
  imports: [CanWriteDirective, Icon, PcDateTimePipe, Qr, RouterModule, Section],
  providers: [JoinCodesService],
  host: { class: 'block border-b border-line py-5 first:pt-0 last:border-b-0 last:pb-0' },
  templateUrl: './event-checkin-link.html',
})
export class EventCheckinLinkPanel {
  public readonly eventId = input.required<string>();
  public readonly eventName = input.required<string>();

  private readonly alerts = inject(AlertService);
  private readonly auth = inject(AuthService);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly svc = inject(JoinCodesService);
  private readonly guard = createRequestGuard(inject(DestroyRef));

  protected readonly busy = createLoadingGate();
  protected readonly state = signal<LinkState>({ status: 'loading' });
  protected readonly showQr = signal(false);
  protected readonly readyLink = computed(() => {
    const state = this.state();
    return state.status === 'ready' ? state.link : null;
  });

  /** Volunteer links are part of the Movement plan. Below it the panel says so and offers nothing. */
  protected readonly planAllows = computed(() => {
    const user = this.auth.getUserSignal()();
    return planAllowsFeature(effectivePlanKey(user?.tenant_plan, user?.tenant_demo_mode_at), 'companions');
  });

  constructor() {
    effect(() => {
      const id = this.eventId();
      // Below the Movement plan the panel offers nothing, so it asks for nothing.
      if (!this.planAllows()) return;
      untracked(() => void this.load(id));
    });
  }

  private async load(eventId: string): Promise<void> {
    const isCurrent = this.guard.begin();
    this.state.set({ status: 'loading' });
    try {
      const link = await this.svc.eventCheckinLink(eventId);
      if (!isCurrent()) return;
      this.state.set(link ? { status: 'ready', link } : { status: 'none' });
    } catch {
      if (isCurrent()) this.state.set({ status: 'failed' });
    }
  }

  protected retry(): void {
    void this.load(this.eventId());
  }

  protected async create(): Promise<void> {
    if (this.busy.active()) return;
    using _ = this.busy.begin();
    const eventId = this.eventId();
    try {
      const link = await this.svc.createEventCheckinLink(eventId);
      // The page may show another event by now; its panel has loaded its own link.
      if (this.eventId() === eventId) this.state.set({ status: 'ready', link });
      this.alerts.showSuccess('Check-in link created.');
    } catch (err: unknown) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t create the check-in link. Try again.'));
    }
  }

  protected async turnOff(): Promise<void> {
    // Read before the question: Back or Forward while it is open gives the page another event, and the
    // link that is turned off must be the one the question named.
    const eventId = this.eventId();
    const confirmed = await this.dialogs.confirm({
      title: 'Turn off the check-in link?',
      message: `The link for ${this.eventName()} stops working at once on every volunteer’s phone. Check-ins they have not sent yet are not saved. You can create a new link afterwards.`,
      variant: 'danger',
      confirmText: 'Turn off link',
    });
    if (!confirmed || this.busy.active()) return;
    using _ = this.busy.begin();
    try {
      await this.svc.revokeEventCheckinLink(eventId);
      if (this.eventId() === eventId) {
        this.state.set({ status: 'none' });
        this.showQr.set(false);
      }
      this.alerts.showSuccess('Check-in link turned off.');
    } catch (err: unknown) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t turn off the check-in link. Try again.'));
    }
  }

  protected copy(url: string): void {
    navigator.clipboard.writeText(url).then(
      () => this.alerts.showSuccess('Link copied'),
      () => this.alerts.showError('We couldn’t copy the link. Select it and copy it manually.'),
    );
  }
}
