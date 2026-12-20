import {
  afterNextRender,
  Component,
  DestroyRef,
  type ElementRef,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';

const SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
const LOAD_TIMEOUT_MS = 15_000;

export const BOT_CHECK_UNAVAILABLE =
  'The security check could not load. Turn off any ad or script blocker for this page, then reload it.';
export const BOT_CHECK_UNFINISHED = 'The security check is not finished. If it shows a box, tick it. Then try again.';

/** The part of Cloudflare's script this page uses. developers.cloudflare.com/turnstile/get-started/client-side-rendering */
interface Turnstile {
  render(element: HTMLElement, options: Record<string, unknown>): string | undefined;
  reset(widgetId: string): void;
  remove(widgetId: string): void;
}

function loadedTurnstile(): Turnstile | undefined {
  return (window as Window & { turnstile?: Turnstile }).turnstile;
}

let scriptRequest: Promise<void> | undefined;

/** Loaded once for the page. After a failure the next visit to this step asks again. */
function loadScript(): Promise<void> {
  if (loadedTurnstile()) return Promise.resolve();
  scriptRequest ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    const timer = setTimeout(() => reject(new Error('timed out')), LOAD_TIMEOUT_MS);
    script.src = SCRIPT_URL;
    script.async = true;
    script.onload = () => {
      clearTimeout(timer);
      resolve();
    };
    script.onerror = () => {
      clearTimeout(timer);
      script.remove();
      reject(new Error('blocked'));
    };
    document.head.appendChild(script);
  }).catch((err: unknown) => {
    scriptRequest = undefined;
    throw err;
  });
  return scriptRequest;
}

/** Cloudflare's check that the visitor is a person. Emits a token when passed and '' when it lapses. */
@Component({
  selector: 'pc-bot-check',
  template: `
    <div #holder class="min-h-[65px]"></div>
    <p class="label-text-alt whitespace-normal text-warning" role="status">{{ status() }}</p>
  `,
})
export class BotCheck {
  public readonly siteKey = input.required<string>();
  public readonly action = input.required<string>();
  public readonly token = output<string>();

  private readonly holder = viewChild.required<ElementRef<HTMLElement>>('holder');
  protected readonly status = signal('');
  private readonly _unavailable = signal(false);
  /** True when the check cannot run in this browser, so waiting for it would not help. */
  public readonly unavailable = this._unavailable.asReadonly();

  private widgetId: string | undefined;
  private destroyed = false;

  constructor() {
    afterNextRender(() => void this.start());
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      if (this.widgetId !== undefined) loadedTurnstile()?.remove(this.widgetId);
    });
  }

  /** A token works once, so a refused sign-up needs a new one. */
  public reset(): void {
    this.token.emit('');
    if (this.widgetId !== undefined) loadedTurnstile()?.reset(this.widgetId);
  }

  private async start(): Promise<void> {
    try {
      await loadScript();
    } catch {
      this.fail();
      return;
    }
    if (this.destroyed) return;
    this.widgetId = loadedTurnstile()?.render(this.holder().nativeElement, {
      sitekey: this.siteKey(),
      action: this.action(),
      theme: 'auto',
      size: 'flexible',
      'response-field': false,
      callback: (token: string) => {
        this._unavailable.set(false);
        this.status.set('');
        this.token.emit(token);
      },
      'expired-callback': () => {
        this.token.emit('');
        this.status.set('The security check expired and is running again.');
      },
      'timeout-callback': () => {
        this.token.emit('');
        this.status.set(BOT_CHECK_UNFINISHED);
      },
      'error-callback': () => {
        this.fail();
        return true;
      },
      'unsupported-callback': () => this.fail(),
    });
    if (this.widgetId === undefined) this.fail();
  }

  private fail(): void {
    if (this.destroyed) return;
    this.token.emit('');
    this._unavailable.set(true);
    this.status.set(BOT_CHECK_UNAVAILABLE);
  }
}
