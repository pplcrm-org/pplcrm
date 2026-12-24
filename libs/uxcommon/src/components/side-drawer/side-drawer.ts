import { Component, ElementRef, effect, input, output, viewChild } from '@angular/core';
import { Icon } from '@icons/icon';
import { createModalDialog, nextDialogTitleId } from '../modal-shell/modal-dialog';

/**
 * A panel at the right edge of the page, on the browser's own modal dialog. The host owns `isOpen`:
 * every way to close the drawer only emits `closed`.
 *
 * Bind `hasUnsavedWork` when the drawer holds something the user typed: closing then asks first. A
 * Cancel button in the footer calls `drawer.requestClose()` for the same reason.
 */
@Component({
  selector: 'pc-side-drawer',
  imports: [Icon],
  template: `
    @if (isOpen()) {
      <dialog
        #dlg
        class="modal modal-end"
        [attr.aria-labelledby]="titleId"
        (close)="onNativeClose()"
        (cancel)="modal.onCancel($event)"
        (keydown)="modal.onKeydown($event)"
      >
        <div
          class="modal-box flex h-full max-h-none w-full max-w-[90vw] flex-col rounded-none border-l border-base-300 p-0"
          [class]="widthClass()"
        >
          <!-- Header -->
          <div class="flex items-center justify-between p-4 border-b border-base-300">
            <h3 [id]="titleId" class="font-semibold text-base-content text-lg">{{ title() }}</h3>
            <button
              type="button"
              class="btn btn-ghost btn-sm btn-circle"
              (click)="requestClose()"
              aria-label="Close drawer"
            >
              <pc-icon name="x-mark" [size]="4"></pc-icon>
            </button>
          </div>
          <!-- Body -->
          <div class="p-4 flex flex-col gap-3 overflow-y-auto flex-grow">
            <ng-content></ng-content>
          </div>
          <!-- Footer -->
          <ng-content select="[pc-drawer-footer]"></ng-content>
        </div>
        <form method="dialog" class="modal-backdrop" (submit)="modal.onBackdrop($event)">
          <button type="submit" aria-label="Close drawer">close</button>
        </form>
      </dialog>
    }
  `,
})
export class SideDrawer {
  public isOpen = input.required<boolean>();
  public title = input<string>('');
  public size = input<'sm' | 'md' | 'lg'>('sm');
  /** True while the drawer holds something the user entered and has not saved. Closing asks first. */
  public hasUnsavedWork = input<boolean>(false);
  public closed = output<void>();

  private readonly dlgRef = viewChild<ElementRef<HTMLDialogElement>>('dlg');
  protected readonly titleId = nextDialogTitleId();
  protected readonly modal = createModalDialog({
    element: () => this.dlgRef()?.nativeElement,
    canDismiss: () => true,
    hasUnsavedWork: () => this.hasUnsavedWork(),
    close: () => this.closed.emit(),
  });

  constructor() {
    effect(() => {
      if (!this.dlgRef()) {
        this.modal.returnFocus();
        return;
      }
      try {
        this.modal.show();
      } catch {
        /* a browser without modal dialogs */
      }
    });
  }

  public requestClose(): void {
    void this.modal.requestClose();
  }

  /** The browser closed the dialog by itself, so the host has to hear of it. */
  protected onNativeClose(): void {
    if (this.isOpen()) this.closed.emit();
  }

  protected widthClass() {
    const s = this.size();
    if (s === 'lg') return 'sm:w-[700px]';
    if (s === 'md') return 'sm:w-[540px]';
    return 'sm:w-[420px]';
  }
}
