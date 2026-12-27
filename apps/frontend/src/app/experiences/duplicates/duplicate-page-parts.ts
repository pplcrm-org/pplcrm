import { LowerCasePipe } from '@angular/common';
import { PcNumberPipe } from '@uxcommon/pipes/number.pipe';
import { Component, computed, effect, inject, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Icon } from '@icons/icon';
import { BreadcrumbsService } from '@uxcommon/components/breadcrumbs/breadcrumbs.service';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { LoadingBlock } from '@uxcommon/components/loading-block/loading-block';
import { GridHeaderComponent } from '@uxcommon/components/grid-header/grid-header';

@Component({
  selector: 'pc-duplicate-page-shell',
  imports: [GridHeaderComponent, LoadFailed, LoadingBlock, EmptyState, RouterLink, Icon, LowerCasePipe, PcNumberPipe],
  templateUrl: './duplicate-page-shell.html',
})
export class DuplicatePageShellComponent {
  private readonly breadcrumbs = inject(BreadcrumbsService);

  title = input.required<string>();
  description = input.required<string>();
  entityRoute = input.required<string>();
  isLoading = input.required<boolean>();
  isEmpty = input.required<boolean>();
  /** The groups could not be read, so nothing can be said about how many are waiting. */
  loadFailed = input<boolean>(false);
  /** Off while a verdict or a merge runs: another page would take the pairs away under it. */
  pagingDisabled = input<boolean>(false);
  currentPage = input.required<number>();
  totalPages = input.required<number>();
  /** "N possible duplicates waiting · found by the nightly sweep — ... · last sweep TIME"
   * (spec §9.3) — see `BaseDuplicateManager.sweepSentence`. */
  sweepSentence = input<string | null>(null);

  next = output<void>();
  prev = output<void>();
  retry = output<void>();

  constructor() {
    // Navbar trail is the way back to the Duplicates hub — no in-body back link.
    effect(() => {
      this.breadcrumbs.setCrumbs([
        { label: 'Duplicates', route: '/duplicates' },
        { label: `Duplicate ${this.title().toLowerCase()}` },
      ]);
    });
  }
}

/** Above the pairs: select them all, and merge or dismiss the selected ones together. */
@Component({
  selector: 'pc-duplicate-bulk-bar',
  template: `
    <div class="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
      <label class="flex cursor-pointer items-center gap-2 py-1">
        <input
          type="checkbox"
          class="checkbox checkbox-sm"
          [checked]="allSelected()"
          [indeterminate]="selected() > 0 && !allSelected()"
          [disabled]="busy()"
          (change)="selectAll.emit(!allSelected())"
        />
        Select all on this page
      </label>
      <span role="status" class="tabular-nums text-base-content/70">{{ progress() }}</span>
      @if (selected() > 0) {
        <div class="ml-auto flex flex-wrap gap-2">
          <button type="button" class="btn btn-outline btn-primary btn-sm" [disabled]="busy()" (click)="dismiss.emit()">
            Not duplicates ({{ selected() }})
          </button>
          <button
            type="button"
            class="btn btn-primary btn-sm"
            [disabled]="busy() || mergeable() === 0"
            (click)="merge.emit()"
          >
            Merge selected ({{ mergeable() }})
          </button>
        </div>
        @if (leftOut(); as count) {
          <p class="w-full text-base-content/70">
            {{ count }} of your selection can only be merged one by one, because the records hold different values or
            there are more than two of them.
          </p>
        }
      }
    </div>
  `,
})
export class DuplicateBulkBarComponent {
  /** Groups on this page. */
  total = input.required<number>();
  selected = input.required<number>();
  /** How many of the selected ones can be merged without a choice. */
  mergeable = input.required<number>();
  busy = input<boolean>(false);
  /** "Merging 3 of 20", or null. */
  progress = input<string | null>(null);

  selectAll = output<boolean>();
  dismiss = output<void>();
  merge = output<void>();

  protected readonly allSelected = computed(() => this.total() > 0 && this.selected() === this.total());
  protected readonly leftOut = computed(() => this.selected() - this.mergeable());
}
