import type { RouterOutputs } from '../../services/api/trpc-types';
import { Component, inject, OnInit } from '@angular/core';

import {
  type CustomField,
  customFieldKey,
  type MergedContactField,
  planContactMerge,
  readCustomFieldValues,
} from '@common';
import { CanWriteDirective } from '@uxcommon/write-access';
import { CustomFieldsService } from '../../services/custom-fields.service';
import { DateFormatService } from '../../shared/services/date-format.service';
import { customFieldDisplay } from '@experiences/persons/services/custom-field-display';
import { PersonsService } from '@experiences/persons/services/persons-service';
import { DuplicateGroupComponent, type ComparedRow } from './duplicate-group';
import { DuplicateBulkBarComponent, DuplicatePageShellComponent } from './duplicate-page-parts';
import { getUserErrorMessage } from '../../services/api/user-message';
import {
  BaseDuplicateManager,
  filledFields,
  lostTextValues,
  valueOf,
  type ComparedField,
  type DuplicateGroup,
  type MergeArgs,
  type MergeOutcome,
} from './base-duplicates-manager';

type Group = RouterOutputs['persons']['getPotentialDuplicates']['groups'][number];
type PersonDuplicateItem = Group['persons'][number];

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
  imports: [CanWriteDirective, DuplicateBulkBarComponent, DuplicateGroupComponent, DuplicatePageShellComponent],
  templateUrl: './duplicates-page.html',
})
export class PeopleDuplicatesComponent extends BaseDuplicateManager<PersonDuplicateItem, Group> implements OnInit {
  protected readonly recordKind = 'persons';
  protected readonly title = 'People';
  protected readonly description = 'Review and merge duplicate people records to keep your database clean.';
  private personsSvc = inject(PersonsService);
  private readonly customFields = inject(CustomFieldsService);
  private readonly dayFormat = inject(DateFormatService);

  ngOnInit() {
    void this.loadCustomFields();
    void this.loadDuplicates();
  }

  /** The comparison and the warning about lost values take the fields in as soon as they are known. */
  private async loadCustomFields(): Promise<void> {
    try {
      await this.customFields.load();
    } catch (err) {
      this.alertSvc.showError(
        getUserErrorMessage(err, 'We couldn’t load your custom fields, so this page does not compare them.'),
      );
    }
  }

  private customText(field: CustomField, person: PersonDuplicateItem): string {
    return customFieldDisplay(field, readCustomFieldValues(person.custom_fields)[field.id], this.dayFormat);
  }

  /** The custom field values of a person, under the names the comparison uses. */
  private customTexts(person: PersonDuplicateItem): Record<string, string> {
    return Object.fromEntries(
      this.customFields.fields().map((field) => [customFieldKey(field.id), this.customText(field, person)]),
    );
  }

  protected getEntityName() {
    return 'person';
  }

  protected fetchFromService(opts: { page: number; pageSize: number }) {
    return this.personsSvc.getPotentialDuplicates(opts);
  }

  protected getItemsFromRawGroup(raw: Group) {
    return raw.persons || [];
  }

  protected mergeInService(...args: MergeArgs) {
    return this.personsSvc.mergePersons(...args);
  }

  protected comparedRows(items: PersonDuplicateItem[], reason: string): ComparedRow[] {
    const row = (label: string, value: (p: PersonDuplicateItem) => string | null | undefined, matched = false) => ({
      label,
      values: items.map((item) => value(item)?.trim() ?? ''),
      matched,
    });
    return [
      row('Name', (p) => this.getItemDisplayName(p), reason.includes('name')),
      row('Email', (p) => p.email, reason.includes('email')),
      row('Secondary email', (p) => p.email2),
      row('Mobile', (p) => p.mobile),
      row('Home phone', (p) => p.home_phone),
      row('Company', (p) => p.company_name),
      row('Notes', (p) => p.notes),
      // Every boundary each address falls inside, not one ward column. Two people in the same ward but
      // different ridings are not obviously the same person, so showing all of them is what helps decide.
      row('Electoral boundaries', (p) => p.any_electoral_area),
      row('Tags', (p) => p.tags.join(', ')),
      ...this.customFields
        .fields()
        .map((field) => row(field.name, (p) => this.customText(field, p)))
        .filter(({ values }) => values.some((value) => value !== '')),
    ];
  }

  /**
   * Covers every field the merge fills in ({@link MERGED_FIELDS}, and the emails and numbers by the rule the
   * server uses). A field the kept record already has is not overwritten and the duplicate is deleted, so a
   * value that differs is lost.
   */
  protected mergeOutcome(kept: PersonDuplicateItem, removed: PersonDuplicateItem): MergeOutcome {
    const contact = planContactMerge(kept, removed);
    const customFields = this.customFields
      .fields()
      .map((field) => ({ key: customFieldKey(field.id), label: field.name }));
    const custom = [this.customTexts(kept), this.customTexts(removed), customFields] as const;
    const tags = [...new Set([...(kept.tags ?? []), ...(removed.tags ?? [])])];
    // Only the server knows which household stands for "no address", so this covers both cases.
    const addressesDiffer = valueOf(kept, 'household_id') !== valueOf(removed, 'household_id');
    return {
      filled: [
        ...contact.moved.filter(({ from, to }) => from === to).map(({ to }) => CONTACT_LABELS[to]),
        ...filledFields(kept, removed, MERGED_FIELDS),
        ...filledFields(...custom),
      ],
      moved: contact.moved
        .filter(({ from, to }) => from !== to)
        .map(({ from, to, value }) => `${CONTACT_LABELS[from]} ${value} kept as ${CONTACT_LABELS[to]}`),
      remarks: [
        ...(tags.length ? [`tags ${tags.join(' + ')}`] : []),
        ...(addressesDiffer ? ['the address of the kept record stays, or the duplicate’s is used if it has none'] : []),
      ],
      differs: addressesDiffer,
      lost: [
        ...contact.lost.map(({ from, value }) => `${CONTACT_LABELS[from]} ${value}`),
        ...lostTextValues(kept, removed, MERGED_FIELDS),
        ...lostTextValues(...custom),
      ],
    };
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
}
