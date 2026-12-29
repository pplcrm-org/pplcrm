import {
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  OnInit,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { Router } from '@angular/router';
import { Icon } from '@icons/icon';

import { STALL_PIN_LENGTH, answerErrors } from '@common/companion';

import { CompanionSessionService } from '../gate/companion-api';
import { CompanionGate } from '../gate/companion-gate';
import { StallField } from './stall-field';
import { StallStore } from './stall-store';

/** How long the thank-you stays before the blank form returns by itself. */
export const THANKS_MS = 5000;
/** A form that someone started and walked away from is emptied after this long without a touch. */
export const IDLE_CLEAR_MS = 90_000;
const IDLE_CHECK_MS = 5000;
/** Wrong PINs in a row before the PIN field stops for a while. */
export const PIN_TRIES = 5;
export const PIN_LOCK_MS = 30_000;

/**
 * - `gate`: the volunteer proves who they are (the same gate as every volunteer link).
 * - `loading` / `unavailable`: getting the form for the first time needs a connection.
 * - `pin_setup`: the volunteer chooses the PIN that leaves sign-up mode.
 * - `form` / `thanks` / `paused`: what a member of the public sees.
 * - `pin_check` / `volunteer` / `forgot`: the volunteer's side, behind the PIN.
 */
type Mode =
  | 'gate'
  | 'loading'
  | 'unavailable'
  | 'pin_setup'
  | 'form'
  | 'thanks'
  | 'paused'
  | 'pin_check'
  | 'volunteer'
  | 'forgot';

/** The modes in which a member of the public may be at the tablet. */
const PUBLIC_MODES: ReadonlySet<Mode> = new Set<Mode>(['form', 'thanks', 'paused', 'pin_check', 'forgot']);

/**
 * `/s/:code` — sign-up sheet mode. A tablet on a stall table shows one published form to one member
 * of the public after another, with or without a connection.
 *
 * What the page guarantees to each person who types here:
 * - their entry is saved on the tablet before they are thanked, and they are told if it was not;
 * - the next person finds nothing of it: the fields are built anew, the browser is told not to
 *   remember them, Back does not return to them, and a form left half filled empties itself;
 * - they cannot reach anything but this form: every way out asks for the volunteer's PIN.
 *
 * The volunteer sees how many entries wait to upload, never what they contain.
 */
@Component({
  selector: 'pc-stall-page',
  imports: [CompanionGate, Icon, StallField],
  providers: [StallStore],
  host: {
    '(window:popstate)': 'onBack()',
    '(window:pageshow)': 'onPageShow($event)',
    '(document:visibilitychange)': 'onVisibilityChange()',
  },
  template: `
    @let current = mode();
    @switch (current) {
      @case ('gate') {
        <pc-companion-gate kind="join" [token]="code()" (ready)="onGateReady()">
          <div class="flex min-h-screen items-center justify-center">
            <span class="loading loading-spinner loading-md opacity-40" aria-label="Opening the sign-up sheet"></span>
          </div>
        </pc-companion-gate>
      }
      @case ('loading') {
        <div class="flex min-h-screen items-center justify-center">
          <span class="loading loading-spinner loading-md opacity-40" aria-label="Opening the sign-up sheet"></span>
        </div>
      }
      @case ('unavailable') {
        <div class="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center gap-4 p-6 text-center">
          <h1 class="text-xl font-semibold">{{ unavailableHeading() }}</h1>
          <p class="text-base-content/70">{{ unavailableDetail() }}</p>
          @if (waitingText(); as text) {
            <p class="text-base-content/70" role="status">{{ text }}</p>
          }
          @if (store.access() === 'ended') {
            <button type="button" class="btn btn-primary h-14 px-8 text-lg" (click)="signInAgain()">
              Sign in again
            </button>
          } @else {
            <button type="button" class="btn btn-primary h-14 px-8 text-lg" (click)="openSheet()">Try again</button>
          }
        </div>
      }
      @case ('pin_setup') {
        <div class="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-5 p-6">
          <header class="flex flex-col gap-2 text-center">
            <h1 class="text-xl font-semibold">Choose a PIN for this tablet</h1>
            <p class="text-base-content/70">
              The tablet will show only “{{ formName() }}”. To see how many entries are waiting or to leave sign-up
              mode, you enter this PIN. Members of the public cannot leave the form without it.
            </p>
          </header>
          <form class="flex flex-col gap-4" autocomplete="off" (submit)="savePin($event)">
            <label class="flex flex-col gap-2">
              <span class="text-base font-medium">{{ pinLength }}-digit PIN</span>
              <input
                class="input min-h-14 w-full text-center font-mono text-2xl tracking-[0.5em]"
                type="password"
                inputmode="numeric"
                autocomplete="off"
                name="stall-new-pin"
                data-pin
                [attr.maxlength]="pinLength"
                [value]="pinValue()"
                (input)="onPinInput($event)"
              />
            </label>
            <button type="submit" class="btn btn-primary h-14 w-full text-lg" [disabled]="!pinComplete()">
              @if (pinComplete()) {
                Start the sign-up sheet
              } @else {
                Enter {{ pinLength }} digits
              }
            </button>
          </form>
        </div>
      }
      @case ('form') {
        <main class="mx-auto flex min-h-screen w-full max-w-5xl flex-col p-6 md:p-10">
          <header class="mb-6">
            @if (orgName()) {
              <p class="text-sm font-semibold uppercase tracking-[0.07em] text-muted">{{ orgName() }}</p>
            }
            <h1 class="mt-1 text-3xl font-bold">{{ formName() }}</h1>
            @if (form()?.description) {
              <p class="mt-2 text-lg leading-relaxed text-base-content/75">{{ form()?.description }}</p>
            }
          </header>

          <!-- A new form element and new fields for each person. Angular keeps an element whose list item
               is the same object, so the list here is the person count: a new number, a new form. -->
          @for (sheet of sheets(); track sheet) {
            <form class="flex flex-1 flex-col" autocomplete="off" novalidate (submit)="submit($event)">
              <div class="grid gap-6 md:landscape:grid-cols-2">
                @for (field of fields(); track field.key) {
                  <pc-stall-field
                    [question]="field"
                    [person]="person()"
                    [error]="errors()[field.key]"
                    (answered)="setAnswer(field.key, $event)"
                  />
                }
              </div>

              @if (saveError()) {
                <p class="mt-6 text-lg text-error" role="alert">{{ saveError() }}</p>
              }

              <div class="mt-8 flex flex-col gap-3 sm:flex-row-reverse">
                <button type="submit" class="btn btn-primary h-16 flex-1 text-xl">
                  {{ form()?.submit_label || 'Submit' }}
                </button>
                <button type="button" class="btn btn-outline btn-accent h-16 px-8 text-lg" (click)="clearForm()">
                  Clear the form
                </button>
              </div>
            </form>
          }

          <footer class="mt-10 flex items-center justify-between gap-4 text-sm text-base-content/65">
            <span role="status">{{ footerText() }}</span>
            <button type="button" class="btn btn-ghost min-h-11 gap-2" (click)="askForPin()">
              <pc-icon name="lock-closed" [size]="4" />
              Volunteer
            </button>
          </footer>
        </main>
      }
      @case ('thanks') {
        <main class="mx-auto flex min-h-screen max-w-2xl flex-col items-center justify-center gap-5 p-8 text-center">
          <span class="text-success"><pc-icon name="check-circle" [size]="16" /></span>
          <h1 class="text-3xl font-bold" data-thanks>{{ form()?.thanks_title || 'Thank you!' }}</h1>
          <p class="text-xl leading-relaxed text-base-content/75">
            {{ form()?.thanks_body || 'Your response has been recorded.' }}
          </p>
          <button type="button" class="btn btn-primary mt-4 h-16 px-10 text-xl" (click)="nextPerson()">
            Next person
          </button>
        </main>
      }
      @case ('paused') {
        <main class="mx-auto flex min-h-screen max-w-2xl flex-col items-center justify-center gap-5 p-8 text-center">
          <h1 class="text-3xl font-bold">This sign-up sheet is paused</h1>
          <p class="text-xl leading-relaxed text-base-content/75">Please ask the volunteer at this table.</p>
          <button type="button" class="btn btn-outline mt-4 h-14 gap-2 px-8 text-lg" (click)="askForPin()">
            <pc-icon name="lock-closed" [size]="5" />
            Volunteer
          </button>
        </main>
      }
      @case ('pin_check') {
        <div class="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-5 p-6">
          <header class="flex flex-col gap-2 text-center">
            <h1 class="text-xl font-semibold">Volunteer PIN</h1>
            <p class="text-base-content/70">Enter the PIN you chose when you started this sign-up sheet.</p>
          </header>
          <form class="flex flex-col gap-4" autocomplete="off" (submit)="checkPin($event)">
            <input
              class="input min-h-14 w-full text-center font-mono text-2xl tracking-[0.5em]"
              type="password"
              inputmode="numeric"
              autocomplete="off"
              name="stall-pin"
              aria-label="Volunteer PIN"
              data-pin
              [attr.maxlength]="pinLength"
              [disabled]="pinLocked()"
              [value]="pinValue()"
              (input)="onPinInput($event)"
            />
            @if (pinError()) {
              <p class="text-center text-base text-error" role="alert">{{ pinError() }}</p>
            }
            <button
              type="submit"
              class="btn btn-primary h-14 w-full text-lg"
              [disabled]="!pinComplete() || pinLocked()"
            >
              @if (pinLocked()) {
                Wait half a minute, then try again
              } @else if (pinComplete()) {
                Continue
              } @else {
                Enter {{ pinLength }} digits
              }
            </button>
            <button type="button" class="btn btn-outline btn-accent h-14 w-full text-lg" (click)="backToPublic()">
              Back to the form
            </button>
            <button type="button" class="btn btn-soft btn-primary h-14 w-full text-lg" (click)="mode.set('forgot')">
              I forgot the PIN
            </button>
          </form>
        </div>
      }
      @case ('forgot') {
        <div class="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-5 p-6 text-center">
          <h1 class="text-xl font-semibold">Sign in again to choose a new PIN</h1>
          <p class="text-base-content/70">
            The sign-up sheet stops until you sign in with a code sent to your email or phone. This needs a connection.
            {{ keptText() }}
          </p>
          <button type="button" class="btn btn-primary h-14 w-full text-lg" (click)="signInAgain()">
            Sign in again
          </button>
          <button type="button" class="btn btn-outline btn-accent h-14 w-full text-lg" (click)="backToPublic()">
            Back to the form
          </button>
        </div>
      }
      @case ('volunteer') {
        <main class="mx-auto flex min-h-screen max-w-xl flex-col justify-center gap-6 p-6">
          <header class="flex flex-col gap-1">
            @if (orgName()) {
              <p class="text-sm font-semibold uppercase tracking-[0.07em] text-muted">{{ orgName() }}</p>
            }
            <h1 class="text-2xl font-bold">{{ formName() }}</h1>
          </header>

          <section class="rounded-xl border border-base-300 p-5" aria-live="polite">
            <p class="text-5xl font-bold tabular-nums" data-waiting>{{ store.waiting() }}</p>
            <p class="mt-1 text-lg">{{ waitingLabel() }}</p>
            <p class="mt-2 text-base-content/70">{{ uploadText() }}</p>
            @if (store.refused() > 0) {
              <p class="mt-3 rounded-lg border border-warning/40 bg-warning/10 p-3" role="status">
                {{ refusedText() }}
              </p>
              @if (store.refusedReasons().length > 0) {
                <ul class="mt-2 list-disc pl-5 text-left" data-refused-reasons>
                  @for (item of store.refusedReasons(); track item.reason) {
                    <li>{{ item.reason }}{{ item.count > 1 ? ' (' + item.count + ' entries)' : '' }}</li>
                  }
                </ul>
              }
            }
          </section>

          @if (store.access() === 'ended') {
            <p class="rounded-lg border border-warning/40 bg-warning/10 p-3" role="status">
              This tablet is signed out, so it takes no new entries. Sign in again to carry on. If your organizer ended
              your access, ask them: the entries on this tablet are kept until they are uploaded.
            </p>
          } @else if (store.access() === 'gone') {
            <p class="rounded-lg border border-warning/40 bg-warning/10 p-3" role="status">
              pplCRM no longer knows this sign-up sheet link. Ask your organizer for a new one. The entries on this
              tablet are kept.
            </p>
          } @else if (store.closed()) {
            <p class="rounded-lg border border-warning/40 bg-warning/10 p-3" role="status">
              Your organizer turned this sign-up sheet off, or its form is not published now. It takes no new entries.
              Entries people already made still upload.
            </p>
          }
          @if (!canStayAwake) {
            <p class="text-sm text-base-content/70">
              This browser cannot keep the screen on. Turn off auto-lock in the tablet’s settings while the sheet is
              out.
            </p>
          }

          <div class="flex flex-col gap-3">
            @if (canTakeEntries()) {
              <button type="button" class="btn btn-primary h-14 text-lg" (click)="backToPublic()">
                Back to the sign-up sheet
              </button>
            }
            @if (store.access() === 'ended') {
              <button type="button" class="btn btn-primary h-14 text-lg" (click)="signInAgain()">Sign in again</button>
            }
            @if (store.waiting() > 0) {
              <button
                type="button"
                class="btn btn-primary h-14 text-lg"
                [class.btn-soft]="canTakeEntries() || store.access() === 'ended'"
                [class.btn-outline]="!canTakeEntries() && store.access() !== 'ended'"
                [disabled]="store.uploading()"
                (click)="uploadNow()"
              >
                @if (store.uploading()) {
                  Uploading…
                } @else {
                  Upload now
                }
              </button>
            }
            @if (confirmingLeave()) {
              <div class="rounded-lg border border-base-300 p-4">
                <p class="font-medium">Leave sign-up mode on this tablet?</p>
                <p class="mt-1 text-base-content/70">{{ leaveText() }}</p>
                <div class="mt-3 flex gap-3">
                  <button type="button" class="btn btn-error h-14 flex-1 text-lg" (click)="leave()">
                    Leave sign-up mode
                  </button>
                  <button
                    type="button"
                    class="btn btn-outline btn-accent h-14 flex-1 text-lg"
                    (click)="confirmingLeave.set(false)"
                  >
                    Stay
                  </button>
                </div>
              </div>
            } @else {
              <button type="button" class="btn btn-outline btn-accent h-14 text-lg" (click)="confirmingLeave.set(true)">
                Leave sign-up mode
              </button>
            }
          </div>
        </main>
      }
      @default never;
    }
  `,
})
export class StallPage implements OnInit {
  /** Route param — the code from /s/:code. */
  public readonly code = input.required<string>();

  protected readonly store = inject(StallStore);
  private readonly session = inject(CompanionSessionService);
  private readonly router = inject(Router);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  protected readonly mode = signal<Mode>('loading');
  /** Counts the people who have used the sheet. A new number builds every field anew. */
  protected readonly person = signal(0);
  /** One item: the current person. The template builds the form from it, so a new person gets a new form. */
  protected readonly sheets = computed(() => [this.person()]);
  protected readonly errors = signal<Record<string, string>>({});
  protected readonly saveError = signal<string | null>(null);
  protected readonly pinValue = signal('');
  protected readonly pinError = signal<string | null>(null);
  protected readonly pinLocked = signal(false);
  protected readonly confirmingLeave = signal(false);

  protected readonly pinLength = STALL_PIN_LENGTH;
  protected readonly canStayAwake = 'wakeLock' in navigator;

  protected readonly form = computed(() => this.store.config()?.form ?? null);
  protected readonly fields = computed(() => this.form()?.fields ?? []);
  protected readonly formName = computed(() => this.form()?.name ?? 'Sign-up sheet');
  protected readonly orgName = computed(() => this.store.config()?.org_name ?? '');
  protected readonly pinComplete = computed(() => this.pinValue().length === STALL_PIN_LENGTH);
  protected readonly canTakeEntries = computed(
    () => this.store.access() === 'ok' && !this.store.closed() && this.form() != null,
  );

  /** For the member of the public: only whether the tablet is connected, and a count. */
  protected readonly footerText = computed(() => {
    const waiting = this.store.waiting();
    if (waiting === 0) return this.store.online() ? '' : 'No connection. Entries are saved on this tablet.';
    const count = waiting === 1 ? '1 entry' : `${waiting} entries`;
    return this.store.online() ? `${count} waiting to upload` : `No connection. ${count} saved on this tablet.`;
  });

  protected readonly waitingLabel = computed(() => {
    const waiting = this.store.waiting();
    if (waiting === 0) return 'entries waiting. Everything is uploaded.';
    return waiting === 1 ? 'entry waiting on this tablet' : 'entries waiting on this tablet';
  });

  protected readonly uploadText = computed(() => {
    if (this.store.waiting() === 0) return this.store.closed() ? '' : 'Each new entry uploads as soon as it is made.';
    if (!this.store.online()) return 'No connection right now. They upload by themselves when it returns.';
    return 'They upload by themselves. You can also press Upload now.';
  });

  protected readonly refusedText = computed(() => {
    const refused = this.store.refused();
    const count = refused === 1 ? '1 entry' : `${refused} entries`;
    return `pplCRM did not accept ${count} from this tablet. Nothing is lost: ${refused === 1 ? 'it stays' : 'they stay'} here. Contact your organizer, then press Upload now.`;
  });

  protected readonly waitingText = computed<string | null>(() => {
    const waiting = this.store.waiting();
    if (waiting === 0) return null;
    return waiting === 1
      ? '1 entry is saved on this tablet and waits to upload.'
      : `${waiting} entries are saved on this tablet and wait to upload.`;
  });

  protected readonly keptText = computed(() => {
    const waiting = this.store.waiting();
    if (waiting === 0) return '';
    return waiting === 1
      ? 'The 1 entry waiting on this tablet is kept.'
      : `The ${waiting} entries waiting on this tablet are kept.`;
  });

  protected readonly leaveText = computed(() => {
    const waiting = this.store.waiting();
    if (waiting === 0) {
      return this.store.closed()
        ? 'Every entry is uploaded. This link takes no new entries; ask your organizer for a new one.'
        : 'Every entry is uploaded. You can open the link again to start a new sheet.';
    }
    const count = waiting === 1 ? '1 entry is' : `${waiting} entries are`;
    return `${count} still waiting on this tablet. They are kept, but they upload only when this sign-up sheet link is opened again on this tablet with a connection.`;
  });

  protected readonly unavailableHeading = computed(() => {
    if (this.store.access() === 'ended') return 'This tablet is signed out';
    if (this.store.access() === 'gone') return 'This sign-up sheet link is not active';
    if (this.store.closed()) return 'This sign-up sheet is turned off';
    return 'No connection';
  });

  protected readonly unavailableDetail = computed(() => {
    if (this.store.access() === 'ended') return 'Sign in again to open the sign-up sheet.';
    if (this.store.access() === 'gone') return 'Ask your organizer for a new link.';
    if (this.store.closed()) {
      return 'Your organizer turned it off, or its form is not published now. Ask them for a new link.';
    }
    return 'The sign-up sheet needs a connection the first time it opens on a tablet. After that it works without one.';
  });

  private readonly answers = new Map<string, string>();
  private lastTouch = Date.now();
  private thanksTimer: ReturnType<typeof setTimeout> | null = null;
  private pinLockTimer: ReturnType<typeof setTimeout> | null = null;
  private wrongPins = 0;
  private wakeLock: WakeLockSentinel | null = null;
  private backGuarded = false;

  constructor() {
    const idleTimer = setInterval(() => this.clearIfLeft(), IDLE_CHECK_MS);
    inject(DestroyRef).onDestroy(() => {
      clearInterval(idleTimer);
      if (this.thanksTimer) clearTimeout(this.thanksTimer);
      if (this.pinLockTimer) clearTimeout(this.pinLockTimer);
      void this.wakeLock?.release().catch(() => undefined);
    });

    // The link was turned off or the tablet signed out while a person may be at the form.
    effect(() => {
      const usable = this.canTakeEntries();
      untracked(() => {
        if (!usable && (this.mode() === 'form' || this.mode() === 'thanks')) this.mode.set('paused');
        else if (usable && this.mode() === 'paused') this.showBlankForm();
      });
    });
  }

  public ngOnInit(): void {
    // A tablet that was left showing this sheet opens it again without the gate, which needs a
    // connection. The PIN it was started with still guards the way out.
    if (this.store.isRunning(this.code())) {
      this.enterSheet();
      void this.store.loadConfig();
    } else {
      this.mode.set('gate');
    }
  }

  protected onGateReady(): void {
    this.store.begin(this.code());
    void this.openSheet();
  }

  /** Gets the form, then asks for a PIN if this tablet has none yet. */
  protected async openSheet(): Promise<void> {
    this.mode.set('loading');
    const loaded = await this.store.loadConfig();
    if (loaded === 'open' || (loaded === 'unreachable' && this.form() != null)) {
      if (this.store.hasPin()) this.enterSheet();
      else this.startPinSetup();
      return;
    }
    this.mode.set('unavailable');
  }

  protected onPinInput(event: Event): void {
    const field = event.target as HTMLInputElement;
    const digits = field.value.replace(/\D/g, '').slice(0, STALL_PIN_LENGTH);
    field.value = digits;
    this.pinValue.set(digits);
    this.pinError.set(null);
  }

  protected savePin(event: Event): void {
    event.preventDefault();
    if (!this.pinComplete()) return;
    this.store.setPin(this.pinValue());
    this.pinValue.set('');
    this.enterSheet();
  }

  protected askForPin(): void {
    this.pinValue.set('');
    this.pinError.set(null);
    this.mode.set('pin_check');
    this.focusPin();
  }

  protected checkPin(event: Event): void {
    event.preventDefault();
    if (!this.pinComplete() || this.pinLocked()) return;
    const right = this.store.pinMatches(this.pinValue());
    this.pinValue.set('');
    if (right) {
      this.wrongPins = 0;
      this.confirmingLeave.set(false);
      // Nothing a person typed may stay behind the volunteer's screen.
      this.resetEntry();
      this.mode.set('volunteer');
      return;
    }
    this.wrongPins += 1;
    if (this.wrongPins < PIN_TRIES) {
      this.pinError.set('That PIN is not right. Try again.');
      return;
    }
    this.wrongPins = 0;
    this.pinLocked.set(true);
    this.pinError.set('Too many wrong PINs. Wait half a minute, then try again.');
    this.pinLockTimer = setTimeout(() => {
      this.pinLocked.set(false);
      this.pinError.set(null);
    }, PIN_LOCK_MS);
  }

  /** From the volunteer's screens back to what the public sees. */
  protected backToPublic(): void {
    if (this.canTakeEntries()) this.showBlankForm();
    else this.mode.set('paused');
  }

  /**
   * The volunteer proves who they are again: after a forgotten PIN, or when the tablet was signed
   * out. The old PIN goes; entries waiting on the tablet stay.
   */
  protected signInAgain(): void {
    this.store.clearPin();
    this.session.clearSession();
    this.resetEntry();
    this.mode.set('gate');
  }

  protected uploadNow(): void {
    void (this.store.refused() > 0 ? this.store.retryRefused() : this.store.sync());
  }

  protected leave(): void {
    this.store.leave();
    void this.wakeLock?.release().catch(() => undefined);
    this.wakeLock = null;
    this.backGuarded = false;
    void this.router.navigate(['/'], { replaceUrl: true });
  }

  protected setAnswer(key: string, value: string): void {
    this.answers.set(key, value);
    this.lastTouch = Date.now();
    this.saveError.set(null);
    if (this.errors()[key]) {
      this.errors.update((errors) => {
        const next = { ...errors };
        delete next[key];
        return next;
      });
    }
  }

  protected submit(event: Event): void {
    event.preventDefault();
    this.lastTouch = Date.now();
    const fields = this.fields();
    const errors = answerErrors(fields, this.answers);
    this.errors.set(errors);
    if (Object.keys(errors).length > 0) {
      const first = fields.find(({ key }) => errors[key]);
      afterNextRender(
        () =>
          this.host.nativeElement
            .querySelector<HTMLElement>(`[data-answer="${CSS.escape(first?.key ?? '')}"]`)
            ?.focus(),
        { injector: this.injector },
      );
      return;
    }

    const entry: Record<string, string> = {};
    for (const [key, value] of this.answers) {
      if (value.trim() !== '') entry[key] = value.trim();
    }
    // Saved on the tablet first. Only then is the person thanked.
    if (!this.store.add(entry)) {
      this.saveError.set('This tablet could not save your entry. Please tell the volunteer at this table.');
      return;
    }
    this.resetEntry();
    this.mode.set('thanks');
    this.thanksTimer = setTimeout(() => this.nextPerson(), THANKS_MS);
  }

  protected nextPerson(): void {
    if (this.mode() === 'thanks') this.showBlankForm();
  }

  protected clearForm(): void {
    this.showBlankForm();
  }

  /** Back must not show an earlier screen, and must not leave the sheet. */
  protected onBack(): void {
    if (!this.backGuarded) return;
    history.pushState({ stall: true }, '');
    if (this.mode() === 'thanks' || this.mode() === 'form') this.showBlankForm();
  }

  /** A page the browser restored from memory could show what the last person typed. */
  protected onPageShow(event: PageTransitionEvent): void {
    if (event.persisted && PUBLIC_MODES.has(this.mode())) this.backToPublic();
  }

  /** The browser drops the wake lock when the page is hidden. */
  protected onVisibilityChange(): void {
    if (document.visibilityState === 'visible' && this.backGuarded) void this.keepAwake();
  }

  /** The sheet is running: the screen stays on, Back is caught, uploads and checks run. */
  private enterSheet(): void {
    if (!this.backGuarded) {
      history.pushState({ stall: true }, '');
      this.backGuarded = true;
    }
    void this.keepAwake();
    this.store.watch();
    this.backToPublic();
  }

  private startPinSetup(): void {
    this.pinValue.set('');
    this.mode.set('pin_setup');
    this.focusPin();
  }

  private showBlankForm(): void {
    this.resetEntry();
    this.mode.set('form');
  }

  /** Forgets what the current person typed and builds new fields for the next one. */
  private resetEntry(): void {
    if (this.thanksTimer) clearTimeout(this.thanksTimer);
    this.thanksTimer = null;
    this.answers.clear();
    this.errors.set({});
    this.saveError.set(null);
    this.person.update((count) => count + 1);
    this.lastTouch = Date.now();
  }

  /** Empties a form that someone started and left. */
  private clearIfLeft(): void {
    if (this.mode() !== 'form' && this.mode() !== 'pin_check' && this.mode() !== 'forgot') return;
    if (Date.now() - this.lastTouch < IDLE_CLEAR_MS) return;
    const typed = [...this.answers.values()].some((value) => value !== '');
    if (this.mode() === 'form' && !typed) return;
    this.backToPublic();
  }

  private focusPin(): void {
    afterNextRender(() => this.host.nativeElement.querySelector<HTMLElement>('[data-pin]')?.focus(), {
      injector: this.injector,
    });
  }

  private async keepAwake(): Promise<void> {
    if (!this.canStayAwake || (this.wakeLock && !this.wakeLock.released)) return;
    try {
      this.wakeLock = await navigator.wakeLock.request('screen');
    } catch {
      // Refused, for example on low battery. The volunteer's screen says what to do without it.
    }
  }
}
