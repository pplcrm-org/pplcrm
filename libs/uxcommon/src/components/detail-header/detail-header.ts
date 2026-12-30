import { NgTemplateOutlet } from '@angular/common';
import { Component, DestroyRef, computed, effect, inject, input, output, signal } from '@angular/core';
import { Icon } from '@icons/icon';
import { PcIconNameType } from '@icons/icons.index';

import { PcBreadcrumb } from '../breadcrumbs/breadcrumbs';
import { BreadcrumbsService } from '../breadcrumbs/breadcrumbs.service';
import { FormActions, type SignalFormRoot } from '../form-actions/form-actions';
import { Menu, MenuTrigger } from '../../directives/menu.directive';
import { type AvatarStatus, UserAvatarComponent } from '../user-avatar/user-avatar';
import { CAN_WRITE } from '../../write-access';

/** Below Tailwind `sm` (640px) the header stacks and has no room for inline action buttons. */
const MOBILE_ACTIONS_QUERY = '(max-width: 639.98px)';

@Component({
  selector: 'pc-detail-header',
  imports: [Icon, FormActions, Menu, MenuTrigger, NgTemplateOutlet, UserAvatarComponent],
  // Block, so the vertical spacing a page puts between its sections also applies to this one.
  host: { class: 'block' },
  template: `
    <div class="flex flex-col gap-2">
      <div class="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div class="flex min-w-0 items-center gap-3">
          @if (avatarName() !== null) {
            <pc-user-avatar [name]="avatarName() ?? ''" [status]="avatarStatus()" [size]="12" [besideName]="true" />
          } @else if (avatarText()) {
            <span
              class="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-primary/10 text-sm font-bold text-primary"
              aria-hidden="true"
              >{{ avatarText() }}</span
            >
          } @else if (icon()) {
            <pc-icon [name]="icon()!" class="text-primary" [size]="iconSize()"></pc-icon>
          }
          <div class="min-w-0">
            @if (eyebrow() && eyebrow() !== title()) {
              <!-- On a wide screen the trail in the top bar already says what kind of record this is. -->
              <p class="pc-eyebrow" [class.sm:sr-only]="crumbs().length > 0">{{ eyebrow() }}</p>
            }
            <!-- On a phone the title takes the lines it needs and the badges go under it. -->
            <div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 sm:flex-nowrap">
              <h1 class="min-w-0 break-words text-xl sm:truncate font-semibold tracking-tight">{{ title() }}</h1>
              @if (statusChip()) {
                <span
                  class="shrink-0 rounded-md bg-success/15 px-2 py-0.5 text-xs font-medium text-success whitespace-nowrap"
                  >{{ statusChip() }}</span
                >
              }
              <!-- Tone-colored badges the fixed success statusChip can't express (e.g. pc-status-badge) -->
              <ng-content select="[pc-title-suffix]"></ng-content>
            </div>
            @if (dirtyFieldCount() > 0) {
              <p class="mt-0.5 flex items-center gap-1.5 text-sm text-warning">
                <span class="status status-warning size-1.5" aria-hidden="true"></span>
                Unsaved changes · {{ dirtyFieldCount() }} field{{ dirtyFieldCount() === 1 ? '' : 's' }}
              </p>
            } @else if (subtitle()) {
              <p class="mt-0.5 text-xs text-muted">{{ subtitle() }}</p>
            }
          </div>
        </div>

        <!-- justify-end below sm keeps the ⋮ trigger on the right so its menu opens on-screen.
             shrink-0 is load-bearing: a long subtitle makes the title block's max-content wide
             enough that justify-between shrinks BOTH children. The buttons themselves are
             flex-shrink:0 (DaisyUI .btn), so a squeezed cluster does not get narrower buttons —
             it gets buttons hanging out past the card's padding on both sides. -->
        <div
          class="flex shrink-0 items-center gap-3 max-sm:flex-wrap max-sm:justify-end"
          [class.hidden]="hideActions() && !positionLabel()"
        >
          <!-- "N of M filtered" walk-the-list pager — lives in the header card (design source),
               so J/K navigation is visible next to the actions. Self-hides with no grid context. -->
          @if (positionLabel()) {
            <div class="mr-1 flex shrink-0 items-center gap-0.5">
              <button
                type="button"
                class="btn btn-circle btn-ghost btn-xs"
                [attr.aria-label]="prevLabel()"
                [disabled]="!hasPrev()"
                [class.btn-ghost]="!hasPrev()"
                (click)="prevRecord.emit()"
              >
                <pc-icon name="chevron-left" [size]="4"></pc-icon>
              </button>
              <span class="whitespace-nowrap px-1 text-xs tabular-nums text-faint">{{ positionLabel() }}</span>
              <button
                type="button"
                class="btn btn-circle btn-xs"
                [attr.aria-label]="nextLabel()"
                [disabled]="!hasNext()"
                [class.btn-ghost]="!hasNext()"
                (click)="nextRecord.emit()"
              >
                <pc-icon name="chevron-right" [size]="4"></pc-icon>
              </button>
            </div>
          }
          <!-- "contents": the buttons stay items of the row above. Hiding them leaves the pager, the
               only way on through the list for someone without a J key. -->
          <div [class.contents]="!hideActions()" [class.hidden]="hideActions()">
            <!-- Single source for the action cluster: stamped inline on ≥sm, or inside
                 the overflow menu on mobile where the header has no room for buttons.
                 includeForm lets the mobile branch pull pc-form-actions OUT of the menu:
                 Save/Cancel must stay visible (§2 — never hide the critical path). -->
            <ng-template #actionCluster let-includeForm="includeForm">
              <ng-content select="[pc-actions-prefix]"></ng-content>
              @if (includeForm && canAct()) {
                <pc-form-actions
                  size="sm"
                  [isLoading]="isLoading()"
                  [signalForm]="form()"
                  [disabled]="disabled()"
                  [buttonsToShow]="formActionsButtons()"
                  [btn1Text]="btn1Text()"
                  [btn1Icon]="btn1Icon()"
                  [btn1Primary]="btn1Primary()"
                  [showDelete]="false"
                  [showCancel]="showCancel()"
                  (btn1Clicked)="save.emit($event)"
                ></pc-form-actions>
              }
              <ng-content select="[pc-actions-suffix]"></ng-content>
            </ng-template>

            @if (!isMobile()) {
              <ng-container [ngTemplateOutlet]="actionCluster" [ngTemplateOutletContext]="{ includeForm: true }" />
            } @else if (canAct()) {
              <!-- Mobile: Save/Cancel stay inline — a user must never have to discover
                   the overflow menu to save their edits. -->
              <pc-form-actions
                size="sm"
                [isLoading]="isLoading()"
                [signalForm]="form()"
                [disabled]="disabled()"
                [buttonsToShow]="formActionsButtons()"
                [btn1Text]="btn1Text()"
                [btn1Icon]="btn1Icon()"
                [btn1Primary]="btn1Primary()"
                [showDelete]="false"
                [showCancel]="showCancel()"
                (btn1Clicked)="save.emit($event)"
              ></pc-form-actions>
            }
            <!-- Self-hides when the menu would be empty (a page with nothing to put in it). -->
            <div class="[&:not(:has([popover]_li,[popover]_.btn))]:hidden">
              @if (isMobile()) {
                <!-- Labeled trigger on phones: a bare ⋮ does not read as a menu. -->
                <button
                  type="button"
                  [pcMenuTrigger]="menu"
                  class="btn btn-outline btn-primary btn-sm gap-1"
                  aria-label="More actions"
                >
                  <pc-icon name="ellipsis-vertical" [size]="4"></pc-icon>
                  Actions
                </button>
              } @else {
                <button
                  type="button"
                  [pcMenuTrigger]="menu"
                  class="btn btn-circle btn-ghost btn-sm"
                  aria-label="More actions"
                >
                  <pc-icon name="ellipsis-vertical" [size]="5"></pc-icon>
                </button>
              }
              <div
                pcMenu
                #menu="pcMenu"
                class="dropdown pc-overlay dropdown-end pc-dropdown-sheet sm:mt-1 p-2 sm:w-56 sm:rounded-box"
              >
                @if (isMobile()) {
                  <!-- The inline action cluster, restacked as full-width rows. The div[…] rules
                         unroll pages' own row wrappers (e.g. <div pc-actions-suffix class="flex …">).
                         min-h-11 + text-sm match the 44px/14px menu rows below so the sheet reads
                         as one action sheet, not a pile of toolbar buttons. -->
                  <div
                    class="flex flex-col items-stretch gap-2 empty:hidden [&_.btn]:w-full [&_.btn]:justify-start [&_.btn]:min-h-11 [&_.btn]:text-sm [&_.dropdown]:w-full [&_pc-form-actions>div]:flex-col [&_div[pc-actions-prefix]]:flex-col [&_div[pc-actions-prefix]]:items-stretch [&_div[pc-actions-suffix]]:flex-col [&_div[pc-actions-suffix]]:items-stretch"
                  >
                    <ng-container
                      [ngTemplateOutlet]="actionCluster"
                      [ngTemplateOutletContext]="{ includeForm: false }"
                    />
                  </div>
                }
                <ul class="menu w-full p-0 max-sm:mt-1 max-sm:border-t max-sm:border-line max-sm:pt-1">
                  <!-- Page-supplied overflow items (e.g. Export vCard, Merge…) render above Delete (§3) -->
                  <ng-content select="[pc-overflow-extra]"></ng-content>
                  @if (canDelete()) {
                    <li>
                      <button type="button" class="text-error" [disabled]="isLoading()" (click)="delete.emit()">
                        <pc-icon name="trash" [size]="4"></pc-icon>
                        {{ deleteText() }}
                      </button>
                    </li>
                  }
                </ul>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  `,
})
export class DetailHeader {
  private readonly breadcrumbs = inject(BreadcrumbsService);

  public readonly delete = output<void>();
  public readonly save = output<() => boolean>();
  public readonly prevRecord = output<void>();
  public readonly nextRecord = output<void>();

  public btn1Icon = input<PcIconNameType>('save');
  public btn1Text = input<string>('Save');
  /** False when the page puts a more important button of its own in `[pc-actions-suffix]`. */
  public btn1Primary = input<boolean>(true);
  public buttonsToShow = input<'two' | 'three'>('three');
  public crumbs = input<PcBreadcrumb[]>([]);
  public deleteText = input<string>('Delete');
  public disabled = input<boolean>(false);
  public eyebrow = input<string>('');
  /** Optional success-tinted status chip beside the title, e.g. "Monthly donor" (§3). */
  public statusChip = input<string | null>(null);
  public form = input<SignalFormRoot>();
  public icon = input<PcIconNameType | null | undefined>();
  public iconSize = input<number>(5);
  /** The name of the person this record is about: draws their circle, left of the title. Outranks avatarText(). */
  public avatarName = input<string | null>(null);
  /** The badge on that circle. */
  public avatarStatus = input<AvatarStatus | null>(null);
  /** Optional initials shown in a circular avatar left of the title (e.g. "JB"). Takes precedence over icon(). */
  public avatarText = input<string | null>(null);
  public isLoading = input.required<boolean>();
  public showActions = input<boolean>(true);
  /**
   * Removes every button and the overflow menu: there is no record for them to act on. The pager stays,
   * because it opens other records.
   */
  public hideActions = input<boolean>(false);
  public showDelete = input<boolean>(false);
  /** Forwarded to form-actions. Defaults on for edit forms (used directly);
   * detail-layout overrides it to false for read views. */
  public showCancel = input<boolean>(true);
  public subtitle = input<string | null | undefined>();
  public title = input.required<string>();

  /** Optional "N of M filtered" pager, rendered inline with the breadcrumb trail. */
  public positionLabel = input<string | null>(null);
  public hasPrev = input<boolean>(false);
  public hasNext = input<boolean>(false);
  public prevLabel = input<string>('Previous record');
  public nextLabel = input<string>('Next record');

  /** When > 0, replaces the subtitle with an amber "Unsaved changes · N fields" line and enables Save. */
  public dirtyFieldCount = input<number>(0);

  // Delete moved to the overflow menu. Suppressing the third button whenever
  // Delete is offered preserves the layout form-actions previously produced
  // when it rendered the Delete button inline.
  private readonly canWrite = inject(CAN_WRITE);
  /** A Viewer gets neither the main button nor Delete: the server refuses both. */
  protected readonly canAct = computed(() => this.showActions() && this.canWrite());
  protected readonly canDelete = computed(() => this.showDelete() && this.canWrite());

  protected readonly formActionsButtons = computed<'two' | 'three'>(() =>
    this.showDelete() ? 'two' : this.buttonsToShow(),
  );

  /** True below Tailwind `sm`: the action cluster collapses into the overflow menu. */
  protected readonly isMobile = signal(false);

  constructor() {
    // The breadcrumb trail renders in the navbar; the record pager now lives in
    // this header card (design source), so publish the trail only and leave the
    // navbar pager empty to avoid a duplicate. Clear on destroy so the strip
    // empties when navigating to a page (e.g. a grid) that owns no trail.
    effect(() => {
      this.breadcrumbs.set({
        crumbs: this.crumbs(),
        positionLabel: null,
        hasPrev: false,
        hasNext: false,
        prevLabel: this.prevLabel(),
        nextLabel: this.nextLabel(),
        onPrev: () => this.prevRecord.emit(),
        onNext: () => this.nextRecord.emit(),
      });
    });

    const destroyRef = inject(DestroyRef);

    // matchMedia is guarded for non-browser test environments; without it the
    // header stays in the desktop (inline actions) layout.
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      const mediaQuery = window.matchMedia(MOBILE_ACTIONS_QUERY);
      this.isMobile.set(mediaQuery.matches);
      const onChange = (event: MediaQueryListEvent): void => this.isMobile.set(event.matches);
      mediaQuery.addEventListener('change', onChange);
      destroyRef.onDestroy(() => mediaQuery.removeEventListener('change', onChange));
    }

    destroyRef.onDestroy(() => this.breadcrumbs.clear());
  }
}
