import { Component, effect, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';

import { BreadcrumbsService } from '@uxcommon/components/breadcrumbs/breadcrumbs.service';

import { OrgModeService } from '../../../services/org-mode.service';
import type { TurfDetail } from '../services/canvassing-service';
import { TurfWalkSheet } from './turf-walk-sheet';

/** The printable walk sheet of one turf, with the button that prints it. */
@Component({
  selector: 'pc-turf-print-page',
  imports: [RouterLink, TurfWalkSheet],
  template: `
    <div class="mx-auto flex w-full max-w-5xl flex-col gap-4 p-4 sm:p-6">
      <!-- Screen only: everything here is navigation or an action, and neither belongs on paper. -->
      <div class="pc-no-print flex flex-wrap items-center justify-between gap-2">
        <h1 class="text-xl font-semibold tracking-tight">Print walk map</h1>
        <div class="flex items-center gap-2">
          <a class="btn btn-outline btn-accent btn-sm" [routerLink]="['/canvassing', id()]">Back to turf</a>
          <button type="button" class="btn btn-primary btn-sm" [disabled]="!ready()" (click)="print()">Print</button>
        </div>
      </div>
      <pc-turf-walk-sheet [id]="id()" (turfLoaded)="turf.set($event)" (settled)="ready.set(true)" />
    </div>
  `,
})
export class TurfPrintPage {
  public readonly id = input.required<string>();

  protected readonly turf = signal<TurfDetail | null>(null);
  protected readonly ready = signal(false);

  private readonly breadcrumbs = inject(BreadcrumbsService);
  private readonly orgMode = inject(OrgModeService);

  constructor() {
    effect(() => {
      const turf = this.turf();
      if (!turf) return;
      this.breadcrumbs.setCrumbs([
        { label: this.orgMode.term('nav.canvassing'), route: '/canvassing' },
        { label: turf.name, route: `/canvassing/${turf.id}` },
        { label: 'Print walk map' },
      ]);
    });
  }

  protected print(): void {
    window.print();
  }
}
