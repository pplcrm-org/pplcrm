import { Component, computed, inject, output } from '@angular/core';
import { isPrivilegedRole } from '@common';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { Notice } from '@uxcommon/components/notice/notice';
import { createLoadingGate } from '@uxcommon/loading-gate';

import { AuthService } from '../../auth/auth-service';
import { getUserErrorMessage } from '../../services/api/user-message';
import { ConfirmDialogService } from '../../services/shared-dialog.service';
import { DemoService } from './services/demo.service';

/**
 * The demo notice on the dashboard: what is off during the demo, and the button that removes the
 * demo data. That this is demo data, and the way to the setup steps, is in the bar above every page
 * and is not repeated here. Demo mode is the pre-plan test drive — the
 * workspace gates as the top plan tier while the flag is set (effectivePlanKey,
 * 2026-08-10) so every feature can be tried, while the backend blocks everything
 * outward-facing (senders, domains, mailbox sync, newsletter sending,
 * audience-facing transactional mail, drip processing, teammate invites) and every
 * billing mutation. Exiting itself has no prerequisite — it is what produces the
 * clean workspace a plan is then chosen for. Exiting deletes only the rows the
 * seeder tracked in its manifest; the starter forms, the built-in tags and issues, the two
 * undeletable system lists (All Subscribers / All Volunteers), and anything the user created are
 * kept. It then refreshes the session so the shell banner disappears immediately.
 */
@Component({
  selector: 'pc-demo-mode-card',
  // A block on a phone, so that the page's space between its parts applies to it.
  host: { '[class]': "visible() ? 'max-md:block' : 'hidden'" },
  imports: [Notice],
  template: `
    @if (visible()) {
      <pc-notice heading="What waits until the demo data is gone" [foldOnPhone]="true">
        You can’t send emails, invite teammates, connect a mailbox or Stripe, or choose a plan.
        @if (canSetUp()) {
          Removing the demo data keeps the records you created.
        } @else {
          Ask a workspace admin to remove the demo data and choose a plan.
        }
        @if (canSetUp()) {
          <button
            pcNoticeAction
            type="button"
            class="btn btn-error btn-outline btn-sm"
            [disabled]="loading()"
            (click)="exitDemo()"
          >
            @if (loading()) {
              <span class="loading loading-spinner loading-xs"></span>
            }
            Remove demo data
          </button>
        }
      </pc-notice>
    }
  `,
})
export class DemoModeCard {
  private readonly auth = inject(AuthService);
  private readonly demoSvc = inject(DemoService);
  private readonly alerts = inject(AlertService);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly _loading = createLoadingGate();

  private readonly user = this.auth.getUserSignal();

  protected readonly visible = computed(() => !!this.user()?.tenant_demo_mode_at);
  /** Removing the demo data and setting up the workspace are for admins and owners. */
  protected readonly canSetUp = computed(() => isPrivilegedRole(this.user()?.role));
  protected readonly loading = this._loading.visible;

  /** Fires after the demo data is gone so the dashboard can reload its stats. */
  public readonly exited = output<void>();

  protected async exitDemo(): Promise<void> {
    const confirmed = await this.dialogs.confirm({
      title: 'Remove all demo data?',
      message:
        'Permanently deleted: the sample people, households, companies, tasks, teams, volunteer shifts, ' +
        'newsletters and their reports, inbox emails, canvassing turfs and knocks, delivery routes, recorded ' +
        'donations, the three sample lists, and the three demo teammates.\n\n' +
        'Kept: your All Subscribers and All Volunteers lists, your starter forms, the built-in tags and issues, ' +
        'your workspace settings, and everything you created yourself. Anyone you marked as a volunteer stays a ' +
        'volunteer.',
      variant: 'danger',
      confirmText: 'Remove demo data',
    });
    if (!confirmed) return;

    using _ = this._loading.begin();
    try {
      await this.demoSvc.exitDemo();
      await this.auth.getCurrentUser();
      this.alerts.showSuccess('Demo data removed. Choose a plan in Billing.');
      this.exited.emit();
    } catch (err) {
      // The backend's refusal is user-facing copy — show it.
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t remove the demo data. Try again.'));
    }
  }
}
