import { Component, computed, inject, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { BOUNDARY_MAX_SETS_PER_TENANT } from '@common';
import type { BoundarySetRowType } from '@common';
import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { Notice } from '@uxcommon/components/notice/notice';
import { RowActions } from '@uxcommon/components/row-actions/row-actions';
import { Table } from '@uxcommon/components/table/table';
import { formatNumber } from '@uxcommon/number-text';
import { PcNumberPipe } from '@uxcommon/pipes/number.pipe';
import { HelpLink } from '@uxcommon/directives/help-link.directive';

import { getUserErrorMessage } from '../../../../services/api/user-message';
import { ConfirmDialogService } from '../../../../services/shared-dialog.service';
import { coversLabel, scopeLabel, sourceLabel } from '../boundaries-settings.helpers';
import { BoundariesPageState } from '../boundaries-settings.state';
import { BoundariesService } from '../services/boundaries-service';

/**
 * The list view of the boundary map settings page: the explanation of what a boundary map is, the
 * cards that teach the ways to get one when the workspace has none, and otherwise the table of
 * maps with the buttons to add another, the set-limit warning, and each row's actions.
 *
 * The maps, the permission flag, the set limit and the re-match flag are in `BoundariesPageState`,
 * because the other views read them too. Opening the catalog, the upload form or the new-map form
 * is asked of the page through an output, because the page owns those forms and resets them on the
 * way in.
 *
 * The host element carries `space-y-5`, the same class the page's own container has, so the blocks
 * of this view keep the vertical spacing they had as direct children of that container.
 */
@Component({
  selector: 'pc-boundaries-list-view',
  imports: [EmptyState, Icon, Notice, PcNumberPipe, HelpLink, RouterLink, RowActions, Table],
  templateUrl: './boundaries-list-view.html',
  host: { class: 'block space-y-5' },
})
export class BoundariesListViewComponent {
  private readonly alerts = inject(AlertService);
  private readonly boundaries = inject(BoundariesService);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly state = inject(BoundariesPageState);

  /** The person asked to browse the published maps. */
  public readonly startCatalog = output<void>();
  /** The person asked to upload a GeoJSON file. */
  public readonly startUpload = output<void>();
  /** The person asked to draw a new map. */
  public readonly startDrawNew = output<void>();

  protected readonly loading = this.state.loading;
  protected readonly sets = this.state.sets;
  protected readonly canEdit = this.state.canEdit;
  protected readonly mapsIncluded = this.state.mapsIncluded;
  protected readonly atSetLimit = this.state.atSetLimit;
  protected readonly rematching = this.state.rematching;
  protected readonly catalogHasEntries = this.state.catalogHasEntries;
  protected readonly maxSetsPerWorkspace = BOUNDARY_MAX_SETS_PER_TENANT;

  /**
   * Deep-link for the two "import the names you already have" links.
   *
   * The import wizard reads `?type=` from the URL and falls back to People when it is absent, so a
   * bare `/imports/new` link from this page dropped the reader on a People import with no hint that
   * area names ride along in a HOUSEHOLDS import. Electoral columns are offered by the people
   * importer too, but a boundary belongs to a door, so this page names one path and names it
   * exactly. Held as a field rather than an inline object literal so the href is not recomputed on
   * every change-detection pass.
   */
  protected readonly importAreaNamesParams = { type: 'households' } as const;

  protected readonly emptyHint = computed(() => {
    if (!this.mapsIncluded()) return 'You can still import the area names you have. That works on every plan.';
    const ways = this.catalogHasEntries ? 'four' : 'three';
    return `Nothing is broken. A workspace starts with no map, and there are ${ways} ways to get one.`;
  });

  protected readonly coversLabel = coversLabel;
  protected readonly scopeLabel = scopeLabel;
  protected readonly sourceLabel = sourceLabel;

  protected openMap(set: BoundarySetRowType): Promise<void> {
    return this.state.openMap(set);
  }

  protected rematch(setId: string | null): Promise<void> {
    return this.state.rematch(setId);
  }

  // ── Deleting ──────────────────────────────────────────────────────────────────────────────────

  protected async deleteSet(set: BoundarySetRowType): Promise<void> {
    const confirmed = await this.dialogs.confirm({
      title: `Delete ${set.label}?`,
      message: `This removes the map, its ${formatNumber(set.feature_count)} areas, and every household's membership in it. Your other maps and the areas they assign are untouched. This cannot be undone.`,
      variant: 'danger',
      confirmText: 'Delete map',
    });
    if (!confirmed) return;

    try {
      await this.boundaries.deleteSet(set.id);
      this.state.sets.update((sets) => sets.filter((existing) => existing.id !== set.id));
      if (this.state.activeSetId() === set.id) {
        // The whole map is gone, so reshapes buffered for it and any half-made shape go with it;
        // flushing them would post updates for features that no longer exist.
        this.state.dropBufferedShapeEdits();
        this.state.pendingPath.set(null);
        await this.state.showList();
      }
      this.alerts.showSuccess(`${set.label} deleted.`);
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t delete that map. Try again.'));
    }
  }
}
