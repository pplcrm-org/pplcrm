import type { RouterOutputs } from '../../services/api/trpc-types';
import { Component, inject, OnInit } from '@angular/core';

import { Icon } from '@icons/icon';
import { CanWriteDirective } from '@uxcommon/write-access';
import { CompaniesService } from '@experiences/companies/services/companies-service';
import { BaseDuplicateManager } from './base-duplicates-manager';
import { DuplicatePageShellComponent, MergeSummaryComponent } from './merge-summary';
import { PcDateTimePipe } from '../../shared/pipes/pc-date-time.pipe';

type Group = RouterOutputs['companies']['getPotentialDuplicates']['groups'][number];
type Item = Group['companies'][number];

@Component({
  selector: 'pc-company-duplicates',
  imports: [CanWriteDirective, DuplicatePageShellComponent, MergeSummaryComponent, Icon, PcDateTimePipe],
  templateUrl: './duplicates-companies.html',
})
export class CompanyDuplicatesComponent extends BaseDuplicateManager<Item, Group> implements OnInit {
  protected readonly recordKind = 'companies';
  private companiesSvc = inject(CompaniesService);

  ngOnInit() {
    void this.loadDuplicates();
  }
  protected getEntityName() {
    return 'company';
  }
  protected fetchFromService(opts: { page: number; pageSize: number }) {
    return this.companiesSvc.getPotentialDuplicates(opts);
  }
  protected getItemsFromRawGroup(raw: Group) {
    return raw.companies || [];
  }
  protected async mergeInService(targetId: string, sourceId: string): Promise<void> {
    await this.companiesSvc.mergeCompanies(targetId, sourceId);
  }

  protected getItemDisplayName(c: Item): string {
    return c.name;
  }

  public getDisplayNameForId(items: Item[], id?: string): string {
    if (!id) return '';
    const item = items.find((i) => i.id === id);
    return item ? this.getItemDisplayName(item) : '';
  }
}
