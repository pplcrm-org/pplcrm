import { Component, DestroyRef, OnInit, computed, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { CodeInput } from '@uxcommon/components/code-input/code-input';
import { Notice } from '@uxcommon/components/notice/notice';

import {
  emailSchema,
  type CompanionAccessKind,
  type CompanionAccessPayload,
  type CompanionVerifyChannel,
  type CompanionVerifyKind,
} from '@common/companion';

import { noSignalText } from '../offline/offline-text';
import { retryDelayMs } from '../offline/request';
import { deleteTurfCopy } from '../offline/turf-copy';
import { CompanionApiError, CompanionSessionService } from './companion-api';
import { DeadLinkPage } from './dead-link-page';
import { GateScreen } from './gate-screen';
import { LinkUnreachable } from './link-unreachable';

const POLL_MS = 20_000;
const RESEND_COOLDOWN_S = 30;
/** A local number without its area code has seven. */
/** Without a country code, a number needs its area code: seven digits cannot receive a text. */
const MIN_MOBILE_DIGITS = 10;
const MIN_INTERNATIONAL_DIGITS = 8;

type GateView =
  'loading' | 'dead' | 'signed_out' | 'unassigned' | 'identity' | 'verify' | 'pending' | 'ready' | 'unreachable';

/** Digits with the usual separators, and enough of them. The server decides whether it can receive a text. */
function looksLikeMobile(contact: string): boolean {
  const digits = contact.replace(/\D/g, '').length;
  const needed = contact.startsWith('+') ? MIN_INTERNATIONAL_DIGITS : MIN_MOBILE_DIGITS;
  return /^\+?[\d\s().-]+$/.test(contact) && digits >= needed;
}

/**
 * The verify + approve gate both companions sit behind (COMPANION-APPS-PLAN.md
 * §4 A4). Wrap an app in it; the app renders only once the device session is
 * verified AND the volunteer is admin-approved:
 *
 *   <pc-companion-gate kind="turf" [token]="token()" (ready)="load()">
 *     …the actual companion…
 *   </pc-companion-gate>
 */
@Component({
  selector: 'pc-companion-gate',
  imports: [CodeInput, Notice, DeadLinkPage, FormsModule, GateScreen, LinkUnreachable, RouterLink],
  template: `
    <!-- Unsent results outlive a session, so every screen that stands between the volunteer and
         the turf says they are still here. -->
    @if (waitingText(); as text) {
      <p class="bg-warning px-4 py-2 text-center text-xs font-medium text-warning-content" role="status">{{ text }}</p>
    }
    @let currentView = view();
    @switch (currentView) {
      @case ('ready') {
        <ng-content></ng-content>
      }
      @case ('loading') {
        <div class="flex min-h-screen items-center justify-center">
          <span class="loading loading-spinner loading-md opacity-40" aria-label="Loading"></span>
        </div>
      }
      @case ('dead') {
        <pc-dead-link-page [organizerName]="access()?.organizerName ?? null">
          @if (hasSession()) {
            <a routerLink="/canvass" class="btn btn-primary">Continue where you left off</a>
          }
        </pc-dead-link-page>
      }
      @case ('signed_out') {
        <pc-gate-screen icon="arrow-right-end-on-rectangle" tone="neutral" heading="You’re signed out">
          <p pcGateText class="text-base-content/70">
            Scan your organizer’s QR code again or enter its code. If you were sent a personal link, open that link
            again.
          </p>
          <a routerLink="/" class="btn btn-primary w-full">Enter a code</a>
        </pc-gate-screen>
      }
      @case ('unreachable') {
        <div class="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center gap-3 p-6 text-center">
          <pc-link-unreachable [busy]="checking()" [retriesByItself]="true" (retry)="checkNow()" />
        </div>
      }
      @case ('unassigned') {
        <pc-gate-screen icon="paper-clip" tone="neutral" heading="This link isn’t ready yet">
          <p pcGateText class="text-base-content/70">
            It hasn’t been connected to you. Ask {{ access()?.organizerName || 'your organizer' }} to re-send your
            personal link.
          </p>
        </pc-gate-screen>
      }
      @case ('pending') {
        <pc-gate-screen
          icon="check-circle"
          tone="success"
          heading="You’re verified, waiting for approval"
          [eyebrow]="access()?.organizationName"
        >
          <p pcGateText class="text-base-content/70">
            {{ access()?.organizerName || 'Your organizer' }} has been notified. This page checks automatically; keep it
            open or come back later.
          </p>
          <button type="button" class="btn btn-outline btn-primary w-full" [disabled]="checking()" (click)="checkNow()">
            {{ checking() ? 'Checking…' : 'Check again' }}
          </button>
        </pc-gate-screen>
      }
      @case ('identity') {
        <pc-gate-screen icon="add-volunteer" heading="Join as a volunteer" [eyebrow]="access()?.organizationName">
          <!-- What am I signing up for? Answered before anything is typed (§1). -->
          <p pcGateText class="text-base-content/70">
            @if (access()?.joiningLabel) {
              You’ll be helping with {{ access()?.joiningLabel }}.
            } @else {
              @if (demoCode()) {
                Tell us who you are, then enter the demo code.
              } @else {
                Tell us who you are and we’ll send a code to confirm it.
              }
            }
          </p>

          @if (demoCode(); as code) {
            <pc-notice tone="info" role="status">
              <p class="text-sm">
                This workspace is in demo mode, so use the demo code: <strong>{{ code }}</strong>. No email or text will
                be sent to you.
              </p>
            </pc-notice>
          }

          @if (access()?.closed) {
            <pc-notice tone="warning" role="status">
              <p class="text-sm">
                This campaign is closed and takes no new volunteers. Ask
                {{ access()?.organizerName || 'your organizer' }} for a new link. If you have already been approved,
                enter the same contact to sign in on this phone.
              </p>
            </pc-notice>
          } @else if (access()?.full) {
            <pc-notice tone="warning" role="status">
              <p class="text-sm">
                This link is full for new volunteers. Ask {{ access()?.organizerName || 'your organizer' }} for a new
                one. If you have already joined, enter the same contact to sign in on this phone.
              </p>
            </pc-notice>
          }

          <form class="flex flex-col gap-3 pc-panel p-4" (submit)="submitIdentity($event)">
            <label class="flex flex-col gap-1">
              <span class="text-xs font-medium text-base-content/70">Your name</span>
              <input
                class="input min-h-11 w-full"
                type="text"
                name="name"
                autocomplete="name"
                autocapitalize="words"
                placeholder="Dana Whitfield"
                [(ngModel)]="joinName"
              />
            </label>
            <label class="flex flex-col gap-1">
              <span class="text-xs font-medium text-base-content/70">Email or mobile number</span>
              <input
                class="input min-h-11 w-full"
                type="text"
                name="contact"
                inputmode="email"
                autocomplete="email"
                autocapitalize="none"
                placeholder="dana@example.com"
                [(ngModel)]="joinContact"
              />
              <span class="text-2xs text-muted">
                @if (!demoCode()) {
                  We send a one-time code here.
                }
                {{ access()?.organizerName || 'Your organizer' }} approves you before you see anything.
              </span>
            </label>
            @if (error()) {
              <p class="text-center text-sm text-error" role="alert">{{ error() }}</p>
            }
            <button
              type="submit"
              class="btn btn-primary min-h-11 w-full"
              [disabled]="sending() || !joinName.trim() || !joinContact.trim()"
            >
              @if (sending()) {
                {{ demoCode() ? 'Signing you up…' : 'Sending a code…' }}
              } @else {
                {{ demoCode() ? 'Continue' : 'Send me a code' }}
              }
            </button>
          </form>
        </pc-gate-screen>
      }
      @case ('verify') {
        <pc-gate-screen icon="lock-closed" [heading]="verifyHeading()" [eyebrow]="access()?.organizationName">
          <p pcGateText class="text-base-content/70">
            This personal link only works for you, so we verify each new phone once.
          </p>

          @if (demoCode(); as code) {
            <pc-notice tone="info" role="status">
              <p class="text-sm">
                This workspace is in demo mode, so use the demo code: <strong>{{ code }}</strong>. No email or text will
                be sent to you.
              </p>
            </pc-notice>
          }

          @if (!sentTo()) {
            <div class="flex flex-col gap-2">
              @for (contact of access()?.contacts ?? []; track contact.channel) {
                <button
                  type="button"
                  class="btn btn-primary w-full"
                  [class.btn-outline]="contact.channel === 'sms'"
                  [disabled]="sending()"
                  (click)="send(contact.channel)"
                >
                  @if (demoCode()) {
                    Continue as {{ contact.masked }}
                  } @else if (contact.channel === 'email') {
                    Email a code to {{ contact.masked }}
                  } @else {
                    Text a code to {{ contact.masked }}
                  }
                </button>
              }
              @if ((access()?.contacts ?? []).length === 0) {
                <p class="text-center text-base-content/70">
                  There’s no email, or mobile number in Canada or the US, on file for you. Ask your organizer to add
                  one, then reopen this link.
                </p>
              }
            </div>
          } @else {
            <form class="flex flex-col gap-3" (submit)="confirm($event)">
              <p class="text-center text-base-content/70">
                @if (demoCode()) {
                  Enter the demo code.
                } @else {
                  Enter the 6-digit code sent to {{ sentTo() }}.
                }
              </p>
              <pc-code-input
                class="items-center"
                size="lg"
                ariaLabel="6-digit verification code"
                [invalid]="error() !== null"
                [touched]="true"
                [value]="codeValue"
                (valueChange)="onCode($event)"
              />
              @if (error()) {
                <p class="text-center text-sm text-error" role="alert">{{ error() }}</p>
              }
              <button type="submit" class="btn btn-primary w-full" [disabled]="confirming() || codeValue.length !== 6">
                @if (confirming()) {
                  Verifying…
                } @else if (codeValue.length !== 6) {
                  Enter the 6-digit code
                } @else {
                  Verify code
                }
              </button>
              <button
                type="button"
                class="btn btn-outline btn-primary btn-sm"
                [disabled]="cooldown() > 0"
                (click)="resend()"
              >
                @if (cooldown() > 0) {
                  {{ resendLabel() }} ({{ cooldown() }}s)
                } @else {
                  {{ resendLabel() }}
                }
              </button>
              @if (joinChannel() === 'sms' && !demoCode()) {
                <button type="button" class="btn btn-ghost btn-sm" (click)="useEmailInstead()">
                  Use your email instead
                </button>
              }
            </form>
          }
          @if (!sentTo() && error()) {
            <p class="text-center text-sm text-error" role="alert">{{ error() }}</p>
          }
        </pc-gate-screen>
      }
      @default never;
    }
  `,
})
export class CompanionGate implements OnInit {
  public readonly kind = input.required<CompanionAccessKind>();
  /** Absent for kind 'session', where the device session is the whole credential. */
  public readonly token = input<string | null>(null);
  /** Results stored on this phone that have not been sent. */
  public readonly waiting = input(0);
  /**
   * Asked when the server cannot be reached: may the app open with what is on the phone?
   * Access itself is still the server's decision — the app asks again at its first request.
   */
  public readonly openOffline = input<(() => boolean) | null>(null);
  /** Fires when the gate opens — the app behind it can start loading data. */
  public readonly ready = output<void>();
  /** Fires when the server says the link does not work: the page drops what it kept for that link. */
  public readonly refused = output<void>();

  protected readonly access = signal<CompanionAccessPayload | null>(null);
  protected readonly checking = signal(false);
  protected readonly confirming = signal(false);
  protected readonly cooldown = signal(0);
  protected readonly error = signal<string | null>(null);
  protected readonly sending = signal(false);
  protected readonly sentTo = signal<string | null>(null);
  /** The code to enter in an unpaid demo workspace, which sends none. Null everywhere else. */
  protected readonly demoCode = signal<string | null>(null);
  /** In a demo nothing is sent again; asking again only gives the same code more time. */
  protected readonly resendLabel = computed(() => (this.demoCode() ? 'Restart the code’s 10 minutes' : 'Resend code'));
  protected readonly state = signal<'loading' | 'unreachable' | CompanionAccessPayload['state']>('loading');

  protected readonly view = computed<GateView>(() => {
    const state = this.state();
    if (state === 'loading') return 'loading';
    if (state === 'unreachable') return 'unreachable';
    if (state === 'ready') return 'ready';
    if (state === 'pending_approval') return 'pending';
    if (state === 'need_verification') return 'verify';
    // The identity form hands back a claim; from that point the code entry takes over,
    // which is why this checks the claim first rather than the server state.
    if (state === 'need_identity') return this.verifyToken() ? 'verify' : 'identity';
    if (state === 'unassigned') return 'unassigned';
    // Opened without a link, so there is no link to call inactive: this phone has no valid session.
    return this.kind() === 'session' ? 'signed_out' : 'dead';
  });

  /** This phone is still signed in, although the link that was opened is not active. */
  protected readonly hasSession = computed(() => this.session.sessionToken() != null);

  protected readonly waitingText = computed<string | null>(() => {
    const waiting = this.waiting();
    const view = this.view();
    if (waiting === 0 || view === 'ready' || view === 'loading') return null;
    if (view === 'unreachable') return noSignalText(waiting);
    if (view === 'dead' && this.hasSession()) {
      return waiting === 1
        ? '1 result is waiting on this phone. To send it, tap Continue where you left off.'
        : `${waiting} results are waiting on this phone. To send them, tap Continue where you left off.`;
    }
    // Neither page has a sign-in field.
    if (view === 'signed_out' || view === 'dead') {
      return waiting === 1
        ? '1 result is waiting on this phone. To send it, sign in again on this phone and open your assignment.'
        : `${waiting} results are waiting on this phone. To send them, sign in again on this phone and open your assignment.`;
    }
    return waiting === 1
      ? '1 result is waiting on this phone. To send it, sign in here and open your assignment.'
      : `${waiting} results are waiting on this phone. To send them, sign in here and open your assignment.`;
  });

  protected readonly verifyHeading = computed(() => {
    const name = this.access()?.volunteerName;
    return name ? `Hi ${name}. Let’s confirm it’s you` : 'Let’s confirm it’s you';
  });

  protected codeValue = '';
  protected joinName = '';
  protected joinContact = '';

  /**
   * The credential the verify calls use.
   *
   * Identical to `token()` on every path but one: a join code names an ORGANIZATION, so
   * it cannot verify anybody. The identity step swaps in the one-shot claim that names
   * the person, and everything downstream is unchanged.
   */
  protected readonly verifyToken = signal<string | null>(null);
  /** The channel a QR joiner gave us, so "resend code" has somewhere to send it. */
  protected readonly joinChannel = signal<CompanionVerifyChannel | null>(null);

  private readonly destroyRef = inject(DestroyRef);
  private readonly session = inject(CompanionSessionService);
  private cooldownTimer: ReturnType<typeof setInterval> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private failures = 0;

  public ngOnInit(): void {
    const onOnline = (): void => {
      if (this.state() === 'unreachable') void this.refresh();
    };
    window.addEventListener('online', onOnline);
    this.destroyRef.onDestroy(() => {
      window.removeEventListener('online', onOnline);
      this.stopPolling();
      if (this.cooldownTimer) clearInterval(this.cooldownTimer);
    });
    void this.refresh();
  }

  protected async checkNow(): Promise<void> {
    this.checking.set(true);
    try {
      await this.refresh();
    } finally {
      this.checking.set(false);
    }
  }

  /** The message was about the code that was sent, not about the one being typed now. */
  protected onCode(code: string): void {
    this.codeValue = code;
    this.error.set(null);
  }

  protected async confirm(event: Event): Promise<void> {
    event.preventDefault();
    if (this.codeValue.length !== 6 || this.confirming()) return;
    this.confirming.set(true);
    this.error.set(null);
    try {
      const result = await this.session.verifyConfirm(this.verifyKind(), this.credential(), this.codeValue);
      this.codeValue = '';
      if (result.status === 'ready') {
        this.state.set('ready');
        this.ready.emit();
      } else {
        this.state.set('pending_approval');
        this.startPolling();
      }
    } catch (err: unknown) {
      this.error.set(err instanceof CompanionApiError ? err.message : 'We couldn’t check that code. Try again.');
    } finally {
      this.confirming.set(false);
    }
  }

  /**
   * Step one of a QR join: name plus one contact. Everything after this is the same
   * code-entry screen every other volunteer sees — deliberately not a second flow.
   */
  protected async submitIdentity(event: Event): Promise<void> {
    event.preventDefault();
    if (this.sending()) return;
    const code = this.token();
    const contact = this.joinContact.trim();
    if (!code || !this.joinName.trim() || !contact) return;
    if (contact.includes('@') && !emailSchema.safeParse(contact).success) {
      this.error.set('Enter a complete email address, like name@example.com.');
      return;
    }
    // Without the @ it would be read as a mobile number, so say what each of the two looks like.
    if (!contact.includes('@') && !looksLikeMobile(contact)) {
      this.error.set(
        /\p{L}/u.test(contact)
          ? 'Enter a complete email address, like name@example.com, or a mobile number.'
          : 'Enter the complete mobile number, with the area code.',
      );
      return;
    }
    this.sending.set(true);
    this.error.set(null);
    try {
      // One field, two channels: an '@' is the only thing that distinguishes them, and
      // making someone pick from a radio group first is a question they can already answer.
      const looksLikeEmail = contact.includes('@');
      const [first, ...rest] = this.joinName.trim().split(/\s+/);
      const result = await this.session.joinStart({
        code,
        first_name: first ?? contact,
        ...(rest.length ? { last_name: rest.join(' ') } : {}),
        ...(looksLikeEmail ? { email: contact } : { mobile: contact }),
      });
      this.verifyToken.set(result.claim);
      this.joinChannel.set(result.channel);
      this.sentTo.set(result.masked);
      this.demoCode.set(result.demo_code ?? null);
      this.startCooldown();
    } catch (err: unknown) {
      this.error.set(err instanceof CompanionApiError ? err.message : 'We couldn’t sign you up. Try again.');
    } finally {
      this.sending.set(false);
    }
  }

  protected resend(): void {
    const sent = this.sentTo();
    this.error.set(null);
    // On the join path there is no channel picker to fall back to — the volunteer gave
    // exactly one contact — so resend to it rather than emptying the screen.
    const joinChannel = this.joinChannel();
    if (joinChannel) {
      void this.send(joinChannel);
      return;
    }
    this.sentTo.set(null);
    // Re-open the channel picker; if there was exactly one channel, resend directly.
    const contacts = this.access()?.contacts ?? [];
    const only = contacts.length === 1 ? contacts[0] : undefined;
    if (only && sent) void this.send(only.channel);
  }

  /** Back to the sign-up form, for someone who gave a mobile number and gets no text. Their name stays. */
  protected useEmailInstead(): void {
    this.verifyToken.set(null);
    this.joinChannel.set(null);
    this.sentTo.set(null);
    this.codeValue = '';
    this.joinContact = '';
    this.error.set(null);
  }

  protected async send(channel: CompanionVerifyChannel): Promise<void> {
    if (this.sending()) return;
    this.sending.set(true);
    this.error.set(null);
    try {
      const { masked, demo_code } = await this.session.verifyStart(this.verifyKind(), this.credential(), channel);
      this.sentTo.set(masked);
      this.demoCode.set(demo_code ?? null);
      this.startCooldown();
    } catch (err: unknown) {
      this.error.set(err instanceof CompanionApiError ? err.message : 'We couldn’t send a code. Try again.');
    } finally {
      this.sending.set(false);
    }
  }

  /**
   * Never rejects: getAccess maps every failure to the transient
   * 'unreachable' state, so the `void this.refresh()` calls in ngOnInit and
   * the approval poll can't become unhandled rejections on an offline tick.
   */
  private async refresh(): Promise<void> {
    const access = await this.session.getAccess(this.kind(), this.token());
    if (access.state === 'unreachable') {
      // Transient failure: never demote a real state (a pending screen stays
      // pending through an offline poll tick). Keep polling so the gate
      // recovers on its own once the connection returns.
      const current = this.state();
      if (current !== 'loading' && current !== 'unreachable') {
        this.startPolling();
        return;
      }
      this.stopPolling();
      if (this.openOffline()?.()) {
        this.state.set('ready');
        this.ready.emit();
        return;
      }
      this.state.set('unreachable');
      this.failures++;
      this.pollTimer = setTimeout(() => {
        this.pollTimer = null;
        void this.refresh();
      }, retryDelayMs(this.failures));
      return;
    }
    this.failures = 0;
    // The server refused this phone or this link, so the turf must not stay on it.
    if (access.state !== 'ready' && this.kind() !== 'join') deleteTurfCopy();
    this.access.set(access);
    this.demoCode.set(access.demo_code ?? null);
    if (access.state === 'dead') this.refused.emit();
    const wasReady = this.state() === 'ready';
    this.state.set(access.state);
    if (access.state === 'pending_approval') {
      this.startPolling();
    } else {
      this.stopPolling();
      if (access.state === 'ready' && !wasReady) this.ready.emit();
    }
  }

  /** The token the verify calls send: the join claim once we have one, else the link. */
  private credential(): string {
    return this.verifyToken() ?? this.token() ?? '';
  }

  /** 'session' never verifies — it is already past that point — so it maps to the link kind. */
  private verifyKind(): CompanionVerifyKind {
    const kind = this.kind();
    return kind === 'session' ? 'turf' : kind;
  }

  private startCooldown(): void {
    this.cooldown.set(RESEND_COOLDOWN_S);
    if (this.cooldownTimer) clearInterval(this.cooldownTimer);
    this.cooldownTimer = setInterval(() => {
      const next = this.cooldown() - 1;
      this.cooldown.set(Math.max(0, next));
      if (next <= 0 && this.cooldownTimer) {
        clearInterval(this.cooldownTimer);
        this.cooldownTimer = null;
      }
    }, 1000);
  }

  private startPolling(): void {
    if (this.pollTimer) return;
    this.pollTimer = setInterval(() => void this.refresh(), POLL_MS);
  }

  private stopPolling(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }
}
