import { Injectable } from '@angular/core';

/** How long a general error message waits for the page to report the same failure itself. */
export const GENERAL_ERROR_HOLD_MS = 250;

/** The support reference that an unexpected error ends with (`withSupportReference` in the CRM). */
export const REFERENCE_AT_END = /Reference: ([A-Za-z0-9_-]{8,64})$/;

/** Advice that is wrong when the server refused the request, at the end of a page's message. */
const RETRY_ADVICE_AT_END = /(?<=[.!?…”"])\s+(?:Please )?(?:try|refresh|reload|check your connection)\b[^.!?]*[.!?]?$/i;

/**
 * What happens to a general message when the page reports the same failure in its own words:
 * - `generic`: it is dropped, except that a support reference in it is added to the page's words.
 * - `reason`: the server says why, so it is added to the page's words. A last sentence of the page
 *   that says to try again is left out: the same request would be refused again.
 * - `replace`: it is shown in place of the page's words (no connection, or a change that may or may
 *   not have been saved).
 */
export type HeldErrorKind = 'generic' | 'reason' | 'replace';

/** A failed request whose message is not shown yet, because the page may report it. */
interface HeldFailure {
  readonly text: string;
  /** Null when the caller asked to report the failure itself: then nothing is shown for it here. */
  readonly show: ((text: string) => void) | null;
  readonly kind: HeldErrorKind;
  /** True until the browser has run the code that waited for this request. */
  fresh: boolean;
}

/**
 * Makes one failed request give one message. The shared request code gives the general message here,
 * and `AlertService.showError` asks here which failure a page's message reports.
 *
 * A general message is dropped only when the page reports the same failure within
 * {@link GENERAL_ERROR_HOLD_MS}: with the same text or support reference, or, with any text, straight after the failure
 * and when no other failure could be meant. In every other case it is shown, so a failure can get a
 * message too many but never none.
 */
@Injectable({ providedIn: 'root' })
export class HeldErrors {
  /** Oldest first. */
  private held: HeldFailure[] = [];
  /** Error messages shown while several failures were fresh, so that none could be matched yet. */
  private unmatchedReports = 0;
  private showing = false;

  /**
   * `show` is called with the text unless the page reports the failure first. `kind` says what is
   * kept of the text when the page does.
   */
  public hold(text: string, show: (text: string) => void, kind: HeldErrorKind = 'generic'): void {
    this.add({ text, show, kind, fresh: true });
  }

  /**
   * A request failed and its caller reports that itself. Nothing is shown here, but the caller's
   * message must not be taken for the report of another failure that is waiting.
   */
  public leaveToCaller(text: string): void {
    this.add({ text, show: null, kind: 'generic', fresh: true });
  }

  /** Finds the failure that a page's error message reports, and returns the text to show for it. */
  public matchReport(text: string): string {
    if (this.showing) return text;
    // The newest: a page reports a failure right after it happened.
    const reference = referenceOf(text);
    const sameFailure = this.held
      .filter((h) => h.text === text || (reference !== undefined && referenceOf(h.text) === reference))
      .at(-1);
    if (sameFailure) {
      this.release(sameFailure);
      this.releaseReported();
      return text;
    }

    const [first, ...others] = this.held.filter((h) => h.fresh);
    if (!first) return text;
    if (others.length > 0) {
      this.unmatchedReports++;
      this.releaseReported();
      return text;
    }
    this.release(first);
    this.unmatchedReports = 0;
    return first.show ? combined(first, text) : text;
  }

  private add(failure: HeldFailure): void {
    this.held.push(failure);
    // The code waiting for the request runs before the next timer, so its message comes before this.
    setTimeout(() => {
      failure.fresh = false;
      if (!this.held.some((h) => h.fresh)) this.unmatchedReports = 0;
    }, 0);
    setTimeout(() => {
      if (!this.release(failure) || !failure.show) return;
      this.showing = true;
      try {
        failure.show(failure.text);
      } finally {
        this.showing = false;
      }
    }, GENERAL_ERROR_HOLD_MS);
  }

  /** False when it was released before. */
  private release(failure: HeldFailure): boolean {
    const wasHeld = this.held.includes(failure);
    this.held = this.held.filter((h) => h !== failure);
    return wasHeld;
  }

  /** Once there are as many messages as fresh failures, each failure has its own. */
  private releaseReported(): void {
    const fresh = this.held.filter((h) => h.fresh);
    if (this.unmatchedReports === 0 || this.unmatchedReports < fresh.length) return;
    this.unmatchedReports = 0;
    // What the page's message could not include is still shown.
    for (const failure of fresh) {
      if (failure.kind === 'generic' && !REFERENCE_AT_END.test(failure.text)) this.release(failure);
    }
  }
}

/** The id in the support reference that `text` ends with. The server gives every request its own. */
function referenceOf(text: string): string | undefined {
  return REFERENCE_AT_END.exec(text)?.[1];
}

/** The one text for a failure that the page reports in its own words. */
function combined(failure: HeldFailure, pageText: string): string {
  if (failure.kind === 'replace') return failure.text;
  if (failure.kind === 'reason') pageText = pageText.replace(RETRY_ADVICE_AT_END, '');
  const addition = failure.kind === 'reason' ? failure.text : REFERENCE_AT_END.exec(failure.text)?.[0];
  if (!addition || contains(pageText, addition)) return pageText;
  if (contains(addition, pageText)) return addition;
  return `${/[.!?]$/.test(pageText) ? pageText : `${pageText}.`} ${addition}`;
}

/** Ignores case and the full stop at the end, so that the same sentence is not shown twice. */
function contains(text: string, part: string): boolean {
  const plain = (value: string): string =>
    value
      .trim()
      .replace(/[.!?]$/, '')
      .toLowerCase();
  return plain(text).includes(plain(part));
}
