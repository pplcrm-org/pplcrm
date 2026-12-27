import { Component, DestroyRef, computed, effect, inject, input, signal, untracked } from '@angular/core';

import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { createRequestGuard } from '@uxcommon/request-guard';
import { CAN_WRITE } from '@uxcommon/write-access';

import { activeJoinLinks, isPrivilegedRole } from '../../../../../../../libs/common/src';
import type { JoinCodeRow } from '../../../../../../../libs/common/src';
import { AuthService } from '../../../auth/auth-service';
import { getUserErrorMessage, loadFailureReason } from '../../../services/api/user-message';
import { JoinCodesService } from '../services/join-codes-service';
import { JoinLinkCard } from './join-link-card';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { LoadingBlock } from '@uxcommon/components/loading-block/loading-block';

/**
 * "Join by QR" — the surface an organizer holds up at a canvass launch.
 *
 * Serves two scopes from one component: the whole campaign (the Approvals page) and
 * one turf (the canvassing row action). The only difference is `turfId`, which decides
 * whether a scanner lands on that turf with the group or on their own turf picker.
 *
 * A scope can have several links at once ("Saturday launch", "Campus table"), each with its own
 * limit, so every working one is listed.
 */
@Component({
  selector: 'pc-join-code-panel',
  imports: [LoadFailed, LoadingBlock, JoinLinkCard],
  template: `
    <section class="pc-panel flex flex-col gap-4 p-5">
      <header class="min-w-0">
        <p class="pc-eyebrow">Join by QR</p>
        <h2 class="text-base font-semibold">{{ heading() }}</h2>
        <p class="mt-1 max-w-prose text-xs text-base-content/60">{{ subtitle() }}</p>
      </header>

      @if (links().length > 0) {
        <div class="flex flex-col gap-6">
          @for (link of links(); track link.id; let first = $first) {
            <pc-join-link-card
              [class]="first ? 'block' : 'block border-t border-base-300 pt-6'"
              [link]="link"
              [canManage]="canManage()"
              (updated)="replace($event)"
              (stale)="reload()"
              (createAnother)="create()"
            />
          }
        </div>
        @if (canCreate()) {
          <div class="flex flex-wrap items-center gap-3 border-t border-base-300 pt-4">
            <button type="button" class="btn btn-outline btn-primary btn-sm" [disabled]="busy()" (click)="create()">
              {{ busy() ? 'Creating…' : 'Create another link' }}
            </button>
            <p class="text-xs text-base-content/60">Use a separate link for each event or table. All of them work.</p>
          </div>
        }
      } @else if (gate.failed()) {
        <!-- Never "No link yet" here: a second link would leave two in use. -->
        <pc-load-failed
          message="We couldn’t load the join links."
          [compact]="true"
          [reason]="gate.failedReason()"
          [busy]="gate.active()"
          (retry)="reload()"
        />
      } @else if (gate.active() || !gate.loaded()) {
        <pc-loading-block label="Loading the join links" [count]="3" />
      } @else {
        <div class="flex flex-col items-start gap-3">
          <p class="max-w-prose text-sm text-base-content/70">
            @if (canManage()) {
              No link yet. Create one and anyone who scans it can sign up on the spot. They still need your approval
              before they see anything.
            } @else if (canCreate()) {
              No link yet. Create one and anyone who scans it can sign up on the spot. An admin or owner still has to
              approve them before they see anything.
            } @else {
              No link yet. An editor, admin or owner can create one.
            }
          </p>
          @if (canCreate()) {
            <button type="button" class="btn btn-primary btn-sm" [disabled]="busy()" (click)="create()">
              {{ busy() ? 'Creating…' : 'Create a join link' }}
            </button>
          }
        </div>
      }
    </section>
  `,
})
export class JoinCodePanel {
  /** Scope the code to one turf, so a whole group lands on it together. */
  public readonly turfId = input<string | null>(null);
  public readonly turfName = input<string | null>(null);
  /** The campaign whose links to show. Left out, it is the campaign the user is working in. */
  public readonly campaignId = input<string | null | undefined>(undefined);

  private readonly alerts = inject(AlertService);
  private readonly auth = inject(AuthService);
  private readonly confirmDlg = inject(ConfirmDialogService);
  private readonly svc = inject(JoinCodesService);

  protected readonly busy = signal(false);
  protected readonly gate = createLoadingGate();
  /** Only the newest answer may fill the panel: the campaign can change while one is on its way. */
  private readonly reloadGuard = createRequestGuard(inject(DestroyRef));
  protected readonly rows = signal<JoinCodeRow[]>([]);

  /** Everyone but a Viewer may create a link. */
  protected readonly canCreate = inject(CAN_WRITE);
  /** Changing a link is for admins and owners; the server refuses everyone else. */
  protected readonly canManage = computed(() => isPrivilegedRole(this.auth.getUserSignal()()?.role));

  /** Every working link of this scope, newest first. Links that were turned off or expired are not shown. */
  protected readonly links = computed(() => activeJoinLinks(this.rows(), this.turfId()));

  protected readonly heading = computed(() => {
    const turf = this.turfName();
    if (turf) return turf;
    // Named only when it may differ from the campaign in the switcher.
    const campaign = this.campaignId() ? this.links()[0]?.campaign_name : null;
    return campaign ? `Anyone joining ${campaign}` : 'Anyone joining this campaign';
  });

  protected readonly subtitle = computed(() =>
    this.turfId()
      ? 'Everyone who scans this lands on this turf, so a group can walk it together.'
      : 'Once approved, volunteers can open their assigned turfs. Those with permission can also choose a turf.',
  );

  constructor() {
    effect(() => {
      this.campaignId();
      untracked(() => {
        // The links of another campaign must not stand here, also not when the new ones do not load.
        this.rows.set([]);
        void this.reload();
      });
    });
  }

  protected async create(): Promise<void> {
    if (this.busy()) return;
    // Taken before the name is asked for: the turf or the campaign can change while the question is open.
    const turfId = this.turfId();
    const campaignId = this.campaignId();
    const count = this.links().length;
    const suggested = count > 0 ? `Link ${count + 1}` : (this.turfName() ?? 'General sign-up');
    const typed = await this.confirmDlg.prompt({
      title: 'Name this link',
      message: 'Only your team sees the name. It helps you tell links apart.',
      inputPlaceholder: 'Saturday launch, Campus table',
      defaultValue: suggested,
      confirmText: 'Create link',
    });
    if (typed === null) return;
    this.busy.set(true);
    try {
      const created = await this.svc.create(
        { turf_id: turfId, label: typed.trim() || suggested },
        undefined,
        campaignId,
      );
      // A link of the turf or campaign that was left does not belong in the list of this one.
      if (this.turfId() === turfId && this.campaignId() === campaignId) this.rows.update((r) => [created, ...r]);
      this.alerts.showSuccess('Link created');
    } catch (err) {
      // A refusal must reach them as the server wrote it, not as a "Try again" that can never work (§3).
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t create a link. Try again.'));
    } finally {
      this.busy.set(false);
    }
  }

  protected replace(link: JoinCodeRow): void {
    this.rows.update((rows) => rows.map((r) => (r.id === link.id ? link : r)));
  }

  /**
   * Public so the page's Refresh can re-read the codes too: the counts here are the same news
   * the table below is showing.
   */
  public async reload(): Promise<void> {
    // A re-read keeps the QR on screen rather than blinking it out and back.
    const isCurrent = this.reloadGuard.begin();
    using _ = this.gate.begin();
    try {
      const rows = await this.svc.getForCampaign({ silent: true }, this.campaignId());
      if (isCurrent()) this.rows.set(rows);
    } catch (err) {
      if (!isCurrent()) return;
      this.gate.fail(loadFailureReason(err));
      if (this.links().length > 0) {
        this.alerts.showError(getUserErrorMessage(err, 'We couldn’t refresh the join links. Try again.'));
      }
    }
  }
}
