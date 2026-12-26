import { CUSTOM_ELEMENTS_SCHEMA, Component, computed, inject, input, output, signal } from '@angular/core';
import { FormField, type FieldTree } from '@angular/forms/signals';
import { RouterLink } from '@angular/router';
import { Notice } from '@uxcommon/components/notice/notice';
import { Icon } from '@icons/icon';

import { TimeZoneLabelPipe } from '../../../../shared/pipes/time-zone-label.pipe';
import {
  ONLY_SUBSCRIBED_TEXT,
  estimatedPeopleLabel,
  formatCount,
  localDateValue,
  preflightBandCopy,
  preflightGaugeClass,
  preflightSeverityClass,
  preflightSeverityIcon,
} from '../newsletter-add.helpers';
import {
  SCHEDULE_COACH,
  type PreflightView,
  type RegularNewsletterPayload,
  type SendQuota,
  type TimingMode,
} from '../newsletter-add.model';
import { NewsletterComposeState } from '../newsletter-add.state';
import { DateFormatService } from '../../../../shared/services/date-format.service';

/**
 * Step 4 of the newsletter wizard: the summary of what is about to be sent, the send-now or
 * schedule choice, and the deliverability check.
 *
 * It reads the draft from `NewsletterComposeState` and writes the timing fields through the
 * wizard's one form, passed in as `form`; every timing change marks the draft as changed in the
 * shared state. The deliverability result and the send allowance are worked out by the wizard
 * (they also decide whether Send is allowed) and passed in. Send itself is the wizard's footer
 * button, not part of this step.
 *
 * The host element is `display: contents`, so the step's two blocks stay direct flex items of the
 * wizard's form and keep its `gap-6` spacing. `CUSTOM_ELEMENTS_SCHEMA` is for the `calendar-date`
 * web component (cally).
 */
@Component({
  selector: 'pc-newsletter-add-review-step',
  imports: [FormField, Icon, Notice, RouterLink, TimeZoneLabelPipe],
  templateUrl: './newsletter-add-review-step.html',
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  host: { class: 'contents' },
})
export class NewsletterAddReviewStepComponent {
  private readonly dates = inject(DateFormatService);
  private readonly compose = inject(NewsletterComposeState);

  /** The wizard's one form. This step binds the send time and writes the timing mode and date. */
  public readonly form = input.required<FieldTree<RegularNewsletterPayload>>();
  /** The monthly send allowance; null until loaded, or when the load failed. */
  public readonly sendQuota = input.required<SendQuota | null>();
  /** Set when the workspace is over its plan's subscriber cap, which blocks sending. */
  public readonly subscriberCapBlock = input.required<SendQuota['subscriberCapBlock']>();
  /** The deliverability result to show: the full server check, or the instant local one. */
  public readonly preflightView = input.required<PreflightView>();
  /** True while a full deliverability check is running; disables its button. */
  public readonly preflightRunning = input.required<boolean>();

  /** "Run full check" / "Re-run full check" was clicked. */
  public readonly runPreflight = output<void>();

  protected readonly regularPayload = this.compose.payload;
  protected readonly estimatedAudienceCount = this.compose.estimatedAudienceCount;
  protected readonly showFieldErrors = this.compose.showFieldErrors;
  protected readonly showDatePicker = signal(false);
  /** The zone the send time is typed in, or null until it is known. */
  protected readonly zone = this.compose.zone;
  /** The moment whose zone name is shown: "EST" or "EDT" depends on the day. */
  protected readonly zoneNameAt = computed(() => this.compose.scheduledAt() ?? new Date());

  protected readonly scheduleCoach = SCHEDULE_COACH;
  protected readonly formatCount = formatCount;
  protected readonly estimatedPeopleLabel = estimatedPeopleLabel;
  protected readonly onlySubscribedText = ONLY_SUBSCRIBED_TEXT;
  protected readonly preflightBandCopy = preflightBandCopy;
  protected readonly preflightGaugeClass = preflightGaugeClass;
  protected readonly preflightSeverityClass = preflightSeverityClass;
  protected readonly preflightSeverityIcon = preflightSeverityIcon;

  /** True when the selected audience is larger than what's left of the monthly allowance. */
  protected readonly quotaShortfall = computed(() => {
    const quota = this.sendQuota();
    if (!quota || quota.remaining == null) return false;
    return this.estimatedAudienceCount() > quota.remaining;
  });
  protected readonly quotaResetLabel = computed(() => {
    const resetsAt = this.sendQuota()?.resetsAt;
    return this.dates.format(resetsAt, 'compact');
  });

  protected selectedTemplateName(): string | null {
    return this.compose.selectedTemplateName();
  }

  // --- Schedule -------------------------------------------------------------

  protected onScheduledDateChange(event: unknown): void {
    const value = this.normalizeCalendarValue(event) ?? '';
    const state = this.form().scheduledDate();
    state.value.set(value);
    state.markAsDirty();
    state.markAsTouched();
    this.compose.markDirty();
    this.showDatePicker.set(false);
  }

  protected scheduledDateDisplay(): string {
    return this.compose.scheduledDateLabel() || 'Select a date';
  }

  /** The Timing row: the picked date and time, or which of the two is still missing. */
  protected timingSummary(): string {
    const { timingMode, scheduledDate, scheduledTime } = this.regularPayload();
    if (timingMode !== 'schedule') return 'Send now';
    if (!scheduledDate) return 'No date chosen';
    const when = this.compose.scheduledWhenLabel();
    return scheduledTime ? when : `${when}, no time chosen`;
  }

  protected scheduledDateValue(): string {
    return this.regularPayload().scheduledDate;
  }

  protected timingNeedsDate(): boolean {
    return this.compose.requiresScheduleDate();
  }

  protected toggleDatePicker(): void {
    this.showDatePicker.update((open) => !open);
  }

  protected setTimingMode(mode: TimingMode): void {
    this.form().timingMode().value.set(mode);
    this.compose.markDirty();
  }

  protected onTimingChange(): void {
    this.compose.markDirty();
  }

  // --- Internals ------------------------------------------------------------

  private normalizeCalendarValue(event: unknown): string | null {
    const raw = this.readCalendarRaw(event);
    if (!raw) return null;
    const text = String(raw).trim();
    if (!text) return null;
    if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);
    const parsed = new Date(text);
    return Number.isNaN(parsed.getTime()) ? null : localDateValue(parsed);
  }

  private readCalendarRaw(event: unknown): string | null {
    if (typeof event === 'string') return event;
    if (!event || typeof event !== 'object') return null;
    const e = event as Record<string, unknown>;
    const detail = e['detail'];
    if (typeof detail === 'string') return detail;
    if (detail && typeof detail === 'object' && typeof (detail as Record<string, unknown>)['value'] === 'string') {
      return (detail as Record<string, unknown>)['value'] as string;
    }
    const target = e['target'];
    if (target && typeof target === 'object' && typeof (target as Record<string, unknown>)['value'] === 'string') {
      return (target as Record<string, unknown>)['value'] as string;
    }
    if (typeof e['value'] === 'string') return e['value'] as string;
    return null;
  }
}
