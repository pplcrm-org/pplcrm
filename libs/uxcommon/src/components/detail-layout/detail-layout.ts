import { Component, computed, effect, input, output, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Icon } from '@icons/icon';
import { PcIconNameType } from '@icons/icons.index';
import type { loadingGate } from '../../loading-gate';
import { PcBreadcrumb } from '../breadcrumbs/breadcrumbs';
import { DetailHeader } from '../detail-header/detail-header';
import { EmptyState } from '../empty-state/empty-state';
import type { AvatarStatus } from '../user-avatar/user-avatar';
import { LoadFailed } from '../load-failed/load-failed';

/**
 * Outer frame for every record view. It owns the page chrome AND the whole
 * loading/error/not-found decision — a page passes the record and its loading gate,
 * never a hand-derived boolean.
 *
 * Body states, in the order they are evaluated:
 *
 * | Situation                                   | What the body shows            |
 * | ------------------------------------------- | ------------------------------ |
 * | first load, past the delay                  | skeleton, held to the gate min |
 * | the page set its own `error`                | error alert                    |
 * | the load failed (`gate.fail()`)             | "couldn't load" + Try again    |
 * | first load, still under the gate's delay    | nothing (page chrome only)     |
 * | load finished and returned nothing          | "not found" + way back         |
 * | refetch/next record with a record on screen | that record, dimmed            |
 * | otherwise                                   | the projected body             |
 *
 * The timings come from `createLoadingGate` (300ms before an indicator appears, held
 * 300ms once shown) and are deliberately NOT re-derived here. Industry practice: under
 * ~300ms show no indicator at all (GitHub Primer, NN/g both put the "show nothing"
 * ceiling at ~1s; Vue's async-component default delay is 200ms), and for a whole content
 * area the indicator is a skeleton rather than a spinner.
 *
 * Keeping the previous record on screen while the next one loads (rather than blanking to
 * a skeleton) matches React's transition behaviour and TanStack Query's
 * `keepPreviousData`, both of which hold stale content and dim it instead of unmounting it.
 *
 * So for a while the address names one record and the screen shows another. A page must therefore
 * act on the record it has loaded, never on its `id()` input, and must read that record's id before
 * it asks a question. If the next record cannot be loaded, the page sets its record to null: the
 * previous one must not stay under the next one's address.
 */
@Component({
  selector: 'pc-detail-layout',
  imports: [Icon, DetailHeader, EmptyState, LoadFailed, RouterLink],
  host: {
    '(document:keydown)': 'handleKeydown($event)',
  },
  template: `
    <div class="flex min-h-full flex-col p-4 sm:p-6">
      <div class="flex w-full max-w-7xl flex-col gap-6">
        <!-- Header -->
        <pc-detail-header
          [title]="title()"
          [subtitle]="subtitle()"
          [crumbs]="crumbs()"
          [eyebrow]="eyebrow()"
          [statusChip]="statusChip()"
          [icon]="icon()"
          [iconSize]="iconSize()"
          [avatarName]="hasRecord() ? avatarName() : null"
          [avatarStatus]="avatarStatus()"
          [avatarText]="shownAvatarText()"
          [isLoading]="false"
          [disabled]="disabled() || busy()"
          [showActions]="showActions()"
          [hideActions]="!hasRecord()"
          [showDelete]="showDelete()"
          [showCancel]="showCancel()"
          [deleteText]="deleteText()"
          [btn1Text]="btn1Text()"
          [btn1Icon]="btn1Icon()"
          buttonsToShow="two"
          [positionLabel]="positionLabel()"
          [hasPrev]="hasPrev()"
          [hasNext]="hasNext()"
          [prevLabel]="prevLabel()"
          [nextLabel]="nextLabel()"
          (save)="save.emit($event)"
          (delete)="delete.emit()"
          (prevRecord)="prevRecord.emit()"
          (nextRecord)="nextRecord.emit()"
        >
          <ng-content select="[pc-title-suffix]" pc-title-suffix></ng-content>
          <ng-content select="[pc-actions-prefix]" pc-actions-prefix></ng-content>
          <ng-content select="[pc-actions-suffix]" pc-actions-suffix></ng-content>
          <ng-content select="[pc-overflow-extra]" pc-overflow-extra></ng-content>
        </pc-detail-header>

        <!-- Body/Content Area -->
        @if (showSkeleton()) {
          <!-- First load past the gate's delay. Mirrors the shared record-page body:
               a two-column main area beside a one-column sidebar. -->
          <div role="status" class="grid grid-cols-1 gap-6 lg:grid-cols-3">
            <span class="sr-only">Loading</span>
            <div class="flex flex-col gap-6 lg:col-span-2" aria-hidden="true">
              <div class="skeleton h-44 w-full"></div>
              <div class="skeleton h-64 w-full"></div>
            </div>
            <div class="flex flex-col gap-6" aria-hidden="true">
              <div class="skeleton h-72 w-full"></div>
              <div class="skeleton h-40 w-full"></div>
            </div>
          </div>
        } @else if (error()) {
          <div class="alert alert-error border-error/20 flex items-center gap-3">
            <pc-icon name="exclamation-triangle" [size]="6"></pc-icon>
            <span>{{ error() }}</span>
          </div>
        } @else if (gate().failed() && !hasRecord()) {
          <pc-load-failed
            [message]="loadFailedText()"
            [reason]="gate().failedReason()"
            [busy]="gate().active()"
            (retry)="retry.emit()"
          />
        } @else if (!settled()) {
          <!-- First load inside the gate's delay: show nothing rather than an indicator
               that would be replaced before it can be read. -->
        } @else if (!hasRecord()) {
          <pc-empty-state icon="magnifying-glass" [title]="notFoundTitle()" [hint]="notFoundText()">
            @if (parentCrumb(); as parent) {
              <a class="btn btn-primary btn-sm" [routerLink]="parent.route">Back to {{ parent.label }}</a>
            }
          </pc-empty-state>
        } @else {
          <!-- Main Content Slot. Dimmed while a refetch is in flight so the record on
               screen is visibly stale rather than silently so. -->
          <div class="flex flex-col gap-6 transition-opacity" [class.opacity-60]="busy()">
            <ng-content></ng-content>
          </div>
        }
      </div>
    </div>
  `,
})
export class DetailLayout {
  public title = input.required<string>();
  public subtitle = input<string | null | undefined>();
  public crumbs = input<PcBreadcrumb[]>([]);
  public eyebrow = input<string>('');
  /** Optional success-tinted status chip beside the title (§3). */
  public statusChip = input<string | null>(null);
  public icon = input<PcIconNameType | null | undefined>();
  public iconSize = input<number>(6);
  /** For a record that is a person: their name, which draws their coloured circle left of the title. */
  public avatarName = input<string | null>(null);
  /** The badge on that circle, from `avatarStatusOf(person)`. */
  public avatarStatus = input<AvatarStatus | null>(null);
  /** Optional initials for a circular avatar left of the title (forwarded to the header). */
  public avatarText = input<string | null>(null);
  /**
   * The page's `createLoadingGate()`. The layout reads the gate directly — pass the gate
   * itself, never `gate.visible()` or an expression like `visible() && !record()`. That
   * expression cancels the gate's minimum-display timer and reintroduces the flash the
   * timer exists to prevent.
   */
  public gate = input.required<loadingGate>();
  public error = input<string | null | undefined>();
  /** Strictly "is a record on screen right now" — no loading state mixed in. */
  public hasRecord = input<boolean>(true);
  public notFoundTitle = input<string>("We couldn't open this record");
  public notFoundText = input<string>('It may have been deleted or merged, or the link may be wrong.');

  /** Shown with Try again when the page called `gate.fail()`; the page handles `(retry)`. */
  public loadFailedText = input<string>('We couldn’t load this page.');

  public showActions = input<boolean>(true);
  public showDelete = input<boolean>(false);
  /** A read/detail view has no edit to cancel — the header action is a navigation
   * "Edit". Off by default; edit forms use pc-detail-header directly and keep it. */
  public showCancel = input<boolean>(false);
  public deleteText = input<string>('Delete');
  public btn1Text = input<string>('Edit');
  public btn1Icon = input<PcIconNameType>('pencil-square');
  public disabled = input<boolean>(false);

  /**
   * Optional "N of M filtered" pager; also drives J/K keyboard navigation while this page is open
   * and no dialog is.
   */
  public positionLabel = input<string | null>(null);
  public hasPrev = input<boolean>(false);
  public hasNext = input<boolean>(false);
  public prevLabel = input<string>('Previous record');
  public nextLabel = input<string>('Next record');

  public readonly save = output<() => boolean>();
  public readonly delete = output<void>();
  public readonly retry = output<void>();
  public readonly prevRecord = output<void>();
  public readonly nextRecord = output<void>();

  /** Delayed + minimum-held indicator flag straight from the gate. */
  protected readonly busy = computed(() => this.gate().visible());
  /** True once a load has completed at least once, ungated by any timer. */
  protected readonly settled = computed(() => this.gate().loaded());

  /** Initials of a record that has not been read are unknown: the circle stays, empty, so the title does not move. */
  protected readonly shownAvatarText = computed(() => {
    if (this.hasRecord()) return this.avatarText();
    return this.avatarText() === null && this.avatarName() === null ? null : ' ';
  });
  /** The list this record belongs to: the way out when the record cannot be opened. */
  protected readonly parentCrumb = computed(() => this.crumbs().find((crumb) => crumb.route != null) ?? null);

  /**
   * Latched when the indicator turns on with nothing on screen to keep. It stays latched
   * for as long as the gate holds the indicator, so a record arriving mid-hold does not
   * swap the skeleton out after a few frames — that swap IS the flash.
   */
  private readonly skeletonLatch = signal(false);
  protected readonly showSkeleton = computed(() => this.skeletonLatch());

  constructor() {
    effect(() => {
      const busy = this.busy();
      // hasRecord is read untracked: only a change in `busy` may arm or clear the latch.
      if (!busy) this.skeletonLatch.set(false);
      else if (!untracked(() => this.hasRecord())) this.skeletonLatch.set(true);
    });
  }

  protected handleKeydown(event: KeyboardEvent): void {
    if (!this.positionLabel()) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (isEditableTarget(event.target)) return;
    // An open dialog asks about the record on screen, so the page must stay on that record.
    if (document.querySelector('dialog[open]')) return;

    const key = event.key.toLowerCase();
    if (key === 'j' && this.hasNext()) {
      event.preventDefault();
      this.nextRecord.emit();
    } else if (key === 'k' && this.hasPrev()) {
      event.preventDefault();
      this.prevRecord.emit();
    }
  }
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.tagName === 'INPUT' ||
    target.tagName === 'TEXTAREA' ||
    target.tagName === 'SELECT' ||
    target.isContentEditable
  );
}
