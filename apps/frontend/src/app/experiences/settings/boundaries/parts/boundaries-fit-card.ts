import { Component, computed, inject, input } from '@angular/core';
import type { BoundarySetRowType } from '@common';
import { Card } from '@uxcommon/components/card/card';
import { formatNumber } from '@uxcommon/number-text';
import { PcNumberPipe } from '@uxcommon/pipes/number.pipe';

import { BoundariesPageState } from '../boundaries-settings.state';

/**
 * The card under the map that says how well the open map fits the workspace's households: how
 * many fall in no area, how many fall in more than one, and how many were checked, with the
 * buttons to re-match the households and to count again.
 *
 * The counts, the flag that says they are out of date and the re-match flag are in
 * `BoundariesPageState`: the page counts when it opens a map, and saving, reshaping or deleting an
 * area in the map view marks the counts out of date.
 *
 * The host element is `display: contents`, so the card is laid out as the direct child of the map
 * view that it was before it had a component of its own.
 */
@Component({
  selector: 'pc-boundaries-fit-card',
  imports: [Card, PcNumberPipe],
  templateUrl: './boundaries-fit-card.html',
  host: { class: 'contents' },
})
export class BoundariesFitCardComponent {
  private readonly state = inject(BoundariesPageState);

  /** The open map. The re-match button queues a re-match of this map alone. */
  public readonly set = input.required<BoundarySetRowType>();

  protected readonly mapsIncluded = this.state.mapsIncluded;
  protected readonly canEdit = this.state.canEdit;
  protected readonly rematching = this.state.rematching;
  protected readonly validation = this.state.validation;
  protected readonly validating = this.state.validating;
  protected readonly validationStale = this.state.validationStale;

  /** There are located households, and the server checked none of them: it found no areas to check them against. */
  protected readonly noAreas = computed(() => {
    const result = this.validation();
    return result != null && result.examined === 0 && result.total_geocoded > 0;
  });

  /** How many households this map places nowhere, in the workspace's own words. */
  protected readonly validationSummary = computed<string | null>(() => {
    const result = this.validation();
    if (!result) return null;
    if (this.noAreas()) {
      if (!this.set().editable) {
        return 'The areas of this map could not be read, so no household was checked. Press Check again in a few minutes.';
      }
      // Past tense: the text stays until the next check, also after somebody has drawn the first area.
      const reason = 'No household was checked, because this map had no areas.';
      return this.canEdit() && this.mapsIncluded() ? `${reason} Draw an area, then press Check again.` : reason;
    }
    if (result.examined === 0) {
      return 'No household has coordinates yet, so there is nothing to check this map against.';
    }
    const parts = [
      `${formatNumber(result.unmatched)} of ${formatNumber(result.examined)} located households fall in no area`,
      `${formatNumber(result.multiply_matched)} fall in more than one`,
    ];
    return `${parts.join(', and ')}.`;
  });

  protected rematch(setId: string | null): Promise<void> {
    return this.state.rematch(setId);
  }

  protected async recheck(): Promise<void> {
    const setId = this.state.activeSetId();
    if (setId) await this.state.refreshValidation(setId);
  }
}
