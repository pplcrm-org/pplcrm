import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';

import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { GridHeaderComponent } from '@uxcommon/components/grid-header/grid-header';
import { StatusBadge, type PcStatusType } from '@uxcommon/components/status-badge/status-badge';
import { Table } from '@uxcommon/components/table/table';
import { SortHeader, TableFilter, TableNoMatch } from '@uxcommon/components/table/table-controls';
import { createTableView } from '@uxcommon/components/table/table-view';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { Menu, MenuTrigger } from '@uxcommon/directives/menu.directive';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { Icon } from '@icons/icon';

import { MAX_PAGE_SIZE } from '../../../../../../../libs/common/src';
import { getUserErrorMessage, loadFailureReason } from '@frontend/services/api/user-message';
import { AuthService } from '../../../auth/auth-service';
import { createCachedPageLoader } from '../../../routing/cached-page-loader';
import { CampaignContextService } from '../../../services/campaign-context.service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { reloadWhile } from '../../../shared/reload-while';
import { DateFormatService } from '../../../shared/services/date-format.service';
import { DELETE_DRAFT_FAILED, deleteDraftDialog } from '../services/draft-deletion';
import { injectSendingSettings } from '../services/sending-settings';
import {
  SENDING_RELOAD_MS,
  aboutPeople,
  isBeingSent,
  peopleLeftToMail,
  resumeSendingDialog,
} from '../services/newsletter-resume';
import { NewslettersService } from '../services/newsletters-service';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { CanWriteDirective } from '@uxcommon/write-access';
import { StatCard } from '@uxcommon/components/stat-card/stat-card';

interface NewsletterRow {
  bounce_count: number;
  click_rate: number;
  delivered_count: number;
  has_audience: boolean;
  has_content: boolean;
  id: string;
  name: string;
  open_rate: number;
  send_date: Date | null;
  send_offset: number;
  status: string;
  total_recipients: number;
  unique_clicks: number;
  unique_opens: number;
}

interface NewsletterStats {
  /** Null when nothing was delivered: there is no rate of nothing. */
  avgClickRate: number | null;
  avgOpenRate: number | null;
  bounces: number;
  delivered: number;
  sentCount: number;
}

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

/** Statuses that count as "in progress" for the header sentence. */
const IN_PROGRESS_STATUSES = new Set(['scheduled', 'queuing', 'sending', 'paused']);

/**
 * Newsletters list page: stat tiles summarising all-time engagement, then a bespoke
 * pc-table of campaigns. Drafts get a "Send…" action and paused newsletters a "Resume sending"
 * action, both behind the danger confirm; everything else links to its report (the newsletter detail page).
 */
@Component({
  selector: 'pc-newsletters-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    StatCard,
    CanWriteDirective,
    EmptyState,
    LoadFailed,
    Menu,
    MenuTrigger,
    RouterLink,
    Icon,
    GridHeaderComponent,
    StatusBadge,
    Table,
    SortHeader,
    TableFilter,
    TableNoMatch,
  ],
  templateUrl: './newsletters-page.html',
})
export class NewslettersPage {
  private readonly svc = inject(NewslettersService);
  private readonly auth = inject(AuthService);
  private readonly userSignal = this.auth.getUserSignal();
  /** Sending is blocked server-side during demo mode; sendBlocker() explains it (§2 explained-disabled). */
  private readonly isDemo = computed(() => !!this.userSignal()?.tenant_demo_mode_at);
  private readonly context = inject(CampaignContextService);
  private readonly alerts = inject(AlertService);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly sendingSettings = injectSendingSettings();
  /** Times are shown on the workspace's clock, with the zone named. */
  protected readonly dates = inject(DateFormatService);

  protected readonly loading = createLoadingGate();
  protected readonly rows = signal<NewsletterRow[]>([]);
  /** The server's total newsletter count. If it exceeds the loaded rows, the template says so. */
  protected readonly serverTotal = signal(0);
  protected readonly loaded = signal(false);

  /** `rows` holds every newsletter of the campaign, so the filter and the headings work on the whole list. */
  protected readonly view = createTableView({
    rows: this.rows,
    search: (row) => [this.displayName(row), this.statusLabel(row.status)],
    sort: {
      campaign: (row) => this.displayName(row),
      status: (row) => this.statusLabel(row.status),
      audience: (row) => row.total_recipients || null,
      open: (row) => (this.hasRates(row) ? row.open_rate : null),
      click: (row) => (this.hasRates(row) ? row.click_rate : null),
      date: (row) => row.send_date,
    },
  });

  private readonly loader = createCachedPageLoader({
    gate: this.loading,
    noun: 'newsletters',
    fetch: async () => {
      await this.context.ensureLoaded({ silent: true });
      return this.fetchAll();
    },
    apply: (data) => {
      this.showRows(data);
      this.loaded.set(true);
    },
    onError: (err) => {
      this.loading.fail(loadFailureReason(err));
      // With newsletters on screen, they stay. With none, the page says it in their place.
      if (this.loaded()) {
        this.alerts.showError(
          getUserErrorMessage(err, 'We couldn’t update your newsletters. Refresh the page to try again.'),
        );
      }
    },
  });

  /** The page shows the newsletters of the selected campaign only, so an empty page names that campaign. */
  protected readonly noNewslettersText = computed(() => {
    const campaign = this.context.activeCampaign()?.name;
    return campaign ? `No newsletters in “${campaign}” yet` : 'No newsletters yet';
  });

  /** The campaign context the current rows were loaded for; undefined = never loaded. */
  private loadedForCampaign: string | null | undefined = undefined;

  private readonly numberFormatter = new Intl.NumberFormat();

  protected readonly stats = computed<NewsletterStats>(() => {
    const sent = this.rows().filter((r) => r.status === 'sent');
    let delivered = 0;
    let opens = 0;
    let clicks = 0;
    let bounces = 0;
    for (const r of sent) {
      delivered += r.delivered_count;
      opens += r.unique_opens;
      clicks += r.unique_clicks;
      bounces += r.bounce_count;
    }
    return {
      sentCount: sent.length,
      delivered,
      avgOpenRate: delivered > 0 ? (opens / delivered) * 100 : null,
      avgClickRate: delivered > 0 ? (clicks / delivered) * 100 : null,
      bounces,
    };
  });

  protected readonly headerSentence = computed<string | null>(() => {
    if (!this.loaded()) return null;
    const sent = this.stats().sentCount;
    const inProgress = this.rows().filter((r) => IN_PROGRESS_STATUSES.has(r.status)).length;
    const parts = [`${this.numberFormatter.format(sent)} newsletter${sent === 1 ? '' : 's'} sent`];
    if (inProgress > 0) parts.push(`${this.numberFormatter.format(inProgress)} in progress`);
    return parts.join(' · ');
  });

  constructor() {
    // Reload whenever the campaign context switches (§15) — and once on first render.
    effect(() => {
      const campaignId = this.context.activeCampaignId();
      if (campaignId === this.loadedForCampaign) return;
      this.loadedForCampaign = campaignId;
      void untracked(() => this.reload());
    });
    reloadWhile(
      () => this.rows().some((row) => isBeingSent(row.status)),
      SENDING_RELOAD_MS,
      () => this.refreshRows(),
    );
  }

  protected displayName(row: NewsletterRow): string {
    return row.name || 'Untitled newsletter';
  }

  protected statusLabel(status: string): string {
    return STATUS_LABEL[status] ?? (status ? status.charAt(0).toUpperCase() + status.slice(1) : '—');
  }

  /** Before the send, the stored number is the people chosen. Only those subscribed become recipients. */
  protected isUnsent(row: NewsletterRow): boolean {
    return row.status === 'draft' || row.status === 'scheduled';
  }

  protected statusTone(status: string): PcStatusType {
    return STATUS_TONE[status] ?? 'ghost';
  }

  protected formatNumber(value: number): string {
    return this.numberFormatter.format(value);
  }

  protected formatPercent(value: number | null): string {
    return value === null ? '—' : `${value.toFixed(1)}%`;
  }

  /** Whether a newsletter has open and click rates: it was sent, and at least one email was delivered. */
  protected hasRates(row: NewsletterRow): boolean {
    return row.status === 'sent' && row.delivered_count > 0;
  }

  /**
   * The first unmet send condition for a draft, or null when it can go out (§2 explained-disabled:
   * the Send button never greys out silently: the text under it names what is missing).
   *
   * Sending-identity (a verified domain, or the workspace's own pplCRM address) is deliberately
   * NOT checked here: a workspace can be sendable via a verified domain with no click-verified
   * individual address, or via the pplCRM default, and cheaply re-deriving that whole rule here
   * would duplicate apps/backend/src/app/lib/mail/from-address-policy.ts and drift from it (as the
   * old `verifiedSenders`-only check did). The backend's assertTenantMaySendNewsletter pre-send
   * gate is the single source of truth for that and returns an actionable error message that
   * sendDraft() surfaces as a toast.
   */
  protected sendBlocker(row: NewsletterRow): string | null {
    const workspaceBlocker = this.workspaceSendBlocker();
    if (workspaceBlocker !== null) return workspaceBlocker;
    if (!row.has_audience) return 'This draft has no audience yet. Pick lists or tags in the newsletter wizard.';
    if (!row.has_content) return 'This draft has no subject or content yet. Finish it in the newsletter wizard.';
    return null;
  }

  /**
   * The unmet condition that stops every send from this workspace, or null. It is the only check a
   * paused newsletter needs here; the server checks the rest and its reason is shown as a toast.
   */
  protected workspaceSendBlocker(): string | null {
    if (this.isDemo()) {
      return 'Remove the demo data before sending newsletters.';
    }
    return this.sendingSettings.blocker();
  }

  /** What "Paused" means, shown under the status: the send stopped, and how many people are left. */
  protected pausedSentence(row: NewsletterRow): string {
    const left = peopleLeftToMail(row);
    return left > 0 ? `Stopped partway, ${aboutPeople(left)} left` : 'Stopped before finishing';
  }

  /** Continue a paused newsletter with the people it has not reached. */
  protected async resumeSending(row: NewsletterRow): Promise<void> {
    if (row.status !== 'paused' || this.workspaceSendBlocker() !== null) return;
    const name = row.name || 'this newsletter';
    const confirmed = await this.dialogs.confirm(resumeSendingDialog(name, peopleLeftToMail(row)));
    if (!confirmed) return;

    const end = this.loading.begin();
    try {
      await this.svc.send(row.id);
      this.alerts.showSuccess(`"${name}" is queued to resume.`);
      await this.reload();
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t resume sending this newsletter.'));
    } finally {
      end();
    }
  }

  protected async sendDraft(row: NewsletterRow): Promise<void> {
    if (this.sendBlocker(row) !== null) return;
    const name = row.name || 'this newsletter';
    const confirmed = await this.dialogs.confirm({
      title: `Send "${name}"?`,
      message:
        'It goes out right away to the people in its lists and tags who are subscribed in its campaign. Sending cannot be undone.',
      variant: 'danger',
      confirmText: 'Send newsletter',
      cancelText: 'Cancel',
    });
    if (!confirmed) return;

    const end = this.loading.begin();
    try {
      await this.svc.send(row.id);
      this.alerts.showSuccess(`"${name}" is queued to send.`);
      await this.reload();
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t send the newsletter. Try again.'));
    } finally {
      end();
    }
  }

  protected async deleteDraft(row: NewsletterRow): Promise<void> {
    if (row.status !== 'draft') return;
    const name = this.displayName(row);
    if (!(await this.dialogs.confirm(deleteDraftDialog(name)))) return;

    const end = this.loading.begin();
    try {
      await this.svc.deleteDraft(row.id);
      this.alerts.showSuccess(`Draft "${name}" deleted`);
      await this.reload();
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, DELETE_DRAFT_FAILED));
    } finally {
      end();
    }
  }

  protected async cancelSchedule(row: NewsletterRow): Promise<void> {
    const name = row.name || 'this newsletter';
    const confirmed = await this.dialogs.confirm({
      title: `Cancel the schedule for "${name}"?`,
      message: 'It will not be sent at the scheduled time. It moves back to drafts; you can reschedule it anytime.',
      confirmText: 'Cancel schedule',
      cancelText: 'Keep schedule',
    });
    if (!confirmed) return;

    const end = this.loading.begin();
    try {
      await this.svc.cancelSchedule(row.id);
      this.alerts.showSuccess(`"${name}" is back in drafts`);
      await this.reload();
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t cancel the schedule. Try again.'));
    } finally {
      end();
    }
  }

  /** Every newsletter of the campaign, one full page at a time: the filter must not miss any. */
  private async fetchAll(): Promise<{ rows: unknown[]; count: number }> {
    const rows: unknown[] = [];
    for (;;) {
      const page = await this.svc.getAll({ startRow: rows.length, endRow: rows.length + MAX_PAGE_SIZE });
      rows.push(...page.rows);
      if (page.rows.length === 0 || rows.length >= page.count) return { rows, count: page.count };
    }
  }

  private showRows({ rows, count }: { rows: unknown[]; count: number }): void {
    this.rows.set((rows as Record<string, unknown>[]).map((r) => this.toRow(r)));
    this.serverTotal.set(count);
  }

  /** Reads the rows again while a newsletter is being sent. The filter and the sorting stay. */
  private async refreshRows(): Promise<void> {
    const before = this.rows();
    if (this.loading.active()) return;
    const data = await this.fetchAll();
    // A load that the person asked for has begun or finished since: its answer is the newer one.
    if (this.loading.active() || this.rows() !== before) return;
    this.showRows(data);
  }

  protected async reload(): Promise<void> {
    await Promise.all([this.loader.load(), this.sendingSettings.load()]);
  }

  private toRow(record: Record<string, unknown>): NewsletterRow {
    const asNumber = (value: unknown): number => {
      const num = Number(value);
      return Number.isFinite(num) ? num : 0;
    };
    const asText = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
    return {
      has_audience: hasIncludedTargets(record['target_lists']) || hasIncludedTargets(record['segments']),
      has_content:
        asText(record['subject']).length > 0 &&
        (asText(record['html_content']).length > 0 || asText(record['plain_text_content']).length > 0),
      id: String(record['id']),
      name: typeof record['name'] === 'string' ? record['name'] : '',
      status: typeof record['status'] === 'string' ? record['status'] : 'draft',
      total_recipients: asNumber(record['total_recipients']),
      send_offset: asNumber(record['send_offset']),
      delivered_count: asNumber(record['delivered_count']),
      bounce_count: asNumber(record['bounce_count']),
      open_rate: asNumber(record['open_rate']),
      click_rate: asNumber(record['click_rate']),
      unique_opens: asNumber(record['unique_opens']),
      unique_clicks: asNumber(record['unique_clicks']),
      send_date: record['send_date'] instanceof Date ? record['send_date'] : null,
    };
  }
}

/**
 * True when a stored audience document names at least one INCLUDED list or tag.
 *
 * The composer always writes `{"include":[],"exclude":[]}`, so the old test — "the column holds a
 * non-empty string" — was true for every newsletter and the "no audience yet" hint never appeared.
 * Tolerates every shape drafts have stored: the include/exclude object, a bare array of ids, a
 * JSON string of either, or null.
 */
function hasIncludedTargets(value: unknown): boolean {
  let parsed: unknown = value;
  if (typeof parsed === 'string') {
    if (!parsed.trim()) return false;
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return false;
    }
  }
  if (Array.isArray(parsed)) return parsed.length > 0;
  if (parsed && typeof parsed === 'object') {
    // Safe: the object branch of a parsed JSON document, read by key only.
    const include = (parsed as Record<string, unknown>)['include'];
    return Array.isArray(include) && include.length > 0;
  }
  return false;
}
