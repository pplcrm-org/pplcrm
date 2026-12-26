import { DecimalPipe } from '@angular/common';
import { Component, inject, OnInit, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { PersonsService } from '@experiences/persons/services/persons-service';
import { Icon } from '@icons/icon';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { createLoadingGate } from '@uxcommon/loading-gate';

interface DuplicateCounts {
  people: number;
  households: number;
  companies: number;
}

@Component({
  selector: 'pc-duplicate-selection',
  imports: [DecimalPipe, RouterLink, Icon, LoadFailed],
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
  /** Until the counts have arrived nothing is known, so no badge may say "Clean". */
  protected readonly status = signal<'loading' | 'loaded' | 'failed'>('loading');
  public counts = signal<DuplicateCounts>({ people: 0, households: 0, companies: 0 });

  ngOnInit(): void {
    void this.loadOnInit();
  }

  protected async loadOnInit(): Promise<void> {
    const end = this._loading.begin();
    this.status.set('loading');

    try {
      const countsRes = await this.personsSvc.getDuplicateCounts();
      this.counts.set(countsRes);
      this.status.set('loaded');
    } catch (error) {
      console.error('Failed to load duplicate counts', error);
      this.status.set('failed');
    } finally {
      end();
    }
  }
}
