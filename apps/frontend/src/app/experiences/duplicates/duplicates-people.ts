import { Component, inject, OnInit } from '@angular/core';
import { RouterLink } from '@angular/router';

import { type MergedContactField, planContactMerge } from '@common';
import { Icon } from '@icons/icon';
import { CanWriteDirective } from '@uxcommon/write-access';
import { PersonsService } from '@experiences/persons/services/persons-service';
import { DuplicateBulkBarComponent, DuplicatePageShellComponent, MergeSummaryComponent } from './merge-summary';
import {
  BaseDuplicateManager,
  confidenceFor,
  joinWithAnd,
  lostTextValues,
  valueOf,
  whyFlaggedFor,
  type ComparedField,
  type DuplicateGroup,
  type MergeArgs,
} from './base-duplicates-manager';
import { PcDateTimePipe } from '../../shared/pipes/pc-date-time.pipe';

interface PersonDuplicateItem {
  id: string;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  mobile: string | null;
  middle_names?: string | null;
  email2?: string | null;
  home_phone?: string | null;
  notes?: string | null;
  company_name?: string | null;
  linkedin?: string | null;
  twitter?: string | null;
  facebook?: string | null;
  instagram?: string | null;
  volunteer_status?: string | null;
  staff_status?: string | null;
  deceased_at?: string | Date | null;
  senior?: boolean | null;
  assigned_to?: string | null;
  preferred_contact?: string | null;
  household_id?: string | null;
  /**
   * Every electoral boundary the person's household falls inside, joined into one string by the
   * backend. It replaces the old single `ward` text column, because an address is normally inside a
   * riding AND a ward AND a precinct at once and one column could only ever show one of them.
   * Keyed `any_electoral_area` — everywhere in the app that key means "all boundaries, joined",
   * while `electoral_area` means the single value from the campaign's seat set.
   */
  any_electoral_area: string | null;
  tags: string[];
  created_at: string | Date;
}

/** How each address and number is named on this page. The merge moves them by `planContactMerge`. */
const CONTACT_LABELS: Record<MergedContactField, string> = {
  email: 'email',
  email2: 'secondary email',
  mobile: 'mobile',
  home_phone: 'home phone',
};

/**
 * The other fields of which the merge keeps one value. Together with the four above they are the same
 * fields as `MERGE_FILLED_FIELDS` in the backend's persons-merge.repo.ts.
 */
const MERGED_FIELDS: readonly ComparedField<keyof PersonDuplicateItem>[] = [
  { key: 'first_name', label: 'first name' },
  { key: 'middle_names', label: 'middle name' },
  { key: 'last_name', label: 'last name' },
  { key: 'company_name', label: 'company' },
  { key: 'volunteer_status', label: 'volunteer status' },
  { key: 'staff_status', label: 'staff status' },
  { key: 'deceased_at', label: 'deceased date', nameOnly: true },
  { key: 'senior', label: 'age band', nameOnly: true },
  { key: 'linkedin', label: 'LinkedIn' },
  { key: 'twitter', label: 'X' },
  { key: 'facebook', label: 'Facebook' },
  { key: 'instagram', label: 'Instagram' },
  { key: 'assigned_to', label: 'contact owner', nameOnly: true },
  { key: 'preferred_contact', label: 'preferred contact', nameOnly: true },
  { key: 'notes', label: 'notes', nameOnly: true },
];

@Component({
  selector: 'pc-people-duplicates',
  imports: [
    CanWriteDirective,
    DuplicateBulkBarComponent,
    DuplicatePageShellComponent,
    MergeSummaryComponent,
    Icon,
    RouterLink,
    PcDateTimePipe,
  ],
  templateUrl: './duplicates-people.html',
})
export class PeopleDuplicatesComponent extends BaseDuplicateManager<PersonDuplicateItem> implements OnInit {
  protected readonly recordKind = 'persons';
  private personsSvc = inject(PersonsService);

  ngOnInit() {
    void this.loadDuplicates();
  }

  protected getEntityName() {
    return 'person';
  }

  protected fetchFromService(opts: { page: number; pageSize: number }) {
    return this.personsSvc.getPotentialDuplicates(opts);
  }

  protected getItemsFromRawGroup(raw: { persons?: PersonDuplicateItem[] }) {
    return raw.persons || [];
  }

  protected mergeInService(...args: MergeArgs) {
    return this.personsSvc.mergePersons(...args);
  }

  protected lostValues(kept: PersonDuplicateItem, removed: PersonDuplicateItem): string[] {
    return [
      ...planContactMerge(kept, removed).lost.map(({ from, value }) => `${CONTACT_LABELS[from]} ${value}`),
      ...lostTextValues(kept, removed, MERGED_FIELDS),
    ];
  }

  /** Two people with two addresses: which address stays is a choice too. */
  protected override needsNoChoice(group: DuplicateGroup<PersonDuplicateItem>): boolean {
    const [first, second] = group.items;
    return super.needsNoChoice(group) && first?.household_id === second?.household_id;
  }

  /**
   * Merging two people who both hold a companion volunteer record keeps only the surviving
   * record's, which can revoke a working volunteer's access to the canvassing and delivery apps.
   * The service answers per pair, so this sentence appears only on the merges where it is true.
   */
  protected override mergeWarning(
    targetId: string,
    sourceId: string,
    names: { target: string; source: string },
  ): Promise<string | null> {
    return this.personsSvc.mergeWarning(targetId, sourceId, names);
  }

  protected getItemDisplayName(p: PersonDuplicateItem): string {
    return `${p.first_name || ''} ${p.last_name || ''}`.trim() || 'Unnamed person';
  }

  // Helper for the template
  public getDisplayNameForId(items: PersonDuplicateItem[], id?: string): string {
    if (!id) return '';
    const item = items.find((i) => i.id === id);
    return item ? this.getItemDisplayName(item) : '';
  }

  protected confidence(group: DuplicateGroup<PersonDuplicateItem>): 'high' | 'possible' {
    return confidenceFor(group.reason);
  }

  protected whyFlagged(group: DuplicateGroup<PersonDuplicateItem>): string {
    return whyFlaggedFor(group.reason);
  }

  protected rowHighlighted(group: DuplicateGroup<PersonDuplicateItem>, field: 'name' | 'email'): boolean {
    const reason = group.reason.toLowerCase();
    return field === 'email' ? reason.includes('email') : reason.includes('name');
  }

  /** Spec §9.3 result-preview line: "One record: Mia Osei · email filled in from the duplicate ·
   * tags donor + volunteer". Covers every field the merge fills in ({@link MERGED_FIELDS} and the
   * emails and numbers, by the rule the server uses), so the preview never promises more than the
   * merge does. A field the kept record already has is NOT
   * overwritten and the duplicate row is deleted, so a differing value is lost — the line names it
   * instead of claiming agreement (REVIEW5 Tier 2 item 24). */
  protected resultPreview(group: DuplicateGroup<PersonDuplicateItem>): string {
    const target = group.items.find((i) => i.id === group.selectedTargetId);
    const source = group.items.find((i) => i.id === group.selectedSourceId);
    if (!target || !source) return '';

    const name = this.getItemDisplayName(target);
    const contact = planContactMerge(target, source).moved;
    const filled = [
      ...contact.filter(({ from, to }) => from === to).map(({ to }) => CONTACT_LABELS[to]),
      ...MERGED_FIELDS.filter(({ key }) => !valueOf(target, key) && valueOf(source, key)).map(({ label }) => label),
    ];
    const moved = contact
      .filter(({ from, to }) => from !== to)
      .map(({ from, to, value }) => `${CONTACT_LABELS[from]} ${value} kept as ${CONTACT_LABELS[to]}`);
    const discarded = this.lostValues(target, source);
    // Only the server knows which household stands for "no address", so this covers both cases.
    const addressesDiffer = valueOf(target, 'household_id') !== valueOf(source, 'household_id');

    const mergedTags = Array.from(new Set([...(target.tags ?? []), ...(source.tags ?? [])]));

    const parts = [`One record: ${name}`];
    if (filled.length) parts.push(`${joinWithAnd(filled)} filled in from the duplicate`);
    if (moved.length) parts.push(joinWithAnd(moved));
    if (mergedTags.length) parts.push(`tags ${mergedTags.join(' + ')}`);
    if (addressesDiffer) parts.push('the address of the kept record stays, or the duplicate’s is used if it has none');
    if (discarded.length) {
      parts.push(`the duplicate's ${joinWithAnd(discarded)} will be deleted, not kept`);
    } else if (!filled.length && !moved.length && !addressesDiffer) {
      parts.push('both records already agreed');
    }
    if (!discarded.length) parts.push('nothing overwritten');
    return parts.join(' · ');
  }
}
