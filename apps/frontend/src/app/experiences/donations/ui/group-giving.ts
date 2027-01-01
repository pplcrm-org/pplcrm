import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { PcDatePipe } from '../../../shared/pipes/pc-date.pipe';

import { DonationsService } from '../../../services/api/donations-service';
import type { RouterOutputs } from '../../../services/api/trpc-types';
import { WorkspaceCurrencyService } from '../../../shared/services/currency.service';
import { countOf } from '@uxcommon/number-text';

type GroupGivingData = RouterOutputs['donations']['getGroupGiving'];

/**
 * What the people of one household or one company gave together. Draws nothing when nobody there has
 * given, so a page about non-donors does not carry an empty box.
 */
@Component({
  selector: 'pc-group-giving',
  imports: [LoadFailed, PcDatePipe],
  template: `
    @if (failed()) {
      <section class="pc-part">
        <h2 class="text-sm font-semibold text-base-content">Giving</h2>
        <pc-load-failed [compact]="true" message="We couldn’t load the gifts." (retry)="reload()" />
      </section>
    } @else if (hasGiving() && giving(); as g) {
      <section class="pc-part" data-testid="group-giving">
        <h2 class="text-sm font-semibold text-base-content">Giving</h2>
        @if (g.giftCount > 0) {
          <p class="mt-2 text-lg font-semibold tabular-nums">{{ total() }}</p>
          <p class="text-xs text-base-content/70">{{ gifts() }}</p>
          <p class="text-xs text-base-content/70">Last gift {{ g.lastGiftAt | pcDate: 'compact' }}</p>
        }
        @if (g.monthlyDonorCount > 0) {
          <p class="mt-1 text-xs text-base-content/70">{{ monthly() }}</p>
        }
      </section>
    }
  `,
})
export class GroupGiving {
  public readonly householdId = input<string>();
  public readonly companyId = input<string>();

  private readonly donationsSvc = inject(DonationsService);
  private readonly money = inject(WorkspaceCurrencyService);

  protected readonly giving = signal<GroupGivingData | null>(null);
  protected readonly failed = signal(false);
  protected readonly hasGiving = computed(() => {
    const giving = this.giving();
    return giving !== null && (giving.giftCount > 0 || giving.monthlyDonorCount > 0);
  });
  protected readonly total = computed(() => this.money.formatTotals(this.giving()?.totals ?? []));
  protected readonly gifts = computed(() => {
    const giving = this.giving();
    if (!giving) return '';
    return `${countOf(giving.giftCount, 'gift')} from ${countOf(giving.donorCount, 'person', 'people')}`;
  });
  protected readonly monthly = computed(() => countOf(this.giving()?.monthlyDonorCount ?? 0, 'monthly donor'));

  constructor() {
    // The page is reused for the next record, so the gifts of the previous one are removed at once.
    effect(() => {
      this.householdId();
      this.companyId();
      untracked(() => {
        this.giving.set(null);
        this.reload();
      });
    });
  }

  protected reload(): void {
    void this.load();
  }

  private async load(): Promise<void> {
    const household_id = this.householdId();
    const company_id = this.companyId();
    const group = household_id ? { household_id } : company_id ? { company_id } : null;
    if (!group) return;
    const isCurrent = (): boolean => this.householdId() === household_id && this.companyId() === company_id;
    this.failed.set(false);
    try {
      const giving = await this.donationsSvc.getGroupGiving(group);
      if (isCurrent()) this.giving.set(giving);
    } catch {
      if (isCurrent()) this.failed.set(true);
    }
  }
}
