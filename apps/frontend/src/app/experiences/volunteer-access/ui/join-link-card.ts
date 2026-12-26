import {
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { RouterLink } from '@angular/router';

import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { createModalDialog } from '@uxcommon/components/modal-shell/modal-dialog';
import { Notice, type NoticeTone } from '@uxcommon/components/notice/notice';
import { Qr } from '@uxcommon/components/qr/qr';

import {
  JOIN_LINK_MAX_LIMIT,
  JOIN_LINK_START_LIMIT,
  joinLinkRequestLimit,
  joinLinkState,
  raisedJoinLinkLimit,
} from '../../../../../../../libs/common/src';
import type { JoinCodePhoneSendResult, JoinCodeQr, JoinCodeRow } from '../../../../../../../libs/common/src';
import { getServerErrorCode, getUserErrorMessage } from '../../../services/api/user-message';
import { JoinCodesService } from '../services/join-codes-service';
import { DateFormatService } from '../../../shared/services/date-format.service';

/** One volunteer link: its code and QR, how many people it has let in, and what an admin can do with it. */
@Component({
  selector: 'pc-join-link-card',
  imports: [Icon, NgTemplateOutlet, Notice, Qr, RouterLink],
  template: `
    <article class="flex flex-col gap-4" [attr.aria-label]="name()">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex min-w-0 items-center gap-2">
          <h3 class="truncate text-sm font-semibold">{{ name() }}</h3>
          @if (canManage()) {
            <button type="button" class="btn btn-ghost btn-xs" [disabled]="busy()" (click)="rename()">Rename</button>
          }
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <button type="button" class="btn btn-outline btn-primary btn-sm" (click)="copyLink()">
            <pc-icon name="document-duplicate" [size]="4" />
            Copy link
          </button>
          <button
            type="button"
            class="btn btn-outline btn-primary btn-sm"
            [disabled]="!qr()"
            (click)="openFullscreen()"
          >
            <pc-icon name="arrows-pointing-out" [size]="4" />
            Show fullscreen
          </button>
          @if (canManage()) {
            <button
              type="button"
              class="btn btn-outline btn-primary btn-sm"
              [disabled]="busy()"
              (click)="sendToPhone()"
            >
              <pc-icon name="paper-airplane" [size]="4" />
              Send to my phone
            </button>
            <button type="button" class="btn btn-ghost btn-sm" [disabled]="busy()" (click)="rotate()">
              Rotate code
            </button>
            <button type="button" class="btn btn-outline btn-error btn-sm" [disabled]="busy()" (click)="turnOff()">
              Turn off
            </button>
          }
        </div>
      </div>

      <div class="flex flex-wrap items-start gap-5">
        <div class="h-40 w-40 shrink-0 rounded-lg border border-base-300 bg-white p-2">
          @if (qr(); as bitmap) {
            <pc-qr [matrix]="bitmap.matrix" [alt]="'QR code for ' + name()" />
          }
        </div>
        <div class="flex min-w-0 flex-1 basis-72 flex-col gap-2">
          <p class="text-xs text-base-content/60">Can’t scan? Enter this code at {{ joinHost() }}</p>
          <p class="font-mono text-2xl font-semibold tabular-nums tracking-[0.25em]">{{ link().code }}</p>

          <div data-testid="link-limit">
            @if (limitTone(); as tone) {
              <pc-notice [tone]="tone" [heading]="countLine()">
                <p>{{ explanation() }}</p>
                <div pcNoticeAction><ng-container [ngTemplateOutlet]="limitAction" /></div>
              </pc-notice>
            } @else {
              <div class="flex flex-wrap items-center gap-3">
                <p class="text-sm font-semibold tabular-nums">{{ countLine() }}</p>
                <ng-container [ngTemplateOutlet]="limitAction" />
              </div>
              <p class="mt-1 max-w-prose text-xs">{{ explanation() }}</p>
            }
          </div>

          <ng-template #limitAction>
            @if (canManage()) {
              @if (atMaximum()) {
                <button
                  type="button"
                  class="btn btn-outline btn-primary btn-sm"
                  [disabled]="busy()"
                  (click)="createAnother.emit()"
                >
                  Create another link
                </button>
              } @else {
                <button type="button" class="btn btn-primary btn-sm" [disabled]="busy()" (click)="allowMore()">
                  @if (raising()) {
                    <span class="loading loading-spinner loading-xs"></span>
                    Allowing more…
                  } @else {
                    Allow {{ step() }} more
                  }
                </button>
              }
            }
          </ng-template>

          @if (link().pending_count > 0) {
            <p class="text-xs text-base-content/60">{{ link().pending_count }} awaiting approval.</p>
          }
          @if (expiryLine(); as line) {
            <p class="text-xs text-base-content/60">{{ line }}</p>
          }
          <!-- Guide, don't error (§3): no mobile on file is a missing setting, not a
               failure, so it ends in the link that fixes it rather than a red toast. -->
          @if (phoneHint(); as hint) {
            <p class="text-xs text-base-content/70">
              {{ hint }}
              @if (needsMobile()) {
                <a class="link link-primary" routerLink="/profile">Add one to your profile</a>
              }
            </p>
          }
        </div>
      </div>
    </article>

    <!-- Full screen: the whole point is a code readable from across a church basement. A native dialog, so that
         Escape closes it and the focus stays inside it and returns to the button. -->
    <dialog
      #screen
      class="m-0 h-dvh max-h-none w-dvw max-w-none bg-white p-0"
      [attr.aria-label]="'QR code for ' + name()"
      (close)="fullscreen.set(false)"
      (cancel)="modal.onCancel($event)"
      (keydown)="modal.onKeydown($event)"
    >
      @if (fullscreen()) {
        @if (qr(); as bitmap) {
          <div class="flex h-full flex-col items-center justify-center gap-6 p-6">
            <div class="w-full max-w-[min(70dvh,80vw)]">
              <pc-qr [matrix]="bitmap.matrix" [alt]="'QR code for ' + name()" />
            </div>
            <p class="font-mono text-3xl font-semibold tabular-nums tracking-[0.3em] text-black">{{ bitmap.code }}</p>
            <p class="text-sm text-black/60">{{ joinHost() }}</p>
            <button type="button" class="btn btn-primary btn-sm" (click)="closeFullscreen()">Done</button>
          </div>
        }
      }
    </dialog>
  `,
})
export class JoinLinkCard {
  public readonly link = input.required<JoinCodeRow>();
  /** Admins and owners. Everyone else sees the link and its count, without the buttons that change it. */
  public readonly canManage = input(false);

  /** The link with its new name or limit. */
  public readonly updated = output<JoinCodeRow>();
  /** The list has to be read again: a link was replaced, turned off or changed by someone else. */
  public readonly stale = output<void>();
  public readonly createAnother = output<void>();

  private readonly dates = inject(DateFormatService);
  private readonly alerts = inject(AlertService);
  private readonly confirmDlg = inject(ConfirmDialogService);
  private readonly svc = inject(JoinCodesService);

  protected readonly busy = signal(false);
  protected readonly raising = signal(false);
  protected readonly fullscreen = signal(false);
  private readonly injector = inject(Injector);
  private readonly screen = viewChild.required<ElementRef<HTMLDialogElement>>('screen');
  protected readonly modal = createModalDialog({
    element: () => this.screen().nativeElement,
    canDismiss: () => true,
    hasUnsavedWork: () => false,
    close: () => this.closeFullscreen(),
  });
  protected readonly qr = signal<JoinCodeQr | null>(null);
  /** Outcome of the last "Send to my phone", narrated in place rather than as a toast. */
  protected readonly phoneSend = signal<JoinCodePhoneSendResult | null>(null);

  private readonly linkId = computed(() => this.link().id);
  protected readonly name = computed(() => this.link().label ?? this.link().code);
  protected readonly state = computed(() => joinLinkState(this.link()));
  /** New people cannot join with it. */
  protected readonly closed = computed(() => this.state() === 'full' || this.state() === 'out_of_requests');
  protected readonly atMaximum = computed(() => this.link().max_uses >= JOIN_LINK_MAX_LIMIT);
  protected readonly step = computed(() => raisedJoinLinkLimit(this.link().max_uses) - this.link().max_uses);

  protected readonly countLine = computed(() => {
    const { verified_count: joined, max_uses: limit } = this.link();
    return `${joined} of ${limit} volunteers ${joined === 1 ? 'has' : 'have'} joined.`;
  });

  protected readonly explanation = computed(() => {
    const limit = this.link().max_uses;
    const maximum = `${JOIN_LINK_MAX_LIMIT} is the maximum for one link.`;
    if (this.closed()) {
      const reason =
        this.state() === 'full'
          ? 'This link is full.'
          : `This link has used all ${joinLinkRequestLimit(limit)} of its sign-up requests.`;
      if (this.atMaximum()) return `${reason} New people can’t join with it. ${maximum}`;
      return `${reason} New people can’t join with it until ${this.canManage() ? 'you allow' : 'an admin allows'} more.`;
    }
    const stops = `This link stops accepting new people at ${limit}.`;
    const nearly = this.state() === 'nearly_full' ? 'This link is nearly full. ' : '';
    if (this.atMaximum()) return `${nearly}${stops} ${maximum}`;
    return this.canManage()
      ? `${nearly}${stops} Allowing more keeps the same link and posters working.`
      : `${nearly}${stops}`;
  });

  /** A notice only while the limit needs attention. */
  protected readonly limitTone = computed<NoticeTone | null>(() => {
    if (this.closed()) return 'error';
    return this.state() === 'nearly_full' ? 'warning' : null;
  });

  protected readonly needsMobile = computed(() => this.phoneSend()?.status === 'no_mobile');

  protected readonly phoneHint = computed(() => {
    const result = this.phoneSend();
    if (!result) return null;
    return result.status === 'sent'
      ? `Sent to ${result.masked}. The link opens the QR and the people waiting, and works for 12 hours.`
      : 'We need a mobile number to text you that link.';
  });

  protected readonly expiryLine = computed(() => {
    const expires = this.link().expires_at;
    if (!expires) return null;
    const day = this.dates.format(expires, 'compact');
    return `This link stops working on ${day}.`;
  });

  /** The host people type the code into, shown so the fallback is actionable, not theoretical. */
  protected readonly joinHost = computed(() => {
    try {
      return new URL(this.link().url).host;
    } catch {
      return 'the volunteer app';
    }
  });

  constructor() {
    effect(() => void this.loadQr(this.linkId()));
  }

  /** The dialog is shown once its content is drawn, so that the focus lands on Done. */
  protected openFullscreen(): void {
    this.fullscreen.set(true);
    afterNextRender(() => this.modal.show(), { injector: this.injector });
  }

  protected closeFullscreen(): void {
    this.screen().nativeElement.close();
  }

  protected async allowMore(): Promise<void> {
    this.raising.set(true);
    try {
      await this.change('We couldn’t change the limit. Try again.', async () => {
        const link = await this.svc.raiseLimit(this.link().id, this.link().max_uses);
        this.updated.emit(link);
        this.alerts.showSuccess(`This link now accepts ${link.max_uses} volunteers`);
      });
    } finally {
      this.raising.set(false);
    }
  }

  protected async copyLink(): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.link().url);
      this.alerts.showSuccess('Join link copied');
    } catch {
      this.alerts.showError('We couldn’t copy the link. Try again.');
    }
  }

  protected async rename(): Promise<void> {
    const typed = await this.confirmDlg.prompt({
      title: 'Rename this link',
      message: 'Only your team sees this name. The code and QR stay the same.',
      defaultValue: this.name(),
      confirmText: 'Rename',
    });
    const label = typed?.trim();
    if (!label || label === this.name()) return;
    await this.change('We couldn’t rename the link. Try again.', async () => {
      this.updated.emit(await this.svc.update(this.link().id, { label }));
      this.alerts.showSuccess('Link renamed');
    });
  }

  /**
   * Rotating is destructive in a way nothing on this screen shows: every printed poster
   * and forwarded screenshot dies with the old code. Name that before doing it (§3).
   */
  protected async rotate(): Promise<void> {
    const confirmed = await this.confirmDlg.confirm({
      title: 'Rotate this join code?',
      message: `Anything already printed or shared with ${this.link().code} on it stops working immediately. The new code accepts ${JOIN_LINK_START_LIMIT} volunteers. Volunteers who already joined keep their access.`,
      variant: 'danger',
      confirmText: 'Rotate code',
    });
    if (!confirmed) return;
    await this.change('We couldn’t rotate the code. Try again.', async () => {
      await this.svc.rotate(this.link().id);
      this.stale.emit();
      this.alerts.showSuccess('New code created. Reprint anything with the old one on it');
    });
  }

  protected async turnOff(): Promise<void> {
    const confirmed = await this.confirmDlg.confirm({
      title: `Turn off "${this.name()}"?`,
      message: `Anything already printed or shared with ${this.link().code} on it stops working immediately, and you can't turn it back on. Volunteers who already joined keep their access.`,
      variant: 'danger',
      confirmText: 'Turn off',
    });
    if (!confirmed) return;
    await this.change('We couldn’t turn off the link. Try again.', async () => {
      await this.svc.revoke(this.link().id);
      this.stale.emit();
      this.alerts.showSuccess('Link turned off');
    });
  }

  /**
   * Text yourself the organizer page: the QR to hold up and everyone who has scanned it,
   * on the phone that is already in your hand at a launch.
   */
  protected async sendToPhone(): Promise<void> {
    this.phoneSend.set(null);
    await this.change('We couldn’t send that. Try again.', async () => {
      this.phoneSend.set(await this.svc.sendToMyPhone(this.link().id));
    });
  }

  /** Run one change with the buttons disabled, and show the server's reason when it is refused. */
  private async change(fallback: string, work: () => Promise<void>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      await work();
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, fallback));
      // Someone else changed this link, so what is on screen is out of date.
      if (getServerErrorCode(err) === 'CONFLICT') this.stale.emit();
    } finally {
      this.busy.set(false);
    }
  }

  private async loadQr(id: string): Promise<void> {
    try {
      const bitmap = await this.svc.qr(id);
      if (id === this.linkId()) this.qr.set(bitmap);
    } catch {
      if (id === this.linkId()) this.qr.set(null);
    }
  }
}
