import { Component, computed, inject, input } from '@angular/core';
import type { BoundarySetRowType } from '@common';
import { Card } from '@uxcommon/components/card/card';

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
  imports: [Card],
  templateUrl: './boundaries-fit-card.html',
  host: { class: 'contents' },
})
export class BoundariesFitCardComponent {
  private readonly state = inject(BoundariesPageState);

  /** The open map. The re-match button queues a re-match of this map alone. */
  public readonly set = input.required<BoundarySetRowType>();

  protected readonly canEdit = this.state.canEdit;
  protected readonly rematching = this.state.rematching;
  protected readonly validation = this.state.validation;
  protected readonly validating = this.state.validating;
  protected readonly validationStale = this.state.validationStale;

  /** How many households this map places nowhere, in the workspace's own words. */
  protected readonly validationSummary = computed<string | null>(() => {
    const result = this.validation();
    if (!result) return null;
    if (result.examined === 0) {
      return 'No household has coordinates yet, so there is nothing to check this map against.';
    }
    const parts = [
      `${result.unmatched.toLocaleString()} of ${result.examined.toLocaleString()} located households fall in no area`,
      `${result.multiply_matched.toLocaleString()} fall in more than one`,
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
