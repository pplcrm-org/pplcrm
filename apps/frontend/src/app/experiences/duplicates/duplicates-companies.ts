import { Component, inject, OnInit } from '@angular/core';

import { Icon } from '@icons/icon';
import { CanWriteDirective } from '@uxcommon/write-access';
import { CompaniesService } from '@experiences/companies/services/companies-service';
import { sameEmail, samePhone } from '@common';
import { BaseDuplicateManager, lostTextValues, type MergeArgs } from './base-duplicates-manager';
import { DuplicateBulkBarComponent, DuplicatePageShellComponent, MergeSummaryComponent } from './merge-summary';
import { PcDateTimePipe } from '../../shared/pipes/pc-date-time.pipe';

@Component({
  selector: 'pc-company-duplicates',
  imports: [
    CanWriteDirective,
    DuplicateBulkBarComponent,
    DuplicatePageShellComponent,
    MergeSummaryComponent,
    Icon,
    PcDateTimePipe,
  ],
  templateUrl: './duplicates-companies.html',
})
export class CompanyDuplicatesComponent extends BaseDuplicateManager<any> implements OnInit {
  protected readonly recordKind = 'companies';
  private companiesSvc = inject(CompaniesService);

  ngOnInit() {
    void this.loadDuplicates();
  }
  protected getEntityName() {
    return 'company';
  }
  protected fetchFromService(opts: any) {
    return this.companiesSvc.getPotentialDuplicates(opts);
  }
  protected getItemsFromRawGroup(raw: any) {
    return raw.companies || [];
  }
  protected mergeInService(...args: MergeArgs) {
    return this.companiesSvc.mergeCompanies(...args);
  }

  /** The table has one field for each of these, so a different value cannot be kept. */
  protected lostValues(kept: any, removed: any): string[] {
    return lostTextValues(kept, removed, [
      { key: 'website', label: 'website' },
      { key: 'email', label: 'email', same: sameEmail },
      { key: 'phone', label: 'phone', same: samePhone },
      { key: 'industry', label: 'industry' },
      { key: 'description', label: 'description', nameOnly: true },
      { key: 'notes', label: 'notes', nameOnly: true },
    ]);
  }

  protected getItemDisplayName(c: any): string {
    return c.name;
  }

  public getDisplayNameForId(items: any[], id?: string): string {
    if (!id) return '';
    const item = items.find((i) => i.id === id);
    return item ? this.getItemDisplayName(item) : '';
  }
}
