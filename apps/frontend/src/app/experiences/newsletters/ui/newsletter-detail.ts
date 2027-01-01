import { NgTemplateOutlet } from '@angular/common';
import { Component, DestroyRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { form } from '@angular/forms/signals';
import { DomSanitizer, type SafeHtml } from '@angular/platform-browser';
import { Router, RouterLink } from '@angular/router';

import {
  MarketingEmailType,
  NewsletterReportBounceType,
  NewsletterReportType,
  newsletterFilesTooLarge,
  newsletterFilesTooLargeMessage,
} from '../../../../../../../libs/common/src';
import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { createRequestGuard } from '@uxcommon/request-guard';
import { PcBreadcrumb } from '@uxcommon/components/breadcrumbs/breadcrumbs';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { DetailLayout } from '@uxcommon/components/detail-layout/detail-layout';
import { StatusBadge, type PcStatusType } from '@uxcommon/components/status-badge/status-badge';
import { createLoadingGate } from '@uxcommon/loading-gate';

import { getServerErrorCode, getUserErrorMessage, loadFailureReason } from '@frontend/services/api/user-message';
import { ModalShell } from '@uxcommon/components/modal-shell/modal-shell';
import { CAN_WRITE, CanWriteDirective } from '@uxcommon/write-access';
import { ONLY_SUBSCRIBED_TEXT, parseIdSets } from './newsletter-add.helpers';
import { DELETE_DRAFT_FAILED, deleteDraftDialog } from '../services/draft-deletion';
import { injectSendingSettings } from '../services/sending-settings';
import {
  SENDING_RELOAD_MS,
  isBeingSent,
  peopleLeftToMail,
  remainingAudienceSentence,
  resumeSendingDialog,
} from '../services/newsletter-resume';
import { NewslettersService } from '../services/newsletters-service';
import { FilesService } from '../../files/services/files.service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { downloadCsv } from '../../../shared/csv-download';
import { reloadWhile } from '../../../shared/reload-while';
import { DateFormatService } from '../../../shared/services/date-format.service';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { Input } from '@uxcommon/components/input/input';
import { LoadingBlock } from '@uxcommon/components/loading-block/loading-block';
import { Notice } from '@uxcommon/components/notice/notice';
import { UserAvatarComponent } from '@uxcommon/components/user-avatar/user-avatar';
import { countOf, formatNumber } from '@uxcommon/number-text';
import { ProgressBar } from '@uxcommon/components/progress-bar/progress-bar';
import { StatCard } from '@uxcommon/components/stat-card/stat-card';

const STATUS_TONE: Record<string, PcStatusType> = {
  archived: 'ghost',
  draft: 'ghost',
  paused: 'warning',
  queuing: 'info',
  scheduled: 'info',
  sending: 'info',
  sent: 'success',
};

const STATUS_LABEL: Record<string, string> = {
  archived: 'Archived',
  draft: 'Draft',
  paused: 'Paused',
  queuing: 'Sending',
  scheduled: 'Scheduled',
  sending: 'Sending',
  sent: 'Sent',
};

const BOUNCE_KIND_LABEL: Record<NewsletterReportBounceType['kind'], string> = {
  hard: 'Hard',
  soft: 'Soft',
  dropped: 'Dropped',
};

/** The 48-hour engagement chart: sixteen 3-hour buckets from the send moment. */
const CHART_BUCKET_HOURS = 3;
const CHART_BUCKETS = 16;
const MS_PER_HOUR = 3_600_000;
/** Providers throttle senders whose spam-report rate crosses ~0.1% of delivered. */
const SPAM_RATE_DANGER_PCT = 0.1;
/** Bounce rows shown inline; the full set goes through the CSV export. */
const BOUNCE_ROWS_SHOWN = 6;

/**
 * The font of the preview for text that names none, as in Gmail and Apple Mail. Without it the
 * browser shows such an email in Times. The email that is sent does not change.
 */
const PREVIEW_FONT = '<style>body{font-family:Arial,Helvetica,sans-serif}</style>';

/** For calls whose failure this page shows itself, or that are made again in a moment. */
const QUIET = { skipErrorHandler: true };

interface NewsletterAttachment {
  id: string;
  filename: string;
  size_bytes: number | null;
}

interface StatTile {
  label: string;
  value: string;
  valueClass: string;
  sub: string;
}

/** One thing a newsletter needs before it can be sent. */
interface SendStep {
  label: string;
  done: boolean;
  /** What is missing, for a step that is not done. */
  hint: string;
}

interface FunnelRow {
  label: string;
  count: string;
  share: string;
  width: number;
}

interface ChartBucket {
  opens: number;
  clicks: number;
  opensPct: number;
  clicksPct: number;
  tip: string;
}

interface CompareRow {
  label: string;
  current: string;
  delta: string | null;
  deltaClass: string;
  bars: { height: number; isCurrent: boolean }[];
}

@Component({
  selector: 'pc-newsletter-detail',
  imports: [
    CanWriteDirective,
    DetailLayout,
    EmptyState,
    Icon,
    Input,
    LoadFailed,
    LoadingBlock,
    ModalShell,
    NgTemplateOutlet,
    Notice,
    ProgressBar,
    RouterLink,
    StatCard,
    StatusBadge,
    UserAvatarComponent,
  ],
  templateUrl: './newsletter-detail.html',
})
export class NewsletterDetailComponent {
  readonly id = input.required<string>();

  protected readonly canWrite = inject(CAN_WRITE);
  private readonly service = inject(NewslettersService);
  private readonly filesSvc = inject(FilesService);
  private readonly alertSvc = inject(AlertService);
  private readonly dates = inject(DateFormatService);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly router = inject(Router);
  /** True once the user has left the page: an answer that arrives later must not open another one. */
  private destroyed = false;

  protected readonly loading = createLoadingGate();
  /** For the report and the files, which are read after the newsletter itself. */
  protected readonly reportLoading = createLoadingGate();
  protected readonly attachmentsLoading = createLoadingGate();
  private readonly sendingSettings = injectSendingSettings();
  protected readonly email = signal<MarketingEmailType | null>(null);
  protected readonly report = signal<NewsletterReportType | null>(null);
  /** The files of this newsletter. Null until they are read, and when they could not be read. */
  protected readonly attachments = signal<NewsletterAttachment[] | null>(null);
  /** A resend is also sent with the original's files. They are shown here but belong to the original. */
  protected readonly originalAttachments = signal<NewsletterAttachment[] | null>(null);
  protected readonly attachmentCount = computed(
    () => (this.attachments()?.length ?? 0) + (this.originalAttachments()?.length ?? 0),
  );
  /** Whether the number of files is known: a file that could not be read is not a file that is not there. */
  protected readonly attachmentsKnown = computed(
    () => this.attachments() !== null && this.originalAttachments() !== null,
  );
  protected readonly isDeleting = signal(false);
  protected readonly isExportingBounces = signal(false);
  protected readonly isUploadingAttachment = signal(false);
  protected readonly isCreatingList = signal(false);
  protected readonly isDuplicating = signal(false);
  protected readonly isResuming = signal(false);
  /** What is being done to the scheduled newsletter. While one runs, neither can be started. */
  protected readonly scheduleAction = signal<'send' | 'cancel' | null>(null);
  protected readonly emailExpanded = signal(false);
  private readonly sanitizer = inject(DomSanitizer);
  /** The email as it was written. Safe only because it is shown in a fully sandboxed frame, where nothing runs. */
  protected readonly contentPreview = computed<SafeHtml>(() =>
    this.sanitizer.bypassSecurityTrustHtml(PREVIEW_FONT + (this.email()?.html_content ?? '')),
  );

  // Resend to non-openers: dialog state + the approximate audience it will reach.
  protected readonly resendOpen = signal(false);
  protected readonly resendSubject = signal('');
  protected readonly resendField = form(this.resendSubject);
  protected readonly isResending = signal(false);
  /** The newsletter this one resends, or null. */
  private readonly resendOfId = computed(
    () => (this.email() as { resend_of_id?: string | null } | null)?.resend_of_id ?? null,
  );
  /** Sent originals only; a resend of a resend is refused server-side too. */
  protected readonly canResend = computed(() => {
    const em = this.email();
    return !!em && em.status === 'sent' && this.resendOfId() === null;
  });
  /** Export sits between two other buttons when the newsletter can be resumed or resent. A Viewer sees only Export. */
  protected readonly exportIsMiddleButton = computed(
    () => this.canWrite() && (this.canResend() || this.email()?.status === 'paused'),
  );
  protected readonly nonOpenerEstimate = computed(() => {
    const em = this.email();
    if (!em) return 0;
    return Math.max(0, (em.total_recipients ?? 0) - (em.unique_opens ?? 0));
  });

  /** Attachments can only be managed before a newsletter has gone out. */
  protected readonly canManageAttachments = computed(() => {
    const status = this.email()?.status;
    return status === 'draft' || status === 'scheduled';
  });

  protected readonly countOf = countOf;
  protected readonly onlySubscribedText = ONLY_SUBSCRIBED_TEXT;

  /** A "report" only exists once a send is (or was) underway; before that this page is plain details. */
  protected readonly isUnsent = computed(() => {
    const status = this.email()?.status;
    return status === 'draft' || status === 'scheduled';
  });

  /**
   * How many people this newsletter has been sent to so far. `total_recipients` is an estimate until the
   * send is complete, so the status decides: before that, only the position the send has reached counts.
   */
  private readonly sentCount = computed(() => {
    const email = this.email();
    if (!email || this.isUnsent()) return 0;
    const answered = email.delivered_count + (email.bounce_count ?? 0);
    const complete = email.status === 'sent' || (email.status === 'archived' && answered > 0);
    if (complete) return email.total_recipients;
    return Math.max(email.total_recipients - peopleLeftToMail(email), email.delivered_count);
  });
  /** How far a send has come. Only while it runs or is paused: after that the tiles give the result. */
  protected readonly sendProgress = computed(() => {
    const email = this.email();
    if (!email || email.total_recipients <= 0) return null;
    const unfinished = email.status === 'paused' || this.statusLabel(email.status) === STATUS_LABEL['sending'];
    return unfinished
      ? { sent: Math.min(this.sentCount(), email.total_recipients), total: email.total_recipients }
      : null;
  });
  protected readonly nothingSent = computed(() => this.sentCount() === 0);
  /** A rate is a share of what was delivered. With nothing delivered there is no rate. */
  private readonly hasRates = computed(() => (this.email()?.delivered_count ?? 0) > 0);

  /** The tags chosen for this newsletter. The lists come with the report, which knows their names. */
  protected readonly audienceTags = computed(() => {
    const { include, exclude } = parseIdSets(this.email()?.segments);
    return [
      ...include.map((name) => ({ name, included: true })),
      ...exclude.map((name) => ({ name, included: false })),
    ];
  });
  protected readonly hasAudience = computed(() => {
    const email = this.email();
    return parseIdSets(email?.target_lists).include.length > 0 || parseIdSets(email?.segments).include.length > 0;
  });
  protected readonly showsAudience = computed(
    () => this.audienceTags().length > 0 || (this.report()?.audience.lists.length ?? 0) > 0,
  );

  /** What a draft or scheduled newsletter needs. A step that cannot be judged yet is left out. */
  protected readonly sendSteps = computed<SendStep[]>(() => {
    const email = this.email();
    if (!email || !this.isUnsent()) return [];
    const filled = (value: string | null | undefined): boolean => (value ?? '').trim().length > 0;
    const steps: SendStep[] = [
      { label: 'Subject line', done: filled(email.subject), hint: 'Write the line people see first in their inbox.' },
      {
        label: 'Content',
        done: filled(email.html_content) || filled(email.plain_text_content),
        hint: 'Write the newsletter.',
      },
      { label: 'Audience', done: this.hasAudience(), hint: 'Choose the lists or tags it goes to.' },
    ];
    const report = this.report();
    if (report) {
      steps.push({
        label: 'Sender',
        done: filled(report.from?.name) && filled(report.from?.email),
        hint: 'Enter who it is from, or set a default sender under Workspace → Communications.',
      });
    }
    const address = this.sendingSettings.mailingAddress();
    if (address === 'set' || address === 'missing') {
      steps.push({
        label: 'Mailing address of your organization',
        done: address === 'set',
        hint: 'Set it under Workspace → Organization. It appears in the footer of every newsletter.',
      });
    }
    return steps;
  });
  protected readonly unsentHeading = computed(() => {
    if (this.email()?.status === 'scheduled') return 'Before it goes out';
    return this.canWrite() ? 'What to do before you send it' : 'What it needs before it can be sent';
  });
  protected readonly readyToSend = computed(() => this.sendSteps().every((step) => step.done));

  /** Only a finished send can say that every address accepted it. */
  protected readonly noBouncesText = computed(() => {
    if (this.nothingSent()) return 'Nothing has been sent yet.';
    return this.email()?.status === 'sent' ? 'No bounces. Every address accepted this send.' : 'No bounces so far.';
  });

  /** What "Paused" means for this newsletter, in plain words; null for every other status. */
  protected readonly pausedExplanation = computed(() => {
    const email = this.email();
    if (!email || email.status !== 'paused') return null;
    const left = peopleLeftToMail(email);
    const action = left > 0 ? 'continue' : 'check the audience again and finish the send';
    if (!this.canWrite()) return `Sending is paused. ${remainingAudienceSentence(left)}`;
    return `Sending is paused. ${remainingAudienceSentence(left)} Choose Resume sending to ${action}.`;
  });

  protected readonly eyebrow = computed(() => (this.isUnsent() ? 'Newsletter details' : 'Newsletter report'));

  /** Entity noun while loading; the record's real name (or explicit "Untitled") once loaded. */
  protected readonly pageTitle = computed(() => {
    const email = this.email();
    if (!email) return 'Newsletter';
    return email.name || 'Untitled newsletter';
  });

  protected readonly crumbs = computed<PcBreadcrumb[]>(() => [
    { label: 'Newsletters', route: '/newsletters' },
    { label: this.pageTitle() },
  ]);

  protected readonly sentSentence = computed(() => {
    const email = this.email();
    if (!email) return '';
    const from = this.report()?.from;
    const fromPart = from?.email ? ` · from ${from.name ? `${from.name} ` : ''}<${from.email}>` : '';
    if (email.status === 'sent' && email.send_date)
      return `Sent ${this.dates.formatDateTime(email.send_date)}${fromPart}`;
    if (email.status === 'scheduled' && email.send_date) {
      return `Scheduled for ${this.dates.formatDateTime(email.send_date)}${fromPart}`;
    }
    if (email.status === 'draft' && email.send_date) {
      return `Not scheduled yet, planned for ${this.dates.formatDateTime(email.send_date)}${fromPart}`;
    }
    if (email.status === 'paused') return `Sending stopped partway${fromPart}`;
    if (this.statusLabel(email.status) === STATUS_LABEL['sending']) return `Sending now${fromPart}`;
    return `Not sent yet${fromPart}`;
  });

  protected readonly tiles = computed<StatTile[]>(() => {
    const email = this.email();
    if (!email) return [];
    const report = this.report();
    const sent = this.sentCount();
    const delivered = email.delivered_count;

    // Averages across the earlier sends in this campaign (excludes this one).
    const history = (report?.previous_sends ?? []).filter((s) => s.id !== email.id);
    const avg = (values: number[]) => (values.length > 0 ? values.reduce((a, b) => a + b, 0) / values.length : null);
    const avgOpen = avg(history.map((s) => s.open_rate));
    const avgClick = avg(history.map((s) => s.click_rate));

    const bounceTotal = report ? report.bounces.total : email.bounce_count;
    const bounceSubParts: string[] = [];
    if (report && report.bounces.total > 0) {
      bounceSubParts.push(this.bounceKinds(report.bounces));
    }

    const noBounces =
      email.status === 'sent' ? 'Every address accepted mail' : sent > 0 ? 'None so far' : 'Nothing sent yet';

    return [
      {
        label: 'Delivered',
        value: this.formatNumber(delivered),
        valueClass: 'text-base-content',
        sub: sent > 0 ? `${this.pct(delivered, sent)} of ${this.formatNumber(sent)} sent` : 'Nothing sent yet',
      },
      {
        label: 'Open rate',
        value: this.formatRate(email.open_rate),
        valueClass: email.open_rate > 0 ? 'text-primary' : 'text-base-content',
        sub:
          `${countOf(email.unique_opens, 'unique open')}` +
          (avgOpen != null ? ` · avg ${this.formatPercent(avgOpen)}` : ''),
      },
      {
        label: 'Click rate',
        value: this.formatRate(email.click_rate),
        valueClass: email.click_rate > 0 ? 'text-secondary' : 'text-base-content',
        sub:
          `${countOf(report?.unique_clickers ?? email.unique_clicks, 'unique clicker')}` +
          (avgClick != null ? ` · avg ${this.formatPercent(avgClick)}` : ''),
      },
      {
        label: 'Bounces',
        value: this.formatNumber(bounceTotal),
        valueClass: bounceTotal > 0 ? 'text-warning' : 'text-base-content',
        sub: bounceSubParts.length > 0 ? bounceSubParts.join(' · ') : noBounces,
      },
    ];
  });

  protected readonly funnel = computed<FunnelRow[]>(() => {
    const email = this.email();
    if (!email) return [];
    const sent = this.sentCount();
    // An unfinished send is shown as a part of the whole audience.
    const all = Math.max(email.total_recipients, sent);
    const delivered = email.delivered_count;
    const opened = email.unique_opens;
    const clicked = this.report()?.unique_clickers ?? email.unique_clicks;
    if (sent === 0) return [];
    return [
      {
        label: 'Sent',
        count: this.formatNumber(sent),
        share: sent === all ? '100%' : `${this.pct(sent, all)} of ${this.formatNumber(all)}`,
        width: (sent / all) * 100,
      },
      {
        label: 'Delivered',
        count: this.formatNumber(delivered),
        share: `${this.pct(delivered, sent)} of sent`,
        width: (delivered / all) * 100,
      },
      {
        label: 'Opened',
        count: this.formatNumber(opened),
        share: delivered > 0 ? `${this.pct(opened, delivered)} of delivered` : '—',
        width: (opened / all) * 100,
      },
      {
        label: 'Clicked',
        count: this.formatNumber(clicked),
        share: opened > 0 ? `${this.pct(clicked, opened)} of opens` : '—',
        width: (clicked / all) * 100,
      },
    ];
  });

  protected readonly bounceRowsShown = computed<NewsletterReportBounceType[]>(
    () => this.report()?.bounces.rows.slice(0, BOUNCE_ROWS_SHOWN) ?? [],
  );

  protected readonly engagementChart = computed<ChartBucket[] | null>(() => {
    const report = this.report();
    if (!report || report.timeline.length === 0) return null;
    const email = this.email();
    const firstBucket = report.timeline[0];
    if (!firstBucket) return null;
    // Buckets start on the hour, so the chart does too: otherwise opens in the rest of the send hour
    // would fall before the start and be dropped.
    const firstTime = new Date(email?.send_date ?? firstBucket.time).getTime();
    const start = Math.floor(firstTime / MS_PER_HOUR) * MS_PER_HOUR;

    const buckets = Array.from({ length: CHART_BUCKETS }, () => ({ opens: 0, clicks: 0 }));
    for (const point of report.timeline) {
      const index = Math.floor((new Date(point.time).getTime() - start) / (CHART_BUCKET_HOURS * MS_PER_HOUR));
      if (index < 0 || index >= CHART_BUCKETS) continue; // engagement past 48h isn't in this chart
      const bucket = buckets[index];
      if (!bucket) continue;
      bucket.opens += point.opens;
      bucket.clicks += point.clicks;
    }
    const max = Math.max(1, ...buckets.map((b) => Math.max(b.opens, b.clicks)));
    return buckets.map((b, i) => ({
      opens: b.opens,
      clicks: b.clicks,
      opensPct: (b.opens / max) * 100,
      clicksPct: (b.clicks / max) * 100,
      tip: `${i * CHART_BUCKET_HOURS}–${(i + 1) * CHART_BUCKET_HOURS}h: ${countOf(b.opens, 'open')} · ${countOf(b.clicks, 'click')}`,
    }));
  });

  protected readonly opensIn24hSentence = computed(() => {
    const pctValue = this.report()?.opens_in_24h_pct;
    if (pctValue == null) return null;
    return `${Math.round(pctValue)}% of opens came within 24 hours of send.`;
  });

  protected readonly topLinks = computed(() => {
    const report = this.report();
    if (!report || report.top_links.length === 0) return [];
    const max = Math.max(1, ...report.top_links.map((l) => l.clicks));
    return report.top_links.map((l) => ({
      ...l,
      display: l.url.replace(/^https?:\/\//, ''),
      width: (l.clicks / max) * 100,
    }));
  });

  protected readonly linksSentence = computed(() => {
    const report = this.report();
    if (!report) return '';
    return (
      `${countOf(report.total_clicks, 'click')} from ${countOf(report.unique_clickers, 'person', 'people')} · ` +
      countOf(report.tracked_links, 'tracked link')
    );
  });

  protected readonly comparison = computed<CompareRow[]>(() => {
    const report = this.report();
    const sends = report?.previous_sends ?? [];
    if (sends.length < 2 || !this.hasRates()) return [];
    const previous = sends[sends.length - 2];
    const metrics: { label: string; values: number[]; higherIsBetter: boolean }[] = [
      { label: 'Open rate', values: sends.map((s) => s.open_rate), higherIsBetter: true },
      { label: 'Click rate', values: sends.map((s) => s.click_rate), higherIsBetter: true },
      { label: 'Unsubscribe rate', values: sends.map((s) => s.unsubscribe_rate), higherIsBetter: false },
      { label: 'Bounce rate', values: sends.map((s) => s.bounce_rate), higherIsBetter: false },
    ];
    return metrics.map((m) => {
      const current = m.values.at(-1) ?? 0;
      const prior = m.values[m.values.length - 2] ?? 0;
      const delta = current - prior;
      const good = m.higherIsBetter ? delta > 0 : delta < 0;
      const max = Math.max(0.1, ...m.values);
      return {
        label: m.label,
        current: this.formatPercent(current),
        delta: previous ? `${delta >= 0 ? '+' : '−'}${Math.abs(delta).toFixed(1)} points vs "${previous.name}"` : null,
        deltaClass: Math.abs(delta) < 0.05 ? 'text-faint' : good ? 'text-success' : 'text-error',
        bars: m.values.map((v, i) => ({
          height: Math.max(8, (v / max) * 100),
          isCurrent: i === m.values.length - 1,
        })),
      };
    });
  });

  protected readonly previousSendCount = computed(() => (this.report()?.previous_sends.length ?? 1) - 1);

  protected readonly mostEngaged = computed(() => {
    const report = this.report();
    if (!report) return [];
    return report.most_engaged.map((e) => {
      const displayName = e.person?.name ?? e.email;
      const parts: string[] = [];
      if (e.opens > 0) parts.push(`Opened ${e.opens}×`);
      if (e.links > 0) parts.push(`clicked ${countOf(e.links, 'link')}`);
      else if (e.clicks > 0) parts.push(`clicked ${e.clicks}×`);
      return {
        ...e,
        displayName,
        summary: parts.join(' · '),
      };
    });
  });

  protected readonly audienceSinceSend = computed(() => {
    const email = this.email();
    const report = this.report();
    if (!email || !report) return null;
    const parts: string[] = [];
    if (report.unsubscribes.total > 0) parts.push(`${formatNumber(report.unsubscribes.total)} unsubscribed`);
    if (report.bounces.total > 0) parts.push(`${formatNumber(report.bounces.total)} bounced`);
    if (report.spam_reports.total > 0) {
      parts.push(countOf(report.spam_reports.total, 'spam report'));
    }
    return parts.length > 0 ? `Since the send: ${parts.join(' · ')}.` : null;
  });

  protected readonly unsubscribeRate = computed(() => {
    const email = this.email();
    const total = this.report()?.unsubscribes.total ?? 0;
    if (!email || email.delivered_count === 0) return null;
    return this.pct(total, email.delivered_count);
  });

  protected readonly spamRate = computed(() => {
    const email = this.email();
    const total = this.report()?.spam_reports.total ?? 0;
    if (!email || email.delivered_count === 0) return null;
    return (total / email.delivered_count) * 100;
  });

  protected readonly spamRateIsSafe = computed(() => {
    const rate = this.spamRate();
    return rate != null && rate < SPAM_RATE_DANGER_PCT;
  });

  protected readonly spamRows = computed(() => {
    const report = this.report();
    const email = this.email();
    if (!report) return [];
    return report.spam_reports.rows.map((r) => {
      let timing = '';
      if (r.occurred_at && email?.send_date) {
        const hours = Math.round(
          (new Date(r.occurred_at).getTime() - new Date(email.send_date).getTime()) / MS_PER_HOUR,
        );
        if (hours >= 0) timing = `${hours}h after send`;
      }
      return {
        email: r.email || 'Address withheld by the provider',
        timing: timing || (r.occurred_at ? this.dates.formatDateTime(r.occurred_at) : ''),
      };
    });
  });

  constructor() {
    effect(() => {
      const currentId = this.id();
      void untracked(() => this.load(currentId));
    });
    inject(DestroyRef).onDestroy(() => (this.destroyed = true));
    reloadWhile(
      () => isBeingSent(this.email()?.status),
      SENDING_RELOAD_MS,
      () => this.refreshCounts(),
    );
  }

  protected statusLabel(status: string | undefined): string {
    if (!status) return '—';
    return STATUS_LABEL[status] ?? status.charAt(0).toUpperCase() + status.slice(1);
  }

  protected statusTone(status: string | undefined): PcStatusType {
    return (status && STATUS_TONE[status]) || 'ghost';
  }

  protected bounceKindLabel(kind: NewsletterReportBounceType['kind']): string {
    return BOUNCE_KIND_LABEL[kind];
  }

  /** "8 hard · 2 soft", and the dropped ones when there are any. */
  protected bounceKinds(bounces: NewsletterReportType['bounces']): string {
    const kinds = [`${formatNumber(bounces.hard)} hard`, `${formatNumber(bounces.soft)} soft`];
    if (bounces.dropped > 0) kinds.push(`${formatNumber(bounces.dropped)} dropped`);
    return kinds.join(' · ');
  }

  protected bounceKindTone(kind: NewsletterReportBounceType['kind']): PcStatusType {
    return kind === 'hard' ? 'warning' : 'ghost';
  }

  protected personRoute(person: { id: string; public_id: string | null }): string[] {
    return ['/people', person.public_id ?? person.id];
  }

  /** With `url`, only the people who clicked that link. */
  protected async createClickersList(url?: string): Promise<void> {
    const report = this.report();
    const id = this.shownId;
    if (!report || id === null || report.unique_clickers === 0 || this.isCreatingList()) return;
    this.isCreatingList.set(true);
    try {
      const result = await (url === undefined
        ? this.service.createClickersList(id)
        : this.service.createLinkClickersList(id, url));
      this.alertSvc.showSuccess(`List "${result.name}" created with ${this.formatNumber(result.members)} people`);
      await this.openFrom(id, ['/lists', result.id]);
    } catch (err: unknown) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t create the list. Try again.'));
    } finally {
      this.isCreatingList.set(false);
    }
  }

  protected async deleteDraft(): Promise<void> {
    const email = this.email();
    const id = this.shownId;
    if (!email || id === null || email.status !== 'draft' || this.isDeleting()) return;
    const name = this.pageTitle();
    if (!(await this.dialogs.confirm(deleteDraftDialog(name))) || this.isDeleting()) return;
    this.isDeleting.set(true);
    try {
      await this.service.deleteDraft(id);
      this.alertSvc.showSuccess(`Draft "${name}" deleted`);
      await this.openFrom(id, ['/newsletters']);
    } catch (err: unknown) {
      this.alertSvc.showError(getUserErrorMessage(err, DELETE_DRAFT_FAILED));
    } finally {
      this.isDeleting.set(false);
    }
  }

  /** Send a scheduled newsletter immediately instead of waiting for its slot. */
  protected async sendNow(): Promise<void> {
    const email = this.email();
    const id = this.shownId;
    if (!email || id === null || email.status !== 'scheduled') return;
    const name = email.name || 'this newsletter';
    const confirmed = await this.dialogs.confirm({
      title: `Send "${name}" now?`,
      message:
        'It goes out right away, instead of at the scheduled time, to the people in its lists and tags who are subscribed in its campaign. Sending cannot be undone.',
      variant: 'danger',
      confirmText: 'Send newsletter',
      cancelText: 'Cancel',
    });
    if (!confirmed || this.scheduleAction()) return;
    this.scheduleAction.set('send');
    try {
      await this.service.send(id);
      this.alertSvc.showSuccess(`"${name}" is queued to send.`);
      await this.reloadAfter(id);
    } catch (err: unknown) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t send the newsletter. Try again.'));
    } finally {
      this.scheduleAction.set(null);
    }
  }

  /** Continue a paused newsletter with the people it has not reached. */
  protected async resumeSending(): Promise<void> {
    const email = this.email();
    const id = this.shownId;
    if (!email || id === null || email.status !== 'paused' || this.isResuming()) return;
    const name = email.name || 'this newsletter';
    const confirmed = await this.dialogs.confirm(resumeSendingDialog(name, peopleLeftToMail(email)));
    if (!confirmed) return;
    this.isResuming.set(true);
    try {
      await this.service.send(id);
      this.alertSvc.showSuccess(`"${name}" is queued to resume.`);
      await this.reloadAfter(id);
    } catch (err: unknown) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t resume sending this newsletter.'));
    } finally {
      this.isResuming.set(false);
    }
  }

  /** Take this scheduled newsletter off the calendar; it moves back to drafts. */
  protected async cancelSchedule(): Promise<void> {
    const email = this.email();
    const id = this.shownId;
    if (!email || id === null || email.status !== 'scheduled') return;
    const name = email.name || 'this newsletter';
    const confirmed = await this.dialogs.confirm({
      title: `Cancel the schedule for "${name}"?`,
      message: 'It will not be sent at the scheduled time. It moves back to drafts; you can reschedule it anytime.',
      confirmText: 'Cancel schedule',
      cancelText: 'Keep schedule',
    });
    if (!confirmed || this.scheduleAction()) return;
    this.scheduleAction.set('cancel');
    try {
      await this.service.cancelSchedule(id);
      this.alertSvc.showSuccess(`"${name}" is back in drafts`);
      await this.reloadAfter(id);
    } catch (err: unknown) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t cancel the schedule. Try again.'));
    } finally {
      this.scheduleAction.set(null);
    }
  }

  /** Open the resend dialog with the original subject prefilled for editing. */
  protected openResendDialog(): void {
    const email = this.email();
    if (!email || !this.canResend()) return;
    this.resendSubject.set(email.subject ?? '');
    this.resendOpen.set(true);
  }

  protected closeResendDialog(): void {
    this.resendOpen.set(false);
  }

  protected async confirmResend(): Promise<void> {
    const email = this.email();
    const id = this.shownId;
    if (!email || id === null || this.isResending()) return;
    const subject = this.resendSubject().trim();
    if (!subject) {
      this.alertSvc.showError('Give the resend a subject line.');
      return;
    }
    if (subject.toLowerCase() === (email.subject ?? '').trim().toLowerCase()) {
      this.alertSvc.showError('Change the subject line first. The same subject mostly earns unsubscribes.');
      return;
    }
    this.isResending.set(true);
    try {
      const result = await this.service.resendToNonOpeners(id, subject);
      this.resendOpen.set(false);
      this.alertSvc.showSuccess('Resend queued for recipients with no recorded opens or clicks.');
      await this.openFrom(id, ['/newsletters', result.id]);
    } catch (err: unknown) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t start the resend. Try again.'));
    } finally {
      this.isResending.set(false);
    }
  }

  protected async duplicateNewsletter(): Promise<void> {
    const email = this.email();
    const id = this.shownId;
    if (!email || id === null || this.isDuplicating()) return;
    this.isDuplicating.set(true);
    try {
      const copy = await this.service.duplicate(id);
      this.alertSvc.showSuccess(`Draft "${copy.name}" created`);
      await this.openFrom(id, ['/newsletters']);
    } catch (err: unknown) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t duplicate the newsletter. Try again.'));
    } finally {
      this.isDuplicating.set(false);
    }
  }

  /** Opens a page that follows from an action on newsletter `id`, unless the user has moved on since. */
  private async openFrom(id: string, commands: string[]): Promise<void> {
    if (!this.destroyed && this.id() === id) await this.router.navigate(commands);
  }

  /** Reads newsletter `id` again after an action on it, unless the page has moved to another one since. */
  private async reloadAfter(id: string): Promise<void> {
    if (!this.destroyed && this.id() === id) await this.load(id);
  }

  protected exportReportCsv(): void {
    const email = this.email();
    const report = this.report();
    if (!email) return;
    const lines: string[][] = [
      ['Metric', 'Value'],
      ['Newsletter', email.name],
      ['Status', this.statusLabel(email.status)],
      ['Sent', email.send_date ? new Date(email.send_date).toISOString() : ''],
      ['Recipients', String(email.total_recipients)],
      ['Delivered', String(email.delivered_count)],
      ['Open rate', this.hasRates() ? this.formatRate(email.open_rate) : ''],
      ['Unique opens', String(email.unique_opens)],
      ['Click rate', this.hasRates() ? this.formatRate(email.click_rate) : ''],
      ['Unique clickers', String(report?.unique_clickers ?? email.unique_clicks)],
      ['Bounces', String(report?.bounces.total ?? email.bounce_count)],
      ['Unsubscribes', String(report?.unsubscribes.total ?? email.unsubscribe_count)],
      ['Spam reports', String(report?.spam_reports.total ?? email.spam_complaint_count)],
    ];
    if (report && report.top_links.length > 0) {
      lines.push([], ['Link', 'Clicks', 'People']);
      for (const link of report.top_links) {
        lines.push([link.url, String(link.clicks), link.people != null ? String(link.people) : '']);
      }
    }
    downloadCsv(this.csvFileName('report'), lines);
  }

  /** Every bounced address, asked for separately: the report holds the first 500 only. */
  protected async exportBouncesCsv(): Promise<void> {
    const id = this.shownId;
    if (id === null || this.isExportingBounces()) return;
    this.isExportingBounces.set(true);
    const fileName = this.csvFileName('bounces');
    try {
      downloadCsv(fileName, this.bounceLines(await this.service.getBounces(id)));
    } catch (err: unknown) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t export the bounced addresses. Try again.'));
    } finally {
      this.isExportingBounces.set(false);
    }
  }

  private bounceLines(bounces: NewsletterReportBounceType[]): string[][] {
    const lines: string[][] = [['Email', 'Kind', 'Reason', 'Occurred at', 'CRM match']];
    for (const bounce of bounces) {
      lines.push([
        bounce.email,
        this.bounceKindLabel(bounce.kind),
        bounce.reason ?? '',
        bounce.occurred_at ? new Date(bounce.occurred_at).toISOString() : '',
        bounce.person?.name ?? '',
      ]);
    }
    return lines;
  }

  protected async onAttachmentSelected(event: Event): Promise<void> {
    const inputEl = event.target as HTMLInputElement;
    const file = inputEl?.files?.[0];
    const newsletterId = this.shownId;
    if (!file || newsletterId === null) return;

    const files = [
      ...(this.originalAttachments() ?? []),
      ...(this.attachments() ?? []),
      { filename: file.name, size_bytes: file.size },
    ];
    if (newsletterFilesTooLarge(files)) {
      inputEl.value = '';
      this.alertSvc.showError(`"${file.name}" was not attached. ${newsletterFilesTooLargeMessage(files)}`);
      return;
    }

    this.isUploadingAttachment.set(true);
    try {
      await this.filesSvc.uploadFileDirectly(file, { entityType: 'newsletter', entityId: newsletterId }, QUIET);
      this.alertSvc.showSuccess(`"${file.name}" attached`);
      await this.loadAttachments();
    } catch (err: unknown) {
      const fallback = 'We couldn’t attach the file. Try again.';
      // A plain Error comes from the file storage and has only a status number in it.
      const fromStorage = err instanceof Error && err.constructor === Error;
      this.alertSvc.showError(fromStorage ? fallback : getUserErrorMessage(err, fallback));
    } finally {
      this.isUploadingAttachment.set(false);
      inputEl.value = '';
    }
  }

  protected async removeAttachment(attachment: NewsletterAttachment): Promise<void> {
    const confirmed = await this.dialogs.confirm({
      title: `Remove "${attachment.filename}"?`,
      message: 'This detaches the file from this newsletter and deletes it from cloud storage.',
      variant: 'danger',
      confirmText: 'Remove',
      cancelText: 'Cancel',
    });
    if (!confirmed) return;

    try {
      await this.filesSvc.delete(attachment.id, QUIET);
      this.alertSvc.showSuccess(`"${attachment.filename}" removed`);
      await this.loadAttachments();
    } catch (err: unknown) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t remove the attachment. Try again.'));
    }
  }

  protected formatBytes(value: number | null | undefined): string {
    if (!value) return '';
    const units = ['B', 'KB', 'MB', 'GB'];
    let unitIndex = 0;
    let size = value;
    while (size >= 1024 && unitIndex < units.length - 1) {
      size /= 1024;
      unitIndex++;
    }
    return `${size.toFixed(size >= 10 || unitIndex === 0 ? 0 : 1)} ${units[unitIndex]}`;
  }

  protected formatNumber(value: number | null | undefined): string {
    if (value == null) return '—';
    return formatNumber(value);
  }

  protected formatPercent(value: number | null | undefined): string {
    if (value == null) return '—';
    return `${value.toFixed(1)}%`;
  }

  /** An open or click rate of this newsletter. */
  private formatRate(value: number | null | undefined): string {
    return this.hasRates() ? this.formatPercent(value) : '—';
  }

  protected formatSpamRate(value: number | null): string {
    if (value == null) return '—';
    return `${value.toFixed(2)}%`;
  }

  private pct(part: number, whole: number): string {
    return whole > 0 ? `${((part / whole) * 100).toFixed(1)}%` : '—';
  }

  private csvFileName(kind: string): string {
    const name = (this.email()?.name ?? 'newsletter')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    return `${name || 'newsletter'}-${kind}.csv`;
  }

  private readonly loadGuard = createRequestGuard();

  /** The id that was asked for when the newsletter on screen was read. */
  private shownId: string | null = null;

  protected async load(id = this.id()): Promise<void> {
    const isCurrent = this.loadGuard.begin();
    const end = this.loading.begin();
    try {
      const record = id ? ((await this.service.getById(id, QUIET)) as MarketingEmailType | null) : null;
      if (!isCurrent()) return; // the user has moved to another newsletter
      this.show(id, record);
      if (!record) return;
    } catch (err: unknown) {
      if (!isCurrent()) return;
      if (getServerErrorCode(err) === 'NOT_FOUND') {
        this.show(id, null);
      } else if (this.shownId === id) {
        this.alertSvc.showError(
          getUserErrorMessage(err, 'We couldn’t update this newsletter. Refresh the page to try again.'),
        );
      } else {
        this.show(id, null);
        this.loading.fail(loadFailureReason(err));
      }
      return;
    } finally {
      end();
    }
    if (this.isUnsent()) void this.sendingSettings.load();
    await Promise.all([this.loadReport(), this.loadAttachments()]);
  }

  /** Puts a newsletter on the page, or none. Nothing of another newsletter may stay beside it. */
  private show(id: string, email: MarketingEmailType | null): void {
    if (this.shownId !== id || !email) {
      this.report.set(null);
      this.attachments.set(null);
      this.originalAttachments.set(null);
    }
    this.email.set(email);
    this.shownId = email ? id : null;
  }

  /** The report of the newsletter on screen. When a report is already shown, it stays if this fails. */
  protected async loadReport(): Promise<void> {
    const id = this.shownId;
    if (id === null) return;
    using _ = this.reportLoading.begin();
    try {
      const report = await this.service.getReport(id, QUIET);
      if (this.shownId === id) this.report.set(report);
    } catch (err: unknown) {
      if (this.shownId !== id) return;
      this.reportLoading.fail(loadFailureReason(err));
      if (this.report()) {
        this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t update the report. The numbers may be old.'));
      }
    }
  }

  /** Reads the status and the numbers again while the newsletter is being sent, without a spinner. */
  private async refreshCounts(): Promise<void> {
    const before = this.email();
    const id = this.id();
    // During a load, the newsletter on screen can still be the previous one.
    if (!before || this.loading.active()) return;
    const [record, report] = await Promise.all([this.service.getById(id, QUIET), this.service.getReport(id, QUIET)]);
    // Another newsletter was opened, or an action has read this one again since.
    if (this.destroyed || this.id() !== id || this.email() !== before || !record) return;
    this.email.set(record as MarketingEmailType);
    this.report.set(report);
  }

  /** The files of the newsletter on screen, and those of the one it resends. One can fail without the other. */
  protected async loadAttachments(): Promise<void> {
    const id = this.shownId;
    if (id === null) return;
    const originalId = this.resendOfId();
    using _ = this.attachmentsLoading.begin();
    const [own, original] = await Promise.allSettled([
      this.filesAttachedTo(id),
      originalId === null ? Promise.resolve([]) : this.filesAttachedTo(originalId),
    ]);
    if (this.shownId !== id) return;
    // A list that could not be read again is not kept: it may name a removed file, or lack a new one.
    this.attachments.set(own.status === 'fulfilled' ? own.value : null);
    this.originalAttachments.set(original.status === 'fulfilled' ? original.value : null);
    if (own.status === 'rejected' || original.status === 'rejected') this.attachmentsLoading.fail();
  }

  private async filesAttachedTo(newsletterId: string): Promise<NewsletterAttachment[]> {
    const { rows } = await this.filesSvc.getAll({ entityType: 'newsletter', entityId: newsletterId }, QUIET);
    return (rows as Record<string, unknown>[]).map((r) => ({
      id: String(r['id']),
      filename: String(r['filename']),
      size_bytes: r['size_bytes'] as number | null,
    }));
  }
}
