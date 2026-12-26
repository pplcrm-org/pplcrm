import { Component, inject, input, output } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { Icon } from '@icons/icon';
import { PcIconNameType } from '@icons/icons.index';
import { CAN_WRITE } from '../../write-access';

/**
 * Minimal structural view of a signal-forms root (the object returned by
 * `form()` from '@angular/forms/signals'): calling it yields the root field
 * state. Kept structural so this shared control does not depend on the
 * experimental signal-forms types directly.
 */
export type SignalFormRoot = () => {
  reset(): void;
};

@Component({
  selector: 'pc-form-actions',
  imports: [Icon],
  templateUrl: './form-actions.html',
  // The host is a flex item wherever a page puts a button bar beside other content.
  // Without shrink-0 the host is squeezed to its min-content width while DaisyUI's
  // .btn keeps flex-shrink:0, so the buttons spill outside their own container.
  // Phones are the exception: three buttons are wider than the card, so the host must shrink for
  // the bar to wrap onto a second row.
  host: { class: 'min-w-0 sm:shrink-0', '(document:keydown)': 'handleKeydown($event)' },
})
export class FormActions {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  /** A Viewer gets no buttons: the server refuses Save and Delete, and there is nothing to cancel. */
  protected readonly canWrite = inject(CAN_WRITE);

  private stay = false;

  public signalForm = input<SignalFormRoot>();

  /** Turns Save off for a reason the page shows, e.g. the record could not be loaded. */
  public disabled = input<boolean>(false);

  public showDelete = input<boolean>(false);

  /** Whether to render the Cancel button. Read/detail views turn this off — a
   * read view has no edit to cancel; the header's action is a navigation "Edit". */
  public showCancel = input<boolean>(true);

  public deleteText = input<string>('Delete');

  public readonly deleteClicked = output<void>();

  /** The page calls the function once the record is saved. It returns true when the user chose to add another one. */
  public readonly btn1Clicked = output<() => boolean>();

  public btn1Icon = input<PcIconNameType>('save');

  public btn1Text = input<string>('Save');

  /** False when the page puts a more important button of its own in this bar, after Save. */
  public btn1Primary = input<boolean>(true);

  public btn2Text = input<string>('Save & add more');

  public buttonsToShow = input<'two' | 'three'>('three');

  /** Button size; detail-header uses 'xs' to sit inline with the compact record pager. */
  public size = input<'xs' | 'sm'>('sm');

  public isLoading = input.required<boolean>();

  /**
   * Save is off only while something runs. It never depends on the form: a grey button does not say
   * what is missing. The page's save function shows the errors and moves the cursor to the first one.
   */
  protected get isSaveDisabled(): boolean {
    return this.isLoading() || this.disabled();
  }

  /** Cmd+S and Ctrl+S save a page with a form. A page without one uses this bar for other actions. */
  protected handleKeydown(event: KeyboardEvent): void {
    if (event.key.toLowerCase() !== 's' || !(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return;
    if (!this.signalForm()) return;
    // Otherwise the browser offers to save the page as a file, also while a save runs.
    event.preventDefault();
    if (event.repeat || !this.canWrite() || this.isSaveDisabled || document.querySelector('dialog[open]')) return;
    this.handleBtn1Clicked();
  }

  public cancel(): void {
    void this.router.navigate(['../'], { relativeTo: this.route });
  }

  public handleDeleteClicked(): void {
    this.deleteClicked.emit();
  }

  public handleBtn1Clicked(): void {
    this.stay = false;
    this.btn1Clicked.emit(this.stayOrCancel);
  }

  public handleBtn2Clicked(): void {
    this.stay = true;
    this.btn1Clicked.emit(this.stayOrCancel);
  }

  public stayOrCancel = (): boolean => {
    if (this.stay) {
      this.signalForm()?.().reset();
    } else {
      this.cancel();
    }
    return this.stay;
  };
}
