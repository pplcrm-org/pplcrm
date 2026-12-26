import { Component, computed, effect, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';

import { BreadcrumbsService } from '@uxcommon/components/breadcrumbs/breadcrumbs.service';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';

import { countOf } from '@uxcommon/number-text';

import { OrgModeService } from '../../../services/org-mode.service';
import { TurfWalkSheet } from './turf-walk-sheet';

/** Turf ids as the address carries them: "12,15,18". Anything that is not an id is dropped. */
function turfIds(raw: string | undefined): string[] {
  return [...new Set((raw ?? '').split(','))].filter((id) => /^\d+$/.test(id));
}

/**
 * The walk sheets of several turfs as one document, each starting on a new page.
 *
 * The sheets are read one after another. Each one asks for its doors, its join code and its map
 * image, and asking for all of them together would send dozens of requests at once.
 */
@Component({
  selector: 'pc-turfs-print-page',
  imports: [EmptyState, RouterLink, TurfWalkSheet],
  styles: [
    `
      @media print {
        .pc-next-sheet {
          break-before: page;
        }
      }
    `,
  ],
  template: `
    <div class="mx-auto flex w-full max-w-5xl flex-col gap-4 p-4 sm:p-6">
      @if (ids().length > 0) {
        <div class="pc-no-print flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 class="text-xl font-semibold tracking-tight">Print walk sheets</h1>
            <p class="text-xs text-base-content/65" role="status">{{ progress() }}</p>
          </div>
          <button type="button" class="btn btn-primary btn-sm" [disabled]="!ready()" (click)="print()">
            Print {{ countOf(ids().length, 'walk sheet') }}
          </button>
        </div>
        @for (id of shown(); track id; let i = $index) {
          <div [class.pc-next-sheet]="i > 0">
            <pc-turf-walk-sheet [id]="id" (settled)="onSettled(i)" />
          </div>
        }
      } @else {
        <pc-empty-state icon="map-pin" title="No turfs to print" hint="Choose the turfs on the Canvassing page first.">
          <a class="btn btn-primary btn-sm" routerLink="/canvassing">Open Canvassing</a>
        </pc-empty-state>
      }
    </div>
  `,
})
export class TurfsPrintPage {
  /** The `turfs` parameter of the address. */
  public readonly turfs = input<string>();

  protected readonly countOf = countOf;
  protected readonly ids = computed(() => turfIds(this.turfs()));
  private readonly settled = signal(0);
  protected readonly ready = computed(() => this.settled() >= this.ids().length);
  /** The sheets already read, and the one being read now. */
  protected readonly shown = computed(() => this.ids().slice(0, this.settled() + 1));
  protected readonly progress = computed(() =>
    this.ready() ? 'Each turf starts on a new page.' : `Preparing sheet ${this.settled() + 1} of ${this.ids().length}…`,
  );

  constructor() {
    const breadcrumbs = inject(BreadcrumbsService);
    const orgMode = inject(OrgModeService);
    effect(() => {
      breadcrumbs.setCrumbs([
        { label: orgMode.term('nav.canvassing'), route: '/canvassing' },
        { label: 'Print walk sheets' },
      ]);
    });
  }

  protected onSettled(index: number): void {
    this.settled.update((n) => Math.max(n, index + 1));
  }

  protected print(): void {
    window.print();
  }
}
