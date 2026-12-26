import { LowerCasePipe } from '@angular/common';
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
  imports: [GridHeaderComponent, LoadFailed, LoadingBlock, EmptyState, RouterLink, Icon, LowerCasePipe],
  templateUrl: './merge-summary.html',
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
  totalGroups = input.required<number>();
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

@Component({
  selector: 'pc-merge-summary',
  imports: [Icon],
  template: `
    <div class="flex h-full flex-col justify-between rounded-xl bg-base-200/60">
      <div class="card-body p-5">
        <h4 class="font-bold text-base-content mb-2 flex items-center gap-2">
          <pc-icon name="information-circle" class="text-warning" [size]="5"></pc-icon>
          Merge summary
        </h4>

        <div class="space-y-3 text-sm flex-1">
          @if (!hasSelections()) {
            <div i18n class="text-base-content/65 py-4 text-center text-xs">
              Select which record to Keep and which to Merge.
            </div>
          } @else {
            <div class="space-y-3">
              <div class="alert alert-info py-2 text-2xs leading-relaxed">
                <span>{{ mergeDescription() }}</span>
              </div>
              @if (lost()) {
                <p class="text-xs text-warning">{{ lost() }}</p>
              }
              <div class="text-xs space-y-1.5 bg-base-100 p-2.5 rounded-lg border border-base-300">
                <div i18n class="font-semibold text-base-content/70">Merge Actions:</div>
                <div class="flex justify-between text-success gap-2">
                  <span i18n class="flex-shrink-0">Keep Primary:</span>
                  <span class="font-bold truncate text-right flex-1" [title]="targetName()">{{ targetName() }}</span>
                </div>
                <div class="flex justify-between text-error gap-2">
                  <span i18n class="flex-shrink-0">Remove Duplicate:</span>
                  <span class="font-bold truncate text-right flex-1" [title]="sourceName()">{{ sourceName() }}</span>
                </div>
              </div>
            </div>
          }
        </div>

        <div class="card-actions mt-4 pt-3 border-t border-base-300">
          <button
            class="btn btn-primary btn-sm w-full gap-2"
            [disabled]="!hasSelections() || busy()"
            (click)="merge.emit()"
          >
            <pc-icon name="merge" [size]="4"></pc-icon> Merge records
          </button>
        </div>
      </div>
    </div>
  `,
})
export class MergeSummaryComponent {
  hasSelections = input.required<boolean>();
  targetName = input<string>('');
  sourceName = input<string>('');
  mergeDescription = input.required<string>();
  /** The values that the merge deletes for good, as a sentence; '' when there are none. */
  lost = input<string>('');
  busy = input<boolean>(false);
  merge = output<void>();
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
