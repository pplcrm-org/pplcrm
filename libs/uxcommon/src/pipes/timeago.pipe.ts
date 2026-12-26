import { ChangeDetectorRef, OnDestroy, Pipe, PipeTransform, inject } from '@angular/core';

export interface TimeAgoOptions {
  thresholdDays?: number;
  style?: 'long' | 'short' | 'compact' | string;
  compact?: boolean;
  hideSuffix?: boolean;
  /** Writes the date once `thresholdDays` have passed. Without it, the browser's own format is used. */
  formatDate?: (date: Date) => string;
  // Index signature ensures any other existing options in your codebase are accepted
  [key: string]: any;
}

const DAYS_PER_YEAR = 365;
const MS_PER_DAY = 86_400_000;

@Pipe({
  name: 'timeAgo', // Matched to your template casing
  pure: false, // Must be false to update the UI over time
})
export class TimeAgoPipe implements PipeTransform, OnDestroy {
  private timerId: ReturnType<typeof setTimeout> | null = null;
  private lastValue?: string | number | Date | null;
  private lastOptsJson?: string;
  private lastResult = '';

  private readonly cdr = inject(ChangeDetectorRef);

  public transform(value: string | number | Date | null | undefined, opts?: TimeAgoOptions): string {
    const oldDate = this.dateBeyondThreshold(value, opts);
    if (oldDate && opts?.formatDate) {
      // An old date needs no timer, and is written again each time because the format can change.
      this.clearTimer();
      return opts.formatDate(oldDate);
    }

    // Stringify options to avoid pure:false memory reference loops
    const optsJson = opts ? JSON.stringify(opts) : '';

    // Only recalculate if the date OR the options have actually changed
    if (this.lastValue === value && this.lastOptsJson === optsJson && this.timerId) {
      return this.lastResult;
    }

    this.lastValue = value;
    this.lastOptsJson = optsJson;
    this.clearTimer();

    if (!value) {
      this.lastResult = '';
      return this.lastResult;
    }

    const date = new Date(value);
    if (isNaN(date.getTime())) {
      this.lastResult = String(value);
      return this.lastResult;
    }

    const diffMs = new Date().getTime() - date.getTime();

    // Calculate and cache the result
    this.lastResult = this.formatTimeAgo(date, diffMs, opts);
    this.setupTimer(diffMs);

    return this.lastResult;
  }

  private dateBeyondThreshold(value: string | number | Date | null | undefined, opts?: TimeAgoOptions): Date | null {
    if (!value || opts?.thresholdDays === undefined) return null;
    const date = new Date(value);
    const ageDays = Math.floor(Math.abs(Date.now() - date.getTime()) / MS_PER_DAY);
    return ageDays >= opts.thresholdDays ? date : null;
  }

  private formatTimeAgo(date: Date, diffMs: number, opts?: TimeAgoOptions): string {
    const seconds = Math.floor(Math.abs(diffMs) / 1000);
    const minutes = Math.floor(seconds / 60);
    const hours = Math.floor(minutes / 60);
    const days = Math.floor(hours / 24);

    // If a threshold is set and exceeded, fallback to a standard date string
    if (opts?.thresholdDays !== undefined && days >= opts.thresholdDays) {
      return date.toLocaleDateString(undefined, {
        month: opts.style === 'short' ? 'short' : 'long',
        day: 'numeric',
        year: 'numeric',
      });
    }

    const suffix = opts?.hideSuffix ? '' : ' ago';

    // Handle compact/short styles
    if (opts?.compact || opts?.style === 'compact' || opts?.style === 'short') {
      if (seconds < 60) return 'now';
      if (minutes < 60) return `${minutes}m`;
      if (hours < 24) return `${hours}h`;
      return `${days}d`;
    }

    // Default long style
    if (seconds < 60) return 'just now';
    if (minutes === 1) return `a minute${suffix}`;
    if (minutes < 60) return `${minutes} minutes${suffix}`;
    if (hours === 1) return `an hour${suffix}`;
    if (hours < 24) return `${hours} hours${suffix}`;
    if (days === 1) return 'yesterday';
    if (days < 30) return `${days} days${suffix}`;

    const months = Math.floor(days / 30);
    if (months === 1) return `a month${suffix}`;
    // Twelve months of 30 days are 360 days, so the days decide when a year has passed.
    if (days < DAYS_PER_YEAR) return `${months} months${suffix}`;

    const years = Math.floor(days / DAYS_PER_YEAR);
    if (years === 1) return `a year${suffix}`;
    return `${years} years${suffix}`;
  }

  private setupTimer(diffMs: number): void {
    const seconds = Math.floor(Math.abs(diffMs) / 1000);
    const minutes = Math.floor(seconds / 60);

    let timeoutMs: number;

    // Scale update frequency based on age to save CPU
    if (seconds < 60) {
      timeoutMs = 10000; // 10 seconds
    } else if (minutes < 60) {
      timeoutMs = 60000; // 1 minute
    } else if (minutes < 1440) {
      timeoutMs = 3600000; // 1 hour
    } else {
      timeoutMs = 86400000; // 1 day
    }

    // Native setTimeout triggers Angular's zoneless scheduler internally
    // when markForCheck is called inside it.
    this.timerId = setTimeout(() => {
      // Without this the check at the top of transform() returns the old text for good.
      this.timerId = null;
      this.cdr.markForCheck();
    }, timeoutMs);
  }

  private clearTimer(): void {
    if (this.timerId) {
      clearTimeout(this.timerId);
      this.timerId = null;
    }
  }

  public ngOnDestroy(): void {
    this.clearTimer();
  }
}
