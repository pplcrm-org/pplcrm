import { countOf, formatNumber } from '@uxcommon/number-text';
import { Component, computed, inject, input, signal, effect, linkedSignal, resource, untracked } from '@angular/core';
import { Icon } from '@icons/icon';
import { ActivityService } from '@experiences/activity/services/activity.service';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { LoadMore } from '@uxcommon/components/load-more/load-more';
import { LoadingBlock } from '@uxcommon/components/loading-block/loading-block';
import { createRequestGuard } from '@uxcommon/request-guard';
import { DateFormatService } from '../../../../shared/services/date-format.service';
import { connectionText } from '../../connection-text';
import { PcDateTimePipe } from '../../../../shared/pipes/pc-date-time.pipe';
import { continueSentence } from '../../activity-sentence';
import { ACTIVITY_VERBS, activityIcon, describeChanges, recordWord } from '../../activity-words';

type ActivityRows = Awaited<ReturnType<ActivityService['getActivities']>>['rows'];

@Component({
  selector: 'pc-record-activities',
  imports: [EmptyState, Icon, LoadFailed, LoadingBlock, LoadMore, PcDateTimePipe],
  templateUrl: './record-activities.html',
  host: {
    // Make the host a flex column that takes up 100% of its parent's height
    class: 'flex flex-col h-full w-full',
  },
})
export class RecordActivities {
  private readonly activitySvc = inject(ActivityService);
  private readonly dates = inject(DateFormatService);

  public entity = input.required<string>();
  public entityId = input.required<string>();

  protected readonly activities = signal<ActivityRows>([]);
  protected readonly hasMore = signal(false);
  protected readonly pageSize = 10;

  /** Where the last page that arrived starts. A page that failed does not move it, so it is asked for again. */
  protected readonly offset = linkedSignal({
    source: () => ({ entity: this.entity(), entityId: this.entityId() }),
    computation: () => 0,
  });

  /** The first page only; `loadMore` adds the later ones to `activities`. */
  protected readonly activitiesResource = resource({
    params: () => ({ entity: this.entity(), entityId: this.entityId() }),
    loader: ({ params }) => this.fetchPage(params.entity, params.entityId, 0),
  });

  private readonly loadMoreGuard = createRequestGuard();

  protected readonly isLoading = computed(() => this.activitiesResource.isLoading());
  protected readonly isLoadingMore = signal(false);
  protected readonly loadFailed = computed(() => this.activitiesResource.status() === 'error');
  protected readonly activityCount = computed(() => this.activities().length);

  constructor() {
    effect(() => {
      // Clear activities and hasMore immediately when entity or entityId changes
      this.entity();
      this.entityId();
      untracked(() => {
        this.activities.set([]);
        this.hasMore.set(false);
        this.dropRunningLoadMore();
      });
    });

    effect(() => {
      // hasValue(): reading the value of a failed request throws, which stopped this page from being drawn.
      if (!this.activitiesResource.hasValue()) return;
      const rows = this.activitiesResource.value();
      this.activities.set(rows);
      this.hasMore.set(rows.length === this.pageSize);
    });
  }

  /** Load the feed again from its first page. */
  public loadActivities(): void {
    this.dropRunningLoadMore();
    this.offset.set(0);
    this.activitiesResource.reload();
  }

  protected async loadMore(): Promise<void> {
    if (this.isLoadingMore()) return;
    const isCurrent = this.loadMoreGuard.begin();
    const start = this.offset() + this.pageSize;
    this.isLoadingMore.set(true);
    try {
      const rows = await this.fetchPage(this.entity(), this.entityId(), start);
      if (!isCurrent()) return;
      this.offset.set(start);
      this.activities.update((curr) => {
        const existingIds = new Set(curr.map((r) => r.id));
        return [...curr, ...rows.filter((r) => !existingIds.has(r.id))];
      });
      this.hasMore.set(rows.length === this.pageSize);
    } catch (err) {
      // The request itself already showed a message; the button stays, to try again.
      console.error('Failed to load more activities', err);
    } finally {
      if (isCurrent()) this.isLoadingMore.set(false);
    }
  }

  /** The rows on their way belong to a feed that is being replaced. */
  private dropRunningLoadMore(): void {
    this.loadMoreGuard.begin();
    this.isLoadingMore.set(false);
  }

  private async fetchPage(entity: string, entityId: string, startRow: number): Promise<ActivityRows> {
    if (!entity || !entityId) return [];
    const page = await this.activitySvc.getActivities(entity, entityId, {
      startRow,
      endRow: startRow + this.pageSize,
    });
    return page?.rows ?? [];
  }

  protected readonly getActivityIcon = activityIcon;

  /** Semantic-token dot tints only (design §5): color appears where it MEANS
   *  something — success/error/warning for outcomes, primary for human-authored
   *  interactions — and everything mechanical stays a neutral base wash. Both
   *  themes resolve through the tokens, so no hand-maintained dark: pairs. */
  protected getActivityDotClass(activity: string): string {
    switch (activity) {
      case 'create':
      case 'close':
        return 'bg-success/10 text-success';
      case 'update':
        return 'bg-info/10 text-info';
      case 'delete':
        return 'bg-error/10 text-error';
      case 'merge':
      case 'reopen':
        return 'bg-warning/15 text-warning';
      // Logged interactions share one soft-primary treatment (semantic, theme-safe).
      case 'call':
      case 'door_knock':
      case 'note':
      case 'meeting':
        return 'bg-primary/10 text-primary';
      // Mechanical events (import/export/assign/unassign) and anything unknown
      // are inert — neutral wash, no decorative hue.
      default:
        return 'bg-base-200 text-muted';
    }
  }

  /** Append the free-text note of a logged interaction, if any. */
  private getNoteSuffix(meta: Record<string, unknown>): string {
    const note = typeof meta?.['note'] === 'string' ? meta['note'].trim() : '';
    return note ? `: “${note}”` : '';
  }

  protected getActivityLabel(act: ActivityRows[number]): string {
    const meta = asRecord(act.metadata);
    const changes = asRecord(meta['changes']);
    const qty = act.quantity > 1 ? ` (${formatNumber(Number(act.quantity))} records)` : '';
    const ent = recordWord(act.entity);
    const entLower = (act.entity ?? '').toLowerCase();

    switch (act.activity) {
      case 'create':
        return `created this ${ent}`;
      case 'update': {
        if (meta['action'] === 'add_comment') {
          return `added a comment to this ${ent}`;
        }
        if (meta['action'] === 'add_subtask') {
          return `added subtask “${meta['subtask_name']}” to this ${ent}`;
        }
        if (meta['action'] === 'toggle_subtask') {
          return `${meta['status'] === 'done' ? 'completed' : 'reopened'} subtask “${meta['subtask_name']}” on this ${ent}`;
        }
        if (meta['action'] === 'add_attachment') {
          return `added the link “${meta['filename']}” to this ${ent}`;
        }
        if (meta['action'] === 'change_due_date') {
          if (meta['due_at']) {
            const formattedDate = this.dates.formatDay(String(meta['due_at']), 'compact');
            return `changed the due date to ${formattedDate} on this ${ent}`;
          }
          return `removed the due date on this ${ent}`;
        }
        const label = /^(attach|detach)_(tag|issue)$/.exec(String(meta['action'] ?? ''));
        if (label) {
          const words = `the ${label[2]} “${meta['name']}”`;
          return label[1] === 'attach' ? `added ${words} to this ${ent}` : `removed ${words} from this ${ent}`;
        }
        if (meta['action'] === 'clear_do_not_contact') {
          return `removed the do-not-contact mark from this ${ent}`;
        }
        if (meta['action'] === 'add_members' || meta['action'] === 'remove_members') {
          const count = Number(meta['count']);
          const [one, many] = meta['object'] === 'households' ? ['household', 'households'] : ['person', 'people'];
          const members = `${countOf(count, one, many)}`;
          return meta['action'] === 'add_members'
            ? `added ${members} to this list`
            : `removed ${members} from this list`;
        }
        if (meta['action'] === 'status_update') {
          return `updated the status of this ${ent}`;
        }
        // A knock synced from the Canvass Companion (canvassing/controller.ts logActivity):
        // metadata carries source/outcome/response. Without this branch it printed the
        // meaningless "updated this person record".
        if (meta['source'] === 'companion' && meta['outcome']) {
          const outcome = String(meta['outcome']);
          const response = meta['response'] ? `, marked ${String(meta['response']).replace(/_/g, ' ')}` : '';
          const where = ent === 'household' ? ' at this door' : '';
          if (outcome === 'conversation') {
            return `had a doorstep conversation${where}${response} (Canvass Companion)`;
          }
          return `knocked${where}: ${outcome.replace(/_/g, ' ')} (Canvass Companion)`;
        }

        // Household address check
        if (entLower === 'households' || entLower === 'household') {
          const addressFields = [
            'apt',
            'street_num',
            'street1',
            'street2',
            'city',
            'state',
            'zip',
            'country',
            'formatted_address',
          ];
          if (Object.keys(changes).some((k) => addressFields.includes(k))) {
            return `updated the address of this household` + describeChanges(changes, this.dates);
          }
        }
        return `updated this ${ent}` + describeChanges(changes, this.dates);
      }
      case 'delete':
        return `deleted this ${ent}${qty}`;
      case 'merge':
        return `merged a duplicate into this ${ent}`;
      case 'import':
        return `imported this ${ent}${qty}`;
      case 'export':
        return `exported this ${ent}${qty}`;
      case 'assign': {
        const connection = connectionText(meta);
        if (connection) return `connected this ${ent} to ${connection}`;
        if (act.entity === 'workflows') return `enrolled ${meta['person_name'] || 'a contact'} in this ${ent}`;
        const assignee = meta['assigned_to_name'] ?? 'someone';
        return `assigned this ${ent} to ${assignee}`;
      }
      case 'unassign': {
        const connection = connectionText(meta);
        return connection ? `removed the connection to ${connection}` : `unassigned this ${ent}`;
      }
      case 'close':
        return `closed this ${ent}`;
      case 'reopen':
        return `reopened this ${ent}`;
      // Human-authored interactions. On households the framing is "at this door".
      case 'call':
        return `logged a call${this.getNoteSuffix(meta)}`;
      case 'door_knock':
        return `logged a door knock${this.getNoteSuffix(meta)}`;
      case 'note':
        return `logged a note${this.getNoteSuffix(meta)}`;
      case 'meeting':
        return `logged a meeting${this.getNoteSuffix(meta)}`;
      default:
        // Some activities are stored as a written sentence, others as one word.
        if (act.activity.includes(' ')) return continueSentence(act.activity);
        return `${ACTIVITY_VERBS[act.activity] ?? 'updated'} this ${ent}`;
    }
  }
}

/** The metadata of an entry is stored as JSON, whose fields depend on the kind of entry. */
function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? { ...value } : {};
}
