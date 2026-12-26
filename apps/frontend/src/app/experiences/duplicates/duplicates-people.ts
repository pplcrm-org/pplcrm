import { Component, inject, OnInit } from '@angular/core';
import { RouterLink } from '@angular/router';

import { Icon } from '@icons/icon';
import { CanWriteDirective } from '@uxcommon/write-access';
import { PersonsService } from '@experiences/persons/services/persons-service';
import { DuplicatePageShellComponent, MergeSummaryComponent } from './merge-summary';
import { BaseDuplicateManager, confidenceFor, whyFlaggedFor, type DuplicateGroup } from './base-duplicates-manager';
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

interface ComparedField {
  key: keyof PersonDuplicateItem;
  label: string;
  /** Whether two different texts are the same value. Default: only when equal, spaces around them aside. */
  same?: (a: string, b: string) => boolean;
  /** Name the field only, without its value: a long text, or a value the page has no words for. */
  nameOnly?: boolean;
}

/**
 * The fields of which the merge keeps one value: that of the kept record, or the other one's where
 * that is blank. The same fields as `MERGE_FILLED_FIELDS` in the backend's persons-merge.repo.ts.
 */
const MERGED_FIELDS: readonly ComparedField[] = [
  { key: 'first_name', label: 'first name' },
  { key: 'middle_names', label: 'middle name' },
  { key: 'last_name', label: 'last name' },
  { key: 'email', label: 'email', same: sameEmail },
  { key: 'email2', label: 'secondary email', same: sameEmail },
  { key: 'mobile', label: 'mobile', same: samePhone },
  { key: 'home_phone', label: 'home phone', same: samePhone },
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

function sameEmail(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** Compare on digits alone so "555-0100" and "5550100" are not reported as a lost value. */
function samePhone(a: string, b: string): boolean {
  return a.replace(/\D/g, '') === b.replace(/\D/g, '');
}

/** The value as the merge sees it: a text of spaces counts as blank. */
function valueOf(item: PersonDuplicateItem, key: keyof PersonDuplicateItem): string {
  return String(item[key] ?? '').trim();
}

function joinWithAnd(items: string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

@Component({
  selector: 'pc-people-duplicates',
  imports: [CanWriteDirective, DuplicatePageShellComponent, MergeSummaryComponent, Icon, RouterLink, PcDateTimePipe],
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

  protected async mergeInService(targetId: string, sourceId: string): Promise<void> {
    await this.personsSvc.mergePersons(targetId, sourceId);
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
   * tags donor + volunteer". Covers every field the merge fills in ({@link MERGED_FIELDS}), so the
   * preview never promises more than the merge does. A field the kept record already has is NOT
   * overwritten and the duplicate row is deleted, so a differing value is lost — the line names it
   * instead of claiming agreement (REVIEW5 Tier 2 item 24). */
  protected resultPreview(group: DuplicateGroup<PersonDuplicateItem>): string {
    const target = group.items.find((i) => i.id === group.selectedTargetId);
    const source = group.items.find((i) => i.id === group.selectedSourceId);
    if (!target || !source) return '';

    const name = this.getItemDisplayName(target);
    const filled: string[] = [];
    const discarded: string[] = [];

    for (const { key, label, same, nameOnly } of MERGED_FIELDS) {
      const kept = valueOf(target, key);
      const removed = valueOf(source, key);
      if (!removed) continue;
      if (!kept) filled.push(label);
      else if (kept !== removed && !same?.(kept, removed)) discarded.push(nameOnly ? label : `${label} ${removed}`);
    }
    // Only the server knows which household stands for "no address", so this covers both cases.
    const addressesDiffer = valueOf(target, 'household_id') !== valueOf(source, 'household_id');

    const mergedTags = Array.from(new Set([...(target.tags ?? []), ...(source.tags ?? [])]));

    const parts = [`One record: ${name}`];
    if (filled.length) parts.push(`${joinWithAnd(filled)} filled in from the duplicate`);
    if (mergedTags.length) parts.push(`tags ${mergedTags.join(' + ')}`);
    if (addressesDiffer) parts.push('the address of the kept record stays, or the duplicate’s is used if it has none');
    if (discarded.length) {
      parts.push(`the duplicate's ${joinWithAnd(discarded)} will be deleted, not kept`);
    } else if (!filled.length && !addressesDiffer) {
      parts.push('both records already agreed');
    }
    if (!discarded.length) parts.push('nothing overwritten');
    return parts.join(' · ');
  }
}
