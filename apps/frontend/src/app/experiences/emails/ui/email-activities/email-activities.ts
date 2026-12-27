import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Icon } from '@icons/icon';
import { PcIconNameType } from '@icons/icons.index';

import { EmailsStore } from '../../services/store/emailstore';
import type { EmailType } from '../../../../../../../../libs/common/src/lib/models';
import { ALL_FOLDERS, FOLDER_BY_ID } from '../../../../../../../../libs/common/src/lib/emails';
import { PcDateTimePipe } from '../../../../shared/pipes/pc-date-time.pipe';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';

@Component({
  selector: 'pc-email-activities',
  imports: [Icon, LoadFailed, PcDateTimePipe],
  templateUrl: './email-activities.html',
})
export class EmailActivities {
  private readonly store = inject(EmailsStore);

  public email = input<EmailType | null>(null);
  /** When true, render just the timeline (no toggle bar) — the parent owns the quiet tab row (§5). */
  public readonly headerless = input<boolean>(false);

  protected readonly expanded = signal(false);
  protected readonly isLoading = signal(false);
  /** The email whose activity has been read. Another email in the same panel is read again. */
  private loadedFor: string | null = null;
  /** The email whose activity could not be read. */
  private readonly failedFor = signal<string | null>(null);
  /** True when the activity of the email on screen could not be read: that is not "no activity". */
  protected readonly failed = computed(() => {
    const em = this.email();
    return em != null && this.failedFor() === String(em.id);
  });

  constructor() {
    // In headerless mode the parent decides when we're shown, so load eagerly.
    effect(() => {
      const em = this.email();
      if ((this.headerless() || this.expanded()) && em && this.loadedFor !== String(em.id)) {
        untracked(() => void this.loadActivities());
      }
    });
  }

  protected readonly activities = computed<EmailActivityRow[]>(() => {
    const em = this.email();
    if (!em) return [];
    return this.store.getEmailActivitiesById(em.id)() ?? [];
  });

  protected readonly activityCount = computed(() => this.activities().length);

  public toggle(): void {
    const wasExpanded = this.expanded();
    // Opening the panel reads the activity: the effect above does it.
    this.expanded.set(!wasExpanded);
  }

  protected async loadActivities(): Promise<void> {
    const em = this.email();
    if (!em) return;
    const id = String(em.id);
    this.isLoading.set(true);
    try {
      await this.store.loadEmailActivities(em.id);
      this.loadedFor = id;
      this.failedFor.update((failed) => (failed === id ? null : failed));
    } catch (e) {
      console.error('Failed to load email activities', e);
      this.failedFor.set(id);
    } finally {
      this.isLoading.set(false);
    }
  }

  protected getActivityIcon(act: EmailActivityRow | string): PcIconNameType {
    switch (activityKind(act)) {
      case 'assign':
        return 'user-plus';
      case 'unassign':
        return 'user-circle';
      case 'close':
        return 'check-circle';
      case 'reopen':
      case 'restore':
        return 'arrow-path';
      case 'trash':
        return 'trash';
      case 'delete-forever':
        return 'trash-forever';
      case 'star':
      case 'unstar':
        return 'star';
      case 'comment':
        return 'chat-bubble-bottom-center-text';
      case 'reply':
        return 'reply';
      case 'forward':
        return 'forward';
      default:
        return 'information-circle';
    }
  }

  protected getActivityDotClass(act: EmailActivityRow | string): string {
    // Semantic tokens so the timeline reads correctly in both themes (§7.1).
    switch (activityKind(act)) {
      case 'assign':
        return 'bg-info/15 text-info';
      case 'unassign':
        return 'bg-base-300 text-base-content/50';
      case 'close':
        return 'bg-success/15 text-success';
      case 'reopen':
      case 'restore':
        return 'bg-warning/15 text-warning';
      case 'trash':
      case 'delete-forever':
        return 'bg-error/15 text-error';
      case 'star':
        return 'bg-warning/15 text-warning';
      case 'reply':
      case 'forward':
        return 'bg-info/15 text-info';
      default:
        return 'bg-base-300 text-base-content/40';
    }
  }

  protected getActivityLabel(act: EmailActivityRow): string {
    const meta = metadataOf(act);
    switch (activityKind(act)) {
      case 'assign': {
        const name = typeof meta['assigned_to_name'] === 'string' ? meta['assigned_to_name'] : 'someone';
        return `assigned this email to ${name}`;
      }
      case 'unassign':
        return 'unassigned this email';
      case 'close':
        return 'closed this email';
      case 'reopen':
        return 'reopened this email';
      case 'trash':
        return 'moved this email to Trash';
      case 'delete-forever':
        return 'deleted this email permanently';
      case 'restore':
        return 'restored this email from Trash';
      case 'star':
        return 'starred this email';
      case 'unstar':
        return 'unstarred this email';
      case 'comment':
        return 'commented on this email';
      case 'reply':
        return 'replied to this email';
      case 'forward':
        return 'forwarded this email';
      case 'move': {
        const folder = FOLDER_BY_ID[String(meta['folder_id']) as keyof typeof FOLDER_BY_ID];
        return folder ? `moved this email to ${folder.name}` : 'moved this email to another folder';
      }
      default:
        return `performed ${act.activity} on this email`;
    }
  }
}

/** One row of an email's activity list, as the server returns it. */
export interface EmailActivityRow {
  activity: string;
  created_at?: string | Date | null;
  first_name?: string | null;
  id?: string | number;
  last_name?: string | null;
  metadata?: unknown;
}

type ActivityKind =
  | 'assign'
  | 'unassign'
  | 'close'
  | 'reopen'
  | 'trash'
  | 'delete-forever'
  | 'restore'
  | 'star'
  | 'unstar'
  | 'comment'
  | 'reply'
  | 'forward'
  | 'move'
  | 'other';

function metadataOf(act: EmailActivityRow): Record<string, unknown> {
  const meta = act.metadata;
  if (typeof meta === 'string') {
    try {
      const parsed: unknown = JSON.parse(meta);
      return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return typeof meta === 'object' && meta !== null ? (meta as Record<string, unknown>) : {};
}

/**
 * What an activity row records. 'delete' and 'update' rows are told apart by their metadata:
 * the server writes 'delete' for both a move to Trash and a permanent delete, and 'update' for
 * a restore, a star, a comment and a move to another folder.
 */
export function activityKind(act: EmailActivityRow | string): ActivityKind {
  const row: EmailActivityRow = typeof act === 'string' ? { activity: act } : act;
  const meta = metadataOf(row);
  switch (row.activity) {
    case 'assign':
    case 'unassign':
    case 'close':
    case 'reopen':
      return row.activity;
    case 'delete':
      if (meta['permanent'] === true) return 'delete-forever';
      return String(meta['folder_id']) === ALL_FOLDERS.TRASH ? 'trash' : 'other';
    case 'update':
      if (meta['action'] === 'restore') return 'restore';
      if (meta['action'] === 'comment') return 'comment';
      if (meta['action'] === 'reply') return 'reply';
      if (meta['action'] === 'forward') return 'forward';
      if (meta['is_favourite'] === true) return 'star';
      if (meta['is_favourite'] === false) return 'unstar';
      if (meta['folder_id'] != null) return String(meta['folder_id']) === ALL_FOLDERS.TRASH ? 'trash' : 'move';
      return 'other';
    default:
      return 'other';
  }
}
