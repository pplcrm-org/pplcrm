import { formatNumber } from '@uxcommon/number-text';
import { Component, inject, OnInit } from '@angular/core';
import { sameEmail, samePhone } from '@common';
import { CompaniesService } from '@experiences/companies/services/companies-service';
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

interface CompanyDuplicateItem {
  id: string;
  name?: Text;
  website?: Text;
  email?: Text;
  phone?: Text;
  industry?: Text;
  description?: Text;
  notes?: Text;
  created_at: string | Date;
  persons?: { id: string }[];
}

/** The table has one field for each of these, so a different value cannot be kept. */
const MERGED_FIELDS: readonly ComparedField<keyof CompanyDuplicateItem>[] = [
  { key: 'website', label: 'website' },
  { key: 'email', label: 'email', same: sameEmail },
  { key: 'phone', label: 'phone', same: samePhone },
  { key: 'industry', label: 'industry' },
  { key: 'description', label: 'description', nameOnly: true },
  { key: 'notes', label: 'notes', nameOnly: true },
];

@Component({
  selector: 'pc-company-duplicates',
  imports: [CanWriteDirective, DuplicateBulkBarComponent, DuplicateGroupComponent, DuplicatePageShellComponent],
  templateUrl: './duplicates-page.html',
})
export class CompanyDuplicatesComponent extends BaseDuplicateManager<CompanyDuplicateItem> implements OnInit {
  protected readonly recordKind = 'companies';
  protected readonly title = 'Companies';
  protected readonly description = 'Review and merge duplicate company records sharing the same name.';
  private readonly companiesSvc = inject(CompaniesService);

  ngOnInit(): void {
    void this.loadDuplicates();
  }

  protected getEntityName(): string {
    return 'company';
  }

  protected fetchFromService(opts: { page: number; pageSize: number }) {
    return this.companiesSvc.getPotentialDuplicates(opts);
  }

  protected getItemsFromRawGroup(raw: { companies?: CompanyDuplicateItem[] }): CompanyDuplicateItem[] {
    return raw.companies ?? [];
  }

  protected mergeInService(...args: MergeArgs) {
    return this.companiesSvc.mergeCompanies(...args);
  }

  protected comparedRows(items: CompanyDuplicateItem[], reason: string): ComparedRow[] {
    const row = (label: string, value: (company: CompanyDuplicateItem) => Text, matched = false): ComparedRow => ({
      label,
      values: items.map((company) => value(company)?.trim() ?? ''),
      matched,
    });
    return [
      row('Name', (c) => c.name, reason.includes('name')),
      row('Website', (c) => c.website),
      row('Email', (c) => c.email),
      row('Phone', (c) => c.phone),
      row('Industry', (c) => c.industry),
      row('Description', (c) => c.description),
      row('Notes', (c) => c.notes),
      row('People', (c) => (c.persons?.length ? formatNumber(c.persons.length) : 'None')),
    ];
  }

  protected mergeOutcome(kept: CompanyDuplicateItem, removed: CompanyDuplicateItem): MergeOutcome {
    const moving = removed.persons?.length ?? 0;
    return {
      filled: filledFields(kept, removed, MERGED_FIELDS),
      remarks: movedPeople(moving, 'person', 'people'),
      differs: moving > 0,
      lost: lostTextValues(kept, removed, MERGED_FIELDS),
    };
  }

  protected getItemDisplayName(company: CompanyDuplicateItem): string {
    return company.name?.trim() || 'Unnamed company';
  }
}
