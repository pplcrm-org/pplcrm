import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { Router, RouterModule } from '@angular/router';
import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { GridHeaderComponent } from '@uxcommon/components/grid-header/grid-header';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { countOf, formatNumber } from '@uxcommon/number-text';
import { PcNumberPipe } from '@uxcommon/pipes/number.pipe';
import { CanWriteDirective } from '@uxcommon/write-access';
import type { QueryBuilderGroupNode, WorkflowStepKind } from '@common';
import { createCachedPageLoader } from '../../../routing/cached-page-loader';
import { CustomFieldsService } from '../../../services/custom-fields.service';
import { WorkflowsService } from '../services/workflows-service';
import { buildRecipeSentence } from '../models/automations.model';
import { DateFormatService } from '../../../shared/services/date-format.service';
import { getUserErrorMessage, loadFailureReason } from '../../../services/api/user-message';

interface ListStep {
  kind: WorkflowStepKind;
  config: unknown;
  delay_days: number;
  delay_unit: string;
  subject: string | null;
}

interface ListRow {
  id: string;
  name: string;
  trigger_type: string;
  status: string;
  conditions: unknown;
  steps: ListStep[];
  runs_30d: number;
  last_run_at: string | Date | null;
  // 'pending' = an automation email that is queued for delivery; its outcome is not known yet.
  last_run_status: 'pending' | 'success' | 'failed' | 'skipped' | null;
  last_run_error: string | null;
}

/** For the calls whose failure this page shows itself. */
const QUIET = { skipErrorHandler: true };

// Spec §16 Automations list (/automations). Not a datagrid — a purpose-built list with a STATUS
// toggle, the one-line recipe sentence, RUNS 30D and a LAST RUN that narrates failures inline.
@Component({
  selector: 'pc-workflows-grid',
  imports: [CanWriteDirective, RouterModule, Icon, EmptyState, GridHeaderComponent, LoadFailed, PcNumberPipe],
  templateUrl: './workflows-grid.html',
})
export class WorkflowsGridComponent implements OnInit {
  private readonly dates = inject(DateFormatService);
  /** False for a Viewer, who sees the values but may not change them. */
  private readonly router = inject(Router);
  private readonly workflowsSvc = inject(WorkflowsService);
  private readonly customFields = inject(CustomFieldsService);
  private readonly alertSvc = inject(AlertService);

  protected readonly loading = createLoadingGate();

  /** Placeholder rows for the first-load skeleton (mirrors pc-table's default of 5). */
  protected readonly skeletonRows = Array.from({ length: 5 }, (_, i) => i);

  protected readonly rows = signal<ListRow[]>([]);
  protected readonly summary = signal<{ total: number; active: number; runs30d: number }>({
    total: 0,
    active: 0,
    runs30d: 0,
  });

  private readonly loader = createCachedPageLoader({
    gate: this.loading,
    noun: 'automations',
    changed: () => this.workflowsSvc.refreshCount(),
    fetch: () => this.workflowsSvc.list(QUIET),
    apply: (result) => {
      this.rows.set((result?.rows ?? []) as ListRow[]);
      this.summary.set(result?.summary ?? { total: 0, active: 0, runs30d: 0 });
    },
    // The page then shows that the load failed, with Try again.
    onError: (err) => this.loading.fail(loadFailureReason(err)),
  });

  /** "6 automations · 4 running · 1,847 runs in the last 30 days" */
  protected readonly summarySentence = computed<string | null>(() => {
    if (!this.loading.loaded()) return null;
    const s = this.summary();
    return `${countOf(s.total, 'automation')} · ${formatNumber(s.active)} running · ${countOf(s.runs30d, 'run')} in the last 30 days`;
  });

  public ngOnInit(): void {
    void this.load();
    // Only the wording of a condition needs them.
    this.customFields.load().catch((err: unknown) => console.error('Failed to load the custom fields', err));
  }

  protected recipe(row: ListRow): string {
    return buildRecipeSentence(row.trigger_type, row.steps, asConditions(row.conditions), this.customFields.fields());
  }

  protected lastRunLabel(row: ListRow): string {
    if (!row.last_run_at) return '—';
    return relativeTime(new Date(row.last_run_at), this.dates);
  }

  protected openAutomation(row: ListRow): void {
    void this.router.navigate(['/automations', row.id]);
  }

  protected newAutomation(): void {
    void this.router.navigate(['/automations', 'add']);
  }

  // STATUS toggle. Pausing stops new runs immediately; resuming sets it active.
  protected async toggleStatus(row: ListRow, event: Event): Promise<void> {
    event.stopPropagation();
    const next = row.status === 'active' ? 'paused' : 'active';
    const release = this.loader.hold();
    // Optimistic flip; revert on failure.
    this.patchRow(row.id, { status: next });
    try {
      await this.workflowsSvc.setStatus(row.id, next);
      this.workflowsSvc.triggerRefresh();
      this.alertSvc.showSuccess(activatedMessage(next, row.status));
      this.summary.update((s) => ({
        ...s,
        active: this.rows().filter((r) => r.status === 'active').length,
      }));
    } catch (err) {
      this.patchRow(row.id, { status: row.status });
      // The server says which step or setting stops the automation from being turned on.
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t change the automation status. Try again.'));
    } finally {
      release();
    }
  }

  protected statusTooltip(row: ListRow): string {
    if (row.status === 'draft') return 'Activate: start running';
    return row.status === 'active' ? 'Pause: stop new runs' : 'Resume: start running again';
  }

  private patchRow(id: string, patch: Partial<ListRow>): void {
    this.rows.update((rows) => rows.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  }

  protected load(): Promise<void> {
    return this.loader.load();
  }
}

/** A draft was never on, so it does not "resume". `before` is the status it had. */
function activatedMessage(next: 'active' | 'paused', before: string): string {
  if (next === 'paused') return 'Automation paused';
  return before === 'draft' ? 'Automation is running now' : 'Automation resumed';
}

function asConditions(value: unknown): QueryBuilderGroupNode | null {
  if (value != null && typeof value === 'object' && (value as { kind?: string }).kind === 'group') {
    return value as QueryBuilderGroupNode;
  }
  return null;
}

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function relativeTime(date: Date, dates: DateFormatService): string {
  const diff = Date.now() - date.getTime();
  if (diff < MINUTE) return 'Just now';
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)} min ago`;
  if (diff < DAY) return `${Math.floor(diff / HOUR)}h ago`;
  if (diff < 2 * DAY) return 'Yesterday';
  return dates.format(date, 'short');
}
