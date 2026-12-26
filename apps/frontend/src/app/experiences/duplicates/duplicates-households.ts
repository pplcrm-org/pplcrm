import { Component, inject, OnInit, signal } from '@angular/core';
import { samePhone } from '@common';
import { HouseholdsService } from '@experiences/households/services/households-service';
import { CanWriteDirective } from '@uxcommon/write-access';
import {
  BaseDuplicateManager,
  filledFields,
  lostTextValues,
  movedPeople,
  type ComparedField,
  type MergeArgs,
  type MergeOutcome,
} from './base-duplicates-manager';
import { DuplicateGroupComponent, type ComparedRow } from './duplicate-group';
import { DuplicateBulkBarComponent, DuplicatePageShellComponent } from './duplicate-page-parts';

type Text = string | null | undefined;

interface HouseholdDuplicateItem {
  id: string;
  street_num?: Text;
  street1?: Text;
  street2?: Text;
  apt?: Text;
  city?: Text;
  state?: Text;
  zip?: Text;
  country?: Text;
  home_phone?: Text;
  notes?: Text;
  created_at: string | Date;
  persons?: { id: string; first_name: Text; last_name: Text; email: Text }[];
}

/**
 * The table has one field for a phone number and one for notes, so a different value cannot be kept.
 * The address is not listed: both records have the same one, or they would not be a pair.
 */
const MERGED_FIELDS: readonly ComparedField<keyof HouseholdDuplicateItem>[] = [
  { key: 'home_phone', label: 'home phone', same: samePhone },
  { key: 'notes', label: 'notes', nameOnly: true },
];

@Component({
  selector: 'pc-household-duplicates',
  imports: [CanWriteDirective, DuplicateBulkBarComponent, DuplicateGroupComponent, DuplicatePageShellComponent],
  templateUrl: './duplicates-page.html',
})
export class HouseholdDuplicatesComponent extends BaseDuplicateManager<HouseholdDuplicateItem> implements OnInit {
  protected readonly recordKind = 'households';
  protected readonly title = 'Households';
  protected readonly description = 'Review and merge households recorded at the same address.';
  /** Large workspaces have thousands of these, so a page holds as many as the selection can handle at once. */
  public override readonly pageSize = signal(25);
  private readonly householdsSvc = inject(HouseholdsService);

  ngOnInit(): void {
    void this.loadDuplicates();
  }

  protected getEntityName(): string {
    return 'household';
  }

  protected fetchFromService(opts: { page: number; pageSize: number }) {
    return this.householdsSvc.getPotentialDuplicates(opts);
  }

  protected getItemsFromRawGroup(raw: { households?: HouseholdDuplicateItem[] }): HouseholdDuplicateItem[] {
    return raw.households ?? [];
  }

  protected mergeInService(...args: MergeArgs) {
    return this.householdsSvc.mergeHouseholds(...args);
  }

  protected comparedRows(items: HouseholdDuplicateItem[], reason: string): ComparedRow[] {
    return [
      {
        label: 'Address',
        values: items.map((household) => this.getFullAddress(household)),
        matched: reason.includes('address'),
      },
      { label: 'Members', values: items.map((household) => this.memberNames(household)) },
      { label: 'Home phone', values: items.map((household) => household.home_phone?.trim() ?? '') },
      { label: 'Notes', values: items.map((household) => household.notes?.trim() ?? '') },
    ];
  }

  protected mergeOutcome(kept: HouseholdDuplicateItem, removed: HouseholdDuplicateItem): MergeOutcome {
    const moving = removed.persons?.length ?? 0;
    return {
      filled: filledFields(kept, removed, MERGED_FIELDS),
      remarks: [...movedPeople(moving, 'member', 'members'), 'tags and lists of both are kept'],
      differs: moving > 0,
      lost: lostTextValues(kept, removed, MERGED_FIELDS),
    };
  }

  protected getItemDisplayName(hh: HouseholdDuplicateItem): string {
    const street = [hh.street_num, hh.street1, hh.apt].filter(Boolean).join(' ');
    const city = [hh.city, hh.state].filter(Boolean).join(', ');
    return [street, city].filter(Boolean).join(' in ') || 'Household without an address';
  }

  public getFullAddress(hh: HouseholdDuplicateItem): string {
    const street = [hh.street_num, hh.street1].filter(Boolean).join(' ');
    return [street, hh.street2, hh.apt, hh.city, hh.state, hh.zip, hh.country].filter(Boolean).join(', ');
  }

  /** One name on each line; people without a name appear with their email address. */
  private memberNames(household: HouseholdDuplicateItem): string {
    return (household.persons ?? [])
      .map((p) => [p.first_name, p.last_name].filter(Boolean).join(' ') || p.email || 'Unnamed person')
      .join('\n');
  }
}
