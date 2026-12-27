import { Component, DestroyRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { STALL_GRACE_DAYS, effectivePlanKey, isPrivilegedRole, planAllowsFeature, type StallLinkRow } from '@common';
import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { LoadingBlock } from '@uxcommon/components/loading-block/loading-block';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { createRequestGuard } from '@uxcommon/request-guard';
import { CAN_WRITE } from '@uxcommon/write-access';

import { AuthService } from '../../../auth/auth-service';
import { getUserErrorMessage } from '../../../services/api/user-message';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { PcDateTimePipe } from '../../../shared/pipes/pc-date-time.pipe';
import { StallLinksService } from '../services/stall-links-service';

type LinksState = { status: 'loading' } | { status: 'failed' } | { status: 'ready'; links: StallLinkRow[] };

const LABEL_MAX = 120;

/**
 * The sign-up sheet links of one form. A volunteer opens a link on a tablet at a stall, passes the
 * volunteer approval once, and the tablet then shows this form to one member of the public after
 * another, also with no connection. Staff create a link here, see how many entries its tablets still
 * hold, and turn it off.
 */
@Component({
  selector: 'pc-form-stall-links',
  imports: [Icon, LoadFailed, LoadingBlock, PcDateTimePipe, RouterLink],
  providers: [StallLinksService],
  template: `
    <section class="flex max-w-3xl flex-col gap-5" aria-labelledby="stall-links-title">
      <div>
        <h2 id="stall-links-title" class="text-base font-semibold">Sign-up sheet for a stall</h2>
        <p class="mt-1 max-w-prose text-sm text-base-content/70">
          A volunteer opens a link on a tablet at your table. People type their own details into this form, one after
          another. The tablet keeps working with no connection and uploads the entries when it is back online. Each
          entry becomes a response to this form, with the time the person signed.
        </p>
      </div>

      @if (!planAllows()) {
        <p class="rounded-lg bg-base-200 px-4 py-3 text-sm text-base-content/80">
          Sign-up sheets use the volunteer app, which is part of the Movement plan.
          <a routerLink="/workspace/billing" class="link link-primary">See plans on the Billing page</a>
        </p>
      } @else if (!published()) {
        <p class="rounded-lg bg-base-200 px-4 py-3 text-sm text-base-content/80">
          Publish this form to create a sign-up sheet link for it.
        </p>
      } @else {
        @if (canCreate()) {
          <form class="flex flex-wrap items-end gap-3" (submit)="$event.preventDefault(); create()">
            <label class="flex min-w-0 flex-1 basis-64 flex-col gap-1">
              <span class="text-sm font-medium">Name of the stall</span>
              <input
                class="input input-bordered w-full"
                placeholder="Saturday market"
                [attr.maxlength]="labelMax"
                [value]="label()"
                (input)="label.set($any($event.target).value)"
              />
              <span class="text-xs text-base-content/60">Only your team sees this name.</span>
            </label>
            <button type="submit" class="btn btn-primary mb-5" [disabled]="busy.active()">
              @if (busy.visible()) {
                <span class="loading loading-spinner loading-xs"></span>
              }
              Create link
            </button>
          </form>
        }

        @switch (state().status) {
          @case ('loading') {
            <pc-loading-block label="Loading the sign-up sheet links" [count]="2" />
          }
          @case ('failed') {
            <pc-load-failed message="We couldn’t load the sign-up sheet links." [compact]="true" (retry)="reload()" />
          }
          @case ('ready') {
            @for (link of active(); track link.id) {
              <article class="rounded-lg border border-line p-4" [attr.aria-label]="nameOf(link)">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <h3 class="truncate text-sm font-semibold">{{ nameOf(link) }}</h3>
                  @if (canManage()) {
                    <button
                      type="button"
                      class="btn btn-outline btn-error btn-xs"
                      [disabled]="busy.active()"
                      (click)="turnOff(link)"
                    >
                      Turn off link
                    </button>
                  }
                </div>
                <div class="mt-3 flex gap-2">
                  <input
                    type="text"
                    readonly
                    class="input input-sm min-w-0 flex-1 font-mono"
                    [attr.aria-label]="'Link for ' + nameOf(link)"
                    [value]="link.url"
                  />
                  <button
                    type="button"
                    class="btn btn-sm btn-square btn-outline btn-primary"
                    title="Copy link"
                    aria-label="Copy link"
                    (click)="copy(link.url)"
                  >
                    <pc-icon name="document-duplicate" [size]="4" />
                  </button>
                </div>
                <p class="mt-3 text-sm" data-testid="stall-waiting">{{ waitingLine(link) }}</p>
                @if (link.last_reported_at) {
                  <p class="text-xs text-base-content/60">
                    Last heard from a tablet {{ link.last_reported_at | pcDateTime }}.
                  </p>
                }
              </article>
            } @empty {
              <p class="text-sm text-base-content/70">
                @if (canCreate()) {
                  No link yet. Create one, then open it on the tablet while it has a connection. An admin approves each
                  new volunteer once on the
                  <a routerLink="/volunteer-access" class="link link-primary">Volunteer access</a> page.
                } @else {
                  No link yet. An editor, admin or owner can create one.
                }
              </p>
            }

            @if (off().length > 0) {
              <div>
                <h3 class="pc-eyebrow mb-2">Turned off</h3>
                <ul class="flex flex-col gap-1 text-sm text-base-content/70">
                  @for (link of off(); track link.id) {
                    <li>
                      {{ nameOf(link) }}: turned off {{ link.revoked_at | pcDateTime }}.
                      @if (link.waiting > 0) {
                        {{ waitingLine(link) }}
                      }
                    </li>
                  }
                </ul>
              </div>
            }
          }
        }
      }
    </section>
  `,
})
export class FormStallLinks {
  public readonly formId = input.required<string>();
  public readonly published = input.required<boolean>();

  private readonly alerts = inject(AlertService);
  private readonly auth = inject(AuthService);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly svc = inject(StallLinksService);
  private readonly guard = createRequestGuard(inject(DestroyRef));

  protected readonly labelMax = LABEL_MAX;
  protected readonly busy = createLoadingGate();
  protected readonly label = signal('');
  protected readonly state = signal<LinksState>({ status: 'loading' });

  /** Everyone but a Viewer may create a link. Turning one off is for admins and owners. */
  protected readonly canCreate = inject(CAN_WRITE);
  protected readonly canManage = computed(() => isPrivilegedRole(this.auth.getUserSignal()()?.role));
  protected readonly planAllows = computed(() => {
    const user = this.auth.getUserSignal()();
    return planAllowsFeature(effectivePlanKey(user?.tenant_plan, user?.tenant_demo_mode_at), 'companions');
  });

  private readonly links = computed(() => {
    const state = this.state();
    return state.status === 'ready' ? state.links : [];
  });
  protected readonly active = computed(() => this.links().filter((link) => link.revoked_at === null));
  protected readonly off = computed(() => this.links().filter((link) => link.revoked_at !== null));

  constructor() {
    effect(() => {
      const id = this.formId();
      const wanted = this.planAllows() && this.published();
      untracked(() => {
        if (wanted) void this.load(id);
      });
    });
  }

  protected nameOf(link: StallLinkRow): string {
    return link.label ?? `Link ${link.code}`;
  }

  protected waitingLine(link: StallLinkRow): string {
    if (link.last_reported_at === null) return 'No tablet has opened this link yet.';
    if (link.waiting === 0) return 'Every entry its tablets reported is uploaded.';
    return link.waiting === 1
      ? '1 entry is on a tablet, waiting to upload.'
      : `${link.waiting} entries are on tablets, waiting to upload.`;
  }

  protected reload(): void {
    void this.load(this.formId());
  }

  protected async create(): Promise<void> {
    if (this.busy.active()) return;
    using _ = this.busy.begin();
    try {
      const link = await this.svc.create(this.formId(), this.label().trim() || null);
      this.state.update((state) =>
        state.status === 'ready' ? { status: 'ready', links: [link, ...state.links] } : state,
      );
      this.label.set('');
      this.alerts.showSuccess('Sign-up sheet link created.');
    } catch (err: unknown) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t create the link. Try again.'));
    }
  }

  /** Says how many entries the tablets last reported, because turning the link off is what strands them. */
  protected async turnOff(link: StallLinkRow): Promise<void> {
    const held =
      link.waiting > 0
        ? `Its tablets last reported ${link.waiting} ${link.waiting === 1 ? 'entry' : 'entries'} waiting to upload. `
        : '';
    const confirmed = await this.dialogs.confirm({
      title: `Turn off “${this.nameOf(link)}”?`,
      message: `${held}Tablets stop taking new entries the next time they reach pplCRM. Entries made before now still upload for ${STALL_GRACE_DAYS} days. Later entries go to the Needs review list on the Responses tab. You can’t turn the link back on.`,
      variant: 'danger',
      confirmText: 'Turn off link',
    });
    if (!confirmed || this.busy.active()) return;
    using _ = this.busy.begin();
    try {
      await this.svc.revoke(link.id);
      this.alerts.showSuccess('Sign-up sheet link turned off.');
      await this.load(this.formId());
    } catch (err: unknown) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t turn off the link. Try again.'));
    }
  }

  protected copy(url: string): void {
    navigator.clipboard.writeText(url).then(
      () => this.alerts.showSuccess('Link copied'),
      () => this.alerts.showError('We couldn’t copy the link. Select it and copy it manually.'),
    );
  }

  private async load(formId: string): Promise<void> {
    const isCurrent = this.guard.begin();
    if (this.state().status !== 'ready') this.state.set({ status: 'loading' });
    try {
      const links = await this.svc.forForm(formId);
      if (isCurrent()) this.state.set({ status: 'ready', links });
    } catch {
      if (isCurrent()) this.state.set({ status: 'failed' });
    }
  }
}
