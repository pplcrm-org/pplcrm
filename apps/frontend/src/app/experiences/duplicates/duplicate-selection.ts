import { Component, inject, OnInit, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { PersonsService } from '@experiences/persons/services/persons-service';
import { Icon } from '@icons/icon';
import type { PcIconNameType } from '@icons/icons.index';
import { GridHeaderComponent } from '@uxcommon/components/grid-header/grid-header';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { StatusBadge } from '@uxcommon/components/status-badge/status-badge';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { PcNumberPipe } from '@uxcommon/pipes/number.pipe';

interface DuplicateCounts {
  people: number;
  households: number;
  companies: number;
}

const KINDS: readonly { route: keyof DuplicateCounts; label: string; icon: PcIconNameType; hint: string }[] = [
  {
    route: 'people',
    label: 'People',
    icon: 'identification',
    hint: 'People with the same email address, or with the same name at the same address.',
  },
  { route: 'households', label: 'Households', icon: 'house-modern', hint: 'Households at the same address.' },
  { route: 'companies', label: 'Companies', icon: 'briefcase', hint: 'Companies with the same name.' },
];

@Component({
  selector: 'pc-duplicate-selection',
  imports: [GridHeaderComponent, Icon, LoadFailed, PcNumberPipe, RouterLink, StatusBadge],
  templateUrl: './duplicate-selection.html',
  styles: [
    `
      :host {
        display: block;
        min-height: 100%;
      }
    `,
  ],
})
export class DuplicateSelectionComponent implements OnInit {
  private personsSvc = inject(PersonsService);

  private readonly _loading = createLoadingGate();
  public readonly isLoading = this._loading.visible;
  /** Until the counts have arrived nothing is known, so no badge may say "None waiting". */
  protected readonly status = signal<'loading' | 'loaded' | 'failed'>('loading');
  public counts = signal<DuplicateCounts>({ people: 0, households: 0, companies: 0 });

  protected readonly kinds = KINDS;

  ngOnInit(): void {
    void this.loadOnInit();
  }

  protected async loadOnInit(): Promise<void> {
    using _ = this._loading.begin();
    this.status.set('loading');

    try {
      const countsRes = await this.personsSvc.getDuplicateCounts();
      this.counts.set(countsRes);
      this.status.set('loaded');
    } catch (error) {
      console.error('Failed to load duplicate counts', error);
      this.status.set('failed');
    }
  }
}
