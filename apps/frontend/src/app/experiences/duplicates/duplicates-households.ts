import type { RouterOutputs } from '../../services/api/trpc-types';
import { Component, inject, OnInit, signal } from '@angular/core';
import { Icon } from '@icons/icon';
import { CanWriteDirective } from '@uxcommon/write-access';
import { HouseholdsService } from '@experiences/households/services/households-service';
import { samePhone } from '@common';
import { BaseDuplicateManager, lostTextValues, type MergeArgs } from './base-duplicates-manager';
import { DuplicateBulkBarComponent, DuplicatePageShellComponent, MergeSummaryComponent } from './merge-summary';
import { PcDateTimePipe } from '../../shared/pipes/pc-date-time.pipe';

type Group = RouterOutputs['households']['getPotentialDuplicates']['groups'][number];
type Item = Group['households'][number];

@Component({
  selector: 'pc-household-duplicates',
  imports: [
    CanWriteDirective,
    DuplicateBulkBarComponent,
    DuplicatePageShellComponent,
    MergeSummaryComponent,
    Icon,
    PcDateTimePipe,
  ],
  templateUrl: './duplicates-households.html',
})
export class HouseholdDuplicatesComponent extends BaseDuplicateManager<Item, Group> implements OnInit {
  protected readonly recordKind = 'households';
  /** Large workspaces have thousands of these, so a page holds as many as the selection can handle at once. */
  public override readonly pageSize = signal(25);
  private householdsSvc = inject(HouseholdsService);

  ngOnInit() {
    void this.loadDuplicates();
  }
  protected getEntityName() {
    return 'household';
  }
  protected fetchFromService(opts: { page: number; pageSize: number }) {
    return this.householdsSvc.getPotentialDuplicates(opts);
  }
  protected getItemsFromRawGroup(raw: Group) {
    return raw.households || [];
  }
  protected mergeInService(...args: MergeArgs) {
    return this.householdsSvc.mergeHouseholds(...args);
  }

  /**
   * The table has one field for a phone number and one for notes, so a different value cannot be kept.
   * The address is not listed: both records have the same one, or they would not be a pair.
   */
  protected lostValues(kept: Item, removed: Item): string[] {
    return lostTextValues(kept, removed, [
      { key: 'home_phone', label: 'home phone', same: samePhone },
      { key: 'notes', label: 'notes', nameOnly: true },
    ]);
  }

  protected getItemDisplayName(hh: Item): string {
    const street = [hh.street_num, hh.street1, hh.apt].filter(Boolean).join(' ');
    const city = [hh.city, hh.state].filter(Boolean).join(', ');
    return [street, city].filter(Boolean).join(' in ') || `Household ID: ${hh.id}`;
  }

  public getFullAddress(hh: Item): string {
    return (
      [hh.street_num, hh.street1, hh.street2, hh.apt, hh.city, hh.state, hh.zip, hh.country]
        .filter(Boolean)
        .join(', ') || 'No address details'
    );
  }

  public getDisplayNameForId(items: Item[], id?: string): string {
    if (!id) return '';
    const item = items.find((i) => i.id === id);
    return item ? this.getItemDisplayName(item) : '';
  }
}
