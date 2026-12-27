import { Component, computed, inject, input, output } from '@angular/core';
import type { FieldTree } from '@angular/forms/signals';
import {
  BOUNDARY_MAX_SETS_PER_TENANT,
  PUBLISHED_BOUNDARY_ENTRIES,
  formatPublishedBoundarySize,
  isJurisdictionId,
  publishedBoundariesForOffices,
} from '@common';
import type { PublishedBoundaryMatch } from '@common';
import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { Input } from '@uxcommon/components/input/input';
import { formatNumber } from '@uxcommon/number-text';
import { PcNumberPipe } from '@uxcommon/pipes/number.pipe';

import { getUserErrorMessage } from '../../../../services/api/user-message';
import { CampaignContextService } from '../../../../services/campaign-context.service';
import { ConfirmDialogService } from '../../../../services/shared-dialog.service';
import type { CatalogRow, CatalogSearchValue } from '../boundaries-settings.model';
import { BoundariesPageState } from '../boundaries-settings.state';
import { BoundariesService } from '../services/boundaries-service';

/**
 * The published-map picker of the boundary map settings page: the search box, the list of maps a
 * government body publishes (the ones this workspace's campaigns need first), and the button that
 * adds one. When the catalog is empty it says so and offers upload and draw instead.
 *
 * The search text is in `BoundariesPageState` and its form is passed in as `searchForm`, because
 * the page clears both when it opens this view. Which rows to show is worked out here, since no
 * other view reads it.
 *
 * The host element carries `space-y-5`, the same class the page's own container has, so the blocks
 * of this view keep the vertical spacing they had as direct children of that container.
 */
@Component({
  selector: 'pc-boundaries-catalog-view',
  imports: [EmptyState, Icon, Input, PcNumberPipe],
  templateUrl: './boundaries-catalog-view.html',
  host: { class: 'block space-y-5' },
})
export class BoundariesCatalogViewComponent {
  private readonly alerts = inject(AlertService);
  private readonly boundaries = inject(BoundariesService);
  private readonly campaignContext = inject(CampaignContextService);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly state = inject(BoundariesPageState);

  /** The page's one search form. This view binds its single field. */
  public readonly searchForm = input.required<FieldTree<CatalogSearchValue>>();

  /** The person asked to upload a GeoJSON file instead. */
  public readonly startUpload = output<void>();
  /** The person asked to draw a new map instead. */
  public readonly startDrawNew = output<void>();

  protected readonly canEdit = this.state.canEdit;
  protected readonly atSetLimit = this.state.atSetLimit;
  protected readonly saving = this.state.saving;
  protected readonly maxSetsPerWorkspace = BOUNDARY_MAX_SETS_PER_TENANT;

  // ── The published catalog ─────────────────────────────────────────────────────────────────────
  //
  // The catalog is a constant compiled into the app, not a request: the backend validates an add
  // against the same array this filters, so the two cannot disagree about which maps exist. That is
  // why there is no loading state here and no spinner on opening the picker.

  private readonly catalogSearch = computed(() => this.state.catalogSearchPayload().search);
  protected readonly catalogHasEntries = this.state.catalogHasEntries;

  /** The offices this workspace's campaigns contest, which is what makes a map worth suggesting. */
  private readonly campaignOffices = computed<PublishedBoundaryMatch[]>(() =>
    this.campaignContext.campaigns().map((campaign) => ({
      jurisdiction: isJurisdictionId(campaign.jurisdiction) ? campaign.jurisdiction : 'other',
      region: campaign.office_region ?? null,
      chamber: campaign.chamber === 'upper' || campaign.chamber === 'lower' ? campaign.chamber : null,
    })),
  );

  /**
   * Maps already in this workspace, by catalog slug.
   *
   * A published set always carries the catalog slug verbatim, which is what lets the picker say
   * "already added" rather than offering a second copy the server would refuse anyway.
   */
  private readonly addedCatalogSlugs = computed(
    () =>
      new Set(
        this.state
          .sets()
          .filter((set) => set.source === 'bundled')
          .map((set) => set.slug),
      ),
  );

  private readonly suggestedCatalogSlugs = computed(
    () => new Set(publishedBoundariesForOffices(this.campaignOffices()).map((entry) => entry.slug)),
  );

  /** Every catalog entry, suggested ones first, filtered by the search box. */
  protected readonly catalogRows = computed<CatalogRow[]>(() => {
    const added = this.addedCatalogSlugs();
    const suggested = this.suggestedCatalogSlugs();
    const term = this.catalogSearch().trim().toLowerCase();

    const rows = PUBLISHED_BOUNDARY_ENTRIES.filter((entry) => {
      if (!term) return true;
      return [entry.label, entry.publisher, entry.vintage, entry.region ?? ''].join(' ').toLowerCase().includes(term);
    }).map<CatalogRow>((entry) => ({
      entry,
      added: added.has(entry.slug),
      suggested: suggested.has(entry.slug),
      size: formatPublishedBoundarySize(entry.bytes),
    }));

    // A stable two-group order: what this workspace's campaigns need, then everything else in
    // catalog order. Sorting inside a group would reorder the list as campaigns change, which makes
    // a list somebody is reading move under them.
    return [...rows.filter((row) => row.suggested), ...rows.filter((row) => !row.suggested)];
  });

  protected readonly suggestedCatalogCount = computed(() => this.catalogRows().filter((row) => row.suggested).length);

  protected showList(): Promise<void> {
    return this.state.showList();
  }

  /**
   * Add a published map, after saying plainly what is about to happen.
   *
   * The confirm step is not ceremony: adding a map re-matches every located household in the
   * workspace, which changes the area shown on every household card and the lines canvassing turfs
   * are cut along. It costs nothing and calls no paid service, and the dialog says both.
   */
  protected async addPublishedMap(row: CatalogRow): Promise<void> {
    if (row.added || this.atSetLimit() || this.saving()) return;

    const confirmed = await this.dialogs.confirm({
      title: `Add ${row.entry.label}?`,
      message:
        `${row.entry.publisher}, ${row.entry.vintage}. ${formatNumber(row.entry.featureCount)} areas. ` +
        'Every household that already has coordinates will be matched into one of them. This is free and calls no paid service.',
      confirmText: 'Add map',
    });
    if (!confirmed) return;

    this.saving.set(true);
    const end = this.state.beginLoading();
    try {
      await this.boundaries.addPublishedSet(row.entry.slug);
      this.alerts.showSuccess(`${row.entry.label} added. Your households are being matched now.`);
      await this.state.loadSets();
      this.state.mode.set('list');
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t add that map. Try again.'));
    } finally {
      this.saving.set(false);
      end();
    }
  }
}
