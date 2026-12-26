import { Component, computed, inject, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Icon } from '@icons/icon';
import { isPrivilegedRole } from '@common';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { createLoadingGate } from '@uxcommon/loading-gate';

import { AuthService } from '../../auth/auth-service';
import { getUserErrorMessage } from '../../services/api/user-message';
import { ConfirmDialogService } from '../../services/shared-dialog.service';
import { DemoService } from './services/demo.service';

/**
 * Demo-mode callout on the dashboard: explains what was seeded and hosts the
 * one place to exit demo mode. Demo mode is the pre-plan test drive — the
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
  imports: [Icon, RouterLink],
  template: `
    @if (visible()) {
      <div class="animate-drop card pc-panel mb-8">
        <div class="card-body gap-3 p-5">
          <div class="pc-eyebrow flex items-center gap-2">
            <pc-icon name="information-circle" [size]="4" class="text-primary"></pc-icon>
            Demo mode
          </div>

          <p class="text-xs text-base-content/80">
            Explore sample contacts and newsletter reports. During the demo, you can’t send emails, invite teammates,
            connect a mailbox or Stripe, or change your billing plan.
          </p>
          @if (canSetUp()) {
            <p class="text-xs text-base-content/70">
              Remove the demo data to choose a plan. You’ll keep the records you created.
            </p>

            <div class="card-actions items-center gap-3">
              <!-- Two doors, and the difference is real. The wizard walks the whole sequence in the
                 order it has to happen — remove the demo data, choose a plan, organization
                 address, sending identity — while the second button does only the first of those
                 for someone who knows what they want. It no longer refuses: removing the demo
                 data has no prerequisites. -->
              <a routerLink="/go-live" class="btn btn-primary btn-sm">Set up my workspace</a>
              <button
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
            </div>
          } @else {
            <p class="text-xs text-base-content/70">Ask a workspace admin to remove the demo data and choose a plan.</p>
          }
        </div>
      </div>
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

    const end = this._loading.begin();
    try {
      await this.demoSvc.exitDemo();
      await this.auth.getCurrentUser();
      this.alerts.showSuccess('Demo data removed. Choose a plan in Billing.');
      this.exited.emit();
    } catch (err) {
      // The backend's refusal is user-facing copy — show it.
      this.alerts.showError(getUserErrorMessage(err, 'Could not remove the demo data. Please try again.'));
    } finally {
      end();
    }
  }
}
