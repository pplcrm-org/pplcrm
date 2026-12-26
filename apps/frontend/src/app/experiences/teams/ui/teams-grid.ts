import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { GridHeaderComponent } from '@uxcommon/components/grid-header/grid-header';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { createCachedPageLoader } from '../../../routing/cached-page-loader';
import { TeamsService } from '../services/teams-service';
import { getUserErrorMessage, loadFailureReason } from '@frontend/services/api/user-message';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { CanWriteDirective } from '@uxcommon/write-access';

// View-model for a team card (§15, Fig 17). Derived from the loosely-typed getAll rows.
interface TeamCard {
  id: string;
  name: string;
  description: string | null;
  volunteerCount: number;
  /** The teammate who answers for the team. Shift questions and escalations go to them. */
  leadName: string | null;
  /** The volunteer who leads the group in the field. Not the lead: a team can have either, both or neither. */
  captainName: string | null;
}

/** This page shows a failed load itself, so the shared request code must not show it as well. */
const QUIET = { skipErrorHandler: true };

@Component({
  selector: 'pc-teams-grid',
  imports: [CanWriteDirective, EmptyState, LoadFailed, RouterLink, Icon, GridHeaderComponent],
  templateUrl: './teams-grid.html',
})
export class TeamsGridComponent implements OnInit {
  private readonly teamsSvc = inject(TeamsService);
  private readonly alerts = inject(AlertService);

  protected readonly _loading = createLoadingGate();
  protected readonly loading = this._loading.visible;
  protected readonly loaded = this._loading.loaded;
  protected readonly retrying = this._loading.active;
  protected readonly teams = signal<TeamCard[]>([]);
  /** The teams could not be read and there are none on screen to keep. */
  protected readonly loadFailed = computed(() => this._loading.failed() && this.teams().length === 0);

  private readonly loader = createCachedPageLoader({
    gate: this._loading,
    noun: 'teams',
    changed: () => this.teamsSvc.refreshCount(),
    fetch: () => this.teamsSvc.getAll({ startRow: 0, endRow: 200 }, QUIET),
    apply: (res) => this.teams.set((res.rows ?? []).map((row) => this.toCard(row))),
    onError: (err) => {
      this._loading.fail(loadFailureReason(err));
      // With nothing on screen the page itself says so, with Try again.
      if (this.teams().length) {
        this.alerts.showError(getUserErrorMessage(err, 'We couldn’t load your teams. Refresh the page to try again.'));
      }
    },
  });

  public ngOnInit(): void {
    void this.load();
  }

  protected load(): Promise<void> {
    return this.loader.load();
  }

  protected initialsOf(name: string): string {
    const parts = name
      .trim()
      .split(/\s+/)
      .filter((p) => p.length > 0);
    if (parts.length === 0) return '?';
    const first = parts[0]?.charAt(0) ?? '';
    const last = parts.length > 1 ? (parts[parts.length - 1]?.charAt(0) ?? '') : '';
    return (first + last).toUpperCase() || '?';
  }

  private toCard(row: Record<string, unknown>): TeamCard {
    const personName = (value: unknown): string | null => (typeof value === 'string' && value.trim()) || null;
    const description = typeof row['description'] === 'string' && row['description'].trim() ? row['description'] : null;
    return {
      id: String(row['id'] ?? ''),
      name: typeof row['name'] === 'string' && row['name'].trim() ? row['name'] : 'Untitled team',
      description,
      volunteerCount: Number(row['volunteer_count'] ?? 0),
      leadName: personName(row['team_lead_user_name']),
      captainName: personName(row['team_captain_name']),
    };
  }
}
