import { countOf, formatNumber } from '@uxcommon/number-text';
import { Component, inject, signal, OnInit, linkedSignal, resource, computed, effect } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ActivityService } from '../services/activity.service';
import { connectionText } from '../connection-text';
import { registrationText } from '../registration-text';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { Icon } from '@icons/icon';
import { GridHeaderComponent } from '@uxcommon/components/grid-header/grid-header';
import type { RouterOutputs } from '../../../services/api/trpc-types';
import { UserService } from '../../../services/user.service';
import { saveCsvText } from '../../../shared/csv-download';
import { DateFormatService } from '../../../shared/services/date-format.service';
import { IAuthUser } from '../../../../../../../libs/common/src';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { PcDateTimePipe } from '../../../shared/pipes/pc-date-time.pipe';
import { localDateKey } from '@experiences/tasks/services/task-due-date';
import { continueSentence } from '../activity-sentence';
import { ACTIVITY_VERBS, activityIcon, describeChanges, recordWord } from '../activity-words';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { LoadMore } from '@uxcommon/components/load-more/load-more';
import { LoadingBlock } from '@uxcommon/components/loading-block/loading-block';

type ActivityRow = RouterOutputs['activity']['getFeed']['rows'][number];

/** The value as a record of fields, or an empty one when it is anything else. */
function recordOf(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? { ...value } : {};
}

/** What a row says about its change. Each kind of change stores its own fields, so none is certain. */
function metadataOf(act: ActivityRow): Readonly<Record<string, unknown>> {
  return recordOf(act.metadata);
}

/** A stored name or id as text; undefined when there is none. */
function textOf(value: unknown): string | undefined {
  return typeof value === 'string' || typeof value === 'number' ? String(value) || undefined : undefined;
}

/** On these rows `metadata.name` is the tag, not the person. */
const TAG_ACTION = /^(bulk_)?(attach|detach)_/;

/** The entity of a row about a guest of an event. */
const REGISTRATION = 'event_registrations';

/** Plurals that are not the singular plus "s". */
const IRREGULAR_PLURALS: Readonly<Record<string, string>> = { person: 'people', company: 'companies' };

@Component({
  selector: 'pc-activity-feed',
  imports: [LoadFailed, LoadMore, LoadingBlock, EmptyState, RouterLink, Icon, GridHeaderComponent, PcDateTimePipe],
  templateUrl: './activity-feed.html',
  styles: [
    `
      :host {
        display: block;
        min-height: 100%;
      }
    `,
  ],
})
export class ActivityFeed implements OnInit {
  private readonly activitySvc = inject(ActivityService);
  private readonly dates = inject(DateFormatService);
  private readonly alertSvc = inject(AlertService);
  private readonly userService = inject(UserService);

  protected readonly eventCount = (count: number): string => countOf(count, 'event');
  protected readonly isLoadingExport = signal(false);

  protected readonly selectedUser = signal<string>('');
  protected readonly selectedEntity = signal<string>('');
  protected readonly selectedActivity = signal<string>('');
  protected readonly searchStr = signal<string>('');
  protected readonly users = signal<IAuthUser[]>([]);

  private readonly pageSize = 25;

  private readonly refreshTrigger = signal(0);

  protected readonly filterState = computed(() => ({
    user: this.selectedUser(),
    entity: this.selectedEntity(),
    activity: this.selectedActivity(),
    refresh: this.refreshTrigger(),
  }));

  protected readonly activities = linkedSignal({
    source: this.filterState,
    computation: (): ActivityRow[] => [], // Automatically resets to [] when filterState changes
  });

  protected readonly hasMore = linkedSignal({
    source: this.filterState,
    computation: () => false, // Automatically resets to false when filterState changes
  });

  protected readonly currentOffset = linkedSignal({
    source: () => ({
      source: this.filterState,
      user: this.selectedUser(),
      entity: this.selectedEntity(),
      activity: this.selectedActivity(),
      refresh: this.refreshTrigger(),
    }),
    computation: () => 0,
  });

  protected readonly activitiesResource = resource({
    params: () => ({
      offset: this.currentOffset(),
      user: this.selectedUser(),
      entity: this.selectedEntity(),
      activity: this.selectedActivity(),
    }),
    loader: ({ params }) => {
      return this.activitySvc.getFeed({
        startRow: params.offset,
        endRow: params.offset + this.pageSize,
        userId: params.user || undefined,
        entity: params.entity || undefined,
        activity: params.activity || undefined,
      });
    },
  });

  protected readonly isLoading = computed(() => this.activitiesResource.isLoading());
  protected readonly loadFailed = computed(() => !this.isLoading() && this.activitiesResource.error() !== undefined);

  constructor() {
    effect(() => {
      // Reading the value of a request that failed throws.
      const res = this.activitiesResource.hasValue() ? this.activitiesResource.value() : null;
      if (res) {
        const newRows = res.rows;
        if (this.currentOffset() === 0) {
          this.activities.set(newRows);
        } else {
          this.activities.update((curr) => {
            const existingIds = new Set(curr.map((r) => r.id));
            const filteredNew = newRows.filter((r) => !existingIds.has(r.id));
            return [...curr, ...filteredNew];
          });
        }
        this.hasMore.set(newRows.length === this.pageSize);
      }
    });
  }

  public ngOnInit() {
    void this.loadUsers();
  }

  private async loadUsers() {
    try {
      const u = await this.userService.getUsers();
      this.users.set(u || []);
    } catch (err) {
      console.error('Failed to load users for filter', err);
    }
  }

  protected refreshFeed() {
    this.refreshTrigger.update((n) => n + 1);
  }

  /** Send the request that failed again. */
  protected retry() {
    this.activitiesResource.reload();
  }

  protected loadMore() {
    this.currentOffset.update((c) => c + this.pageSize);
  }

  protected async exportFeed() {
    this.isLoadingExport.set(true);
    try {
      const res = await this.activitySvc.exportCsv({
        options: {
          userId: this.selectedUser() || undefined,
          entity: this.selectedEntity() || undefined,
          activity: this.selectedActivity() || undefined,
        },
        fileName: 'activity-log.csv',
      });

      if (res && res.status === 'processing') {
        this.alertSvc.showSuccess('Export queued. We’ll email you activity-log.csv once it’s ready.');
      } else if (res && res.csv) {
        saveCsvText(res.fileName || 'activity-log.csv', res.csv);
        // Count exported events = CSV data rows (excludes the header and any trailing newline).
        const eventCount = res.csv.trim().split('\n').length - 1;
        this.alertSvc.showSuccess(`Exported ${countOf(eventCount, 'event')} to activity-log.csv`);
      } else {
        this.alertSvc.showError('There is no activity to export.');
      }
    } catch (err) {
      console.error('Failed to export activity feed', err);
      this.alertSvc.showError('We couldn’t export the activity log. Try again.');
    } finally {
      this.isLoadingExport.set(false);
    }
  }

  // Group the flat feed into day buckets (Today / Yesterday / dated) for scannable headers (§19).
  protected readonly groupedActivities = computed(() => {
    const rows = this.activities();
    const groups: Array<{ key: string; label: string; items: ActivityRow[] }> = [];
    const byKey = new Map<string, { key: string; label: string; items: ActivityRow[] }>();
    for (const act of rows) {
      const created = new Date(act.created_at);
      const key = this.dayKey(created);
      let group = byKey.get(key);
      if (!group) {
        group = { key, label: this.dayLabel(created), items: [] };
        byKey.set(key, group);
        groups.push(group);
      }
      group.items.push(act);
    }
    return groups;
  });

  protected readonly totalShown = computed(() => this.activities().length);

  private dayKey(date: Date): string {
    return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
  }

  private dayLabel(date: Date): string {
    const today = new Date();
    const yesterday = new Date();
    yesterday.setDate(today.getDate() - 1);
    if (this.dayKey(date) === this.dayKey(today)) return 'Today';
    if (this.dayKey(date) === this.dayKey(yesterday)) return 'Yesterday';
    // The same calendar day the entries are grouped by.
    const day = localDateKey(date);
    return `${this.dates.formatDay(day, 'weekday')}, ${this.dates.formatDay(day, 'compact')}`;
  }

  // Honest attribution (§19): backend stores a full sentence in metadata.message for
  // tokenised public actions (e.g. delivery volunteer link) — surface it verbatim rather
  // than rebuilding a generic one.
  protected getCustomMessage(act: ActivityRow): string | null {
    const msg = metadataOf(act)['message'];
    return typeof msg === 'string' && msg.trim().length ? msg : null;
  }

  // "via volunteer link" when the action came through a public token, not a signed-in user.
  protected getViaLabel(act: ActivityRow): string | null {
    const via = metadataOf(act)['via'] ?? metadataOf(act)['acted_via'];
    if (via === 'volunteer_link') return 'via volunteer link';
    return null;
  }

  /** The log stores the form's creator on a public submission, but a visitor sent it. */
  protected actorName(act: ActivityRow): string {
    if (metadataOf(act)['actor'] === 'anonymous_visitor') return 'A visitor';
    return `${act.first_name ?? ''} ${act.last_name ?? ''}`.trim();
  }

  protected readonly getActivityIcon = activityIcon;

  protected getActivityPrefix(act: ActivityRow): string {
    const meta = metadataOf(act);
    const ent = act.entity ?? '';
    if (act.entity === REGISTRATION) return ` ${registrationText(act.activity, meta).before} `;

    switch (act.activity) {
      case 'merge':
        return ' merged a duplicate into ';
      case 'assign':
        if (act.entity === 'workflows') return ` enrolled ${meta['person_name'] || 'a contact'} in `;
        return connectionText(meta) ? ' connected ' : ' assigned ';
      case 'unassign':
        return connectionText(meta) ? ' removed the connection of ' : ' unassigned ';
      case 'update': {
        if (meta['action'] === 'add_comment') {
          return ' added a comment to ';
        }
        if (meta['action'] === 'add_subtask') {
          return ` added subtask “${meta['subtask_name']}” to `;
        }
        if (meta['action'] === 'toggle_subtask') {
          return ` ${meta['status'] === 'done' ? 'completed' : 'reopened'} subtask “${meta['subtask_name']}” on `;
        }
        if (meta['action'] === 'add_attachment') {
          return ` added the link “${meta['filename']}” to `;
        }
        if (meta['action'] === 'change_due_date') {
          if (meta['due_at']) {
            const formattedDate = this.dates.formatDay(String(meta['due_at']), 'compact');
            return ` changed the due date to ${formattedDate} on `;
          }
          return ' removed the due date on ';
        }
        const tagged = /^(?:bulk_)?(attach|detach)_(tag|issue)$/.exec(String(meta['action'] ?? ''));
        if (tagged) {
          const words = `the ${tagged[2]} “${meta['name']}”`;
          return tagged[1] === 'attach' ? ` added ${words} to ` : ` removed ${words} from `;
        }
        if (meta['action'] === 'add_members' || meta['action'] === 'remove_members') {
          const members = this.countOf(meta['object'] === 'households' ? 'household' : 'person', meta['count']);
          return meta['action'] === 'add_members' ? ` added ${members} to ` : ` removed ${members} from `;
        }
        if (meta['action'] === 'status_update') {
          return ' updated the status of ';
        }

        // Household address check
        const entLower = ent.toLowerCase();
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
          if (Object.keys(recordOf(meta['changes'])).some((k) => addressFields.includes(k))) {
            return ' updated the address of ';
          }
        }
        return ' updated ';
      }
      default:
        // Some activities are stored as a written sentence, others as one word.
        if (act.activity.includes(' ')) return ` ${continueSentence(act.activity)} for `;
        return ` ${ACTIVITY_VERBS[act.activity] ?? 'updated'} `;
    }
  }

  /** "person Sam Lee", "a person" for one without a stored name, or "12 people" for a row about many. */
  protected getEntityLabelText(act: ActivityRow): string {
    const meta = metadataOf(act);
    if (act.entity === REGISTRATION) return textOf(meta['entity_label']) ?? 'a guest';
    const word = recordWord(act.entity);
    // The subject of an email stays with the people who may read that email.
    if (word === 'email') return 'email';

    // Never act.first_name / act.last_name: those name the staff member who acted.
    const names = [meta['entity_label'], meta[`${word}_name`], meta['event_name']];
    if (word === 'household') names.push(meta['address']);
    if (!TAG_ACTION.test(String(meta['action'] ?? ''))) {
      names.push(meta['name'], meta['subject'], meta['title'], meta['task_name']);
    }
    const name = names.map((value) => textOf(value)?.trim()).find((text) => text);
    if (name) return name.toLowerCase().startsWith(word) ? name : `${word} ${name}`;
    if (word === 'workspace settings' || word === 'activity log') return `the ${word}`;
    // One record without a stored name. Its number means something to the database only.
    if (act.entity_id || meta['id']) return `${/^[aeio]/.test(word) ? 'an' : 'a'} ${word}`;
    // A row about many records (bulk delete, bulk tag, import, export) names none of them.
    return this.countOf(word, meta['count'] ?? act.quantity);
  }

  /** "12 people", or just "people" when the row does not say how many. */
  private countOf(singular: string, count: unknown): string {
    const total = count == null ? NaN : Number(count);
    if (total === 1) return `1 ${singular}`;
    const plural = IRREGULAR_PLURALS[singular] ?? `${singular}s`;
    return Number.isFinite(total) ? `${formatNumber(total)} ${plural}` : plural;
  }

  protected getActivitySuffix(act: ActivityRow): string {
    const meta = metadataOf(act);
    if (act.entity === REGISTRATION) return ` ${registrationText(act.activity, meta).after}`;
    const connection = connectionText(meta);
    if (connection) return ` to ${connection}`;
    if (act.activity === 'assign' && act.entity !== 'workflows') {
      const assignee =
        meta['assigned_to_name'] ?? meta['person_name'] ?? (meta['volunteer_person_id'] ? 'a volunteer' : 'someone');
      return ` to ${assignee}`;
    }
    return act.activity === 'update' ? describeChanges(meta['changes'], this.dates) : '';
  }

  protected getEntityLink(act: ActivityRow): { path: string; params?: Record<string, string>; label?: string } | null {
    const metadata = metadataOf(act);
    if (act.entity === REGISTRATION) {
      const personId = textOf(metadata['person_id']);
      return personId ? { path: `/people/${personId}` } : null;
    }
    const eventId = textOf(metadata['event_id']);
    const id = act.entity_id || textOf(metadata['id']) || eventId;
    if (!id) return null;

    const entity = act.entity?.toLowerCase();
    switch (entity) {
      case 'email':
      case 'emails':
        // Deep-link to inbox and pre-select the email
        return { path: '/inbox', params: { email: id }, label: undefined };
      case 'person':
      case 'persons':
      case 'contact':
      case 'contacts':
        return { path: `/people/${id}`, label: undefined };
      case 'household':
      case 'households':
        return { path: `/households/${id}`, label: undefined };
      case 'task':
      case 'tasks':
      case 'tasks_archived':
        return { path: `/tasks/${id}`, label: undefined };
      case 'volunteer_events':
      case 'volunteer_event':
        return { path: `/shifts/${id}`, label: undefined };
      case 'volunteer_shifts':
      case 'volunteer_shift':
        // A shift has no page of its own, and `id` here is the shift: link only when the row names its event.
        return eventId ? { path: `/shifts/${eventId}`, label: undefined } : null;
      case 'turf':
      case 'turfs':
        return { path: `/canvassing/${id}`, label: undefined };
      case 'newsletter':
      case 'newsletters':
        return { path: `/newsletters/${id}`, label: undefined };
      case 'web_forms':
      case 'web_form':
      case 'form':
      case 'forms':
        return { path: `/forms/${id}`, label: undefined };
      case 'company':
      case 'companies':
        return { path: `/companies/${id}`, label: undefined };
      case 'team':
      case 'teams':
        return { path: `/teams/${id}`, label: undefined };
      case 'user':
      case 'users':
        return { path: `/users/${id}`, label: undefined };
      default:
        return null;
    }
  }

  protected onUserChange(event: Event) {
    const val = (event.target as HTMLSelectElement).value;
    this.selectedUser.set(val);
    this.refreshFeed();
  }

  protected onEntityChange(event: Event) {
    const val = (event.target as HTMLSelectElement).value;
    this.selectedEntity.set(val);
    this.refreshFeed();
  }

  protected onActivityChange(event: Event) {
    const val = (event.target as HTMLSelectElement).value;
    this.selectedActivity.set(val);
    this.refreshFeed();
  }

  protected hasActiveFilters(): boolean {
    return !!(this.selectedUser() || this.selectedEntity() || this.selectedActivity());
  }

  protected clearFilters() {
    this.selectedUser.set('');
    this.selectedEntity.set('');
    this.selectedActivity.set('');
    this.refreshFeed();
  }
}
