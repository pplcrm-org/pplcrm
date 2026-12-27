import { DestroyRef, Injector, afterNextRender, inject } from '@angular/core';
import { ConfirmDialogService } from '../confirm-dialog.service';

export interface ModalDialogOptions {
  /** True while Escape and a click outside may close the dialog. */
  canDismiss: () => boolean;
  /** Closes the dialog. Called once the user asked for it and, if there is unsaved work, agreed to lose it. */
  close: () => void;
  element: () => HTMLDialogElement | undefined;
  /** True while closing would lose something the user entered. The user is asked first. */
  hasUnsavedWork: () => boolean;
}

export interface ModalDialogHandle {
  /** For the click outside the box. */
  onBackdrop(event: Event): void;
  /** For the dialog's `cancel` event: Escape, or the back gesture of a phone. */
  onCancel(event: Event): void;
  onKeydown(event: KeyboardEvent): void;
  /** Closes on the user's request, after asking when there is unsaved work. */
  requestClose(): Promise<void>;
  /** For a dialog taken off the page while its component stays: puts the focus back on the opener. */
  returnFocus(): void;
  /** Shows the dialog above the page, keeps the focus inside it and puts it on the first field. */
  show(): void;
}

let nextTitleId = 0;

/** An id for a dialog's title, so that `aria-labelledby` can name the dialog after it. */
export function nextDialogTitleId(): string {
  return `pc-dialog-title-${nextTitleId++}`;
}

/**
 * What every modal dialog does the same way: focus moves in, stays in and returns to the control that
 * opened it, Escape closes, and unsaved work is not dropped without asking.
 *
 * Must be called in an injection context.
 */
export function createModalDialog(options: ModalDialogOptions): ModalDialogHandle {
  const confirms = inject(ConfirmDialogService);
  const injector = inject(Injector);
  let shown: HTMLDialogElement | null = null;
  let opener: Element | null = null;
  let asking = false;
  let destroyed = false;

  // The browser returns the focus when a dialog is closed, but not when an open one is taken off the
  // page, which is what an `@if` around it does.
  const returnFocus = (): void => {
    const removed = shown;
    shown = null;
    if (!removed?.open) return;
    const active = document.activeElement;
    const focusIsLost = !active || active === document.body || removed.contains(active);
    if (focusIsLost && opener instanceof HTMLElement && opener.isConnected) opener.focus();
  };
  inject(DestroyRef).onDestroy(() => {
    destroyed = true;
    returnFocus();
  });

  const requestClose = async (): Promise<void> => {
    if (asking) return;
    if (options.hasUnsavedWork()) {
      asking = true;
      try {
        if (!(await confirmClose(confirms))) return;
        // The question is still on the page at this point, and nothing below it can take the focus.
        await new Promise((resolve) => setTimeout(resolve));
      } finally {
        asking = false;
      }
    }
    if (!destroyed) options.close();
  };

  return {
    requestClose,
    returnFocus,
    onBackdrop(event: Event): void {
      event.preventDefault();
      if (options.canDismiss()) void requestClose();
    },
    onCancel(event: Event): void {
      // A file field sends an event of the same name when its window is closed without a choice.
      if (event.target !== event.currentTarget) return;
      event.preventDefault();
      if (options.canDismiss()) void requestClose();
    },
    // The browser lets a page refuse one Escape, not two in a row. Stopping the key itself always works.
    onKeydown(event: KeyboardEvent): void {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (options.canDismiss() && !options.hasUnsavedWork()) return;
      if (hasOpenMenu(options.element())) return;
      event.preventDefault();
      if (options.canDismiss()) void requestClose();
    },
    show(): void {
      const dialog = options.element();
      if (!dialog || dialog.open) return;
      opener = document.activeElement;
      dialog.showModal();
      shown = dialog;
      focusFirstField(dialog);
      // A dialog can be shown before all its fields are made. Look again then, unless the user moved on.
      const focused = document.activeElement;
      const lookAgain = (): void => {
        if (dialog.open && document.activeElement === focused) focusFirstField(dialog);
      };
      afterNextRender({ read: lookAgain }, { injector });
    },
  };
}

function confirmClose(confirms: ConfirmDialogService): Promise<boolean> {
  return confirms.confirm({
    title: 'Close without saving?',
    message: 'What you entered here is not saved yet.',
    variant: 'warning',
    confirmText: 'Discard changes',
    cancelText: 'Keep editing',
    emphasizeCancel: true,
  });
}

/** Escape closes an open menu first, and the browser does that itself. */
function hasOpenMenu(dialog: HTMLDialogElement | undefined): boolean {
  return Array.from(dialog?.querySelectorAll('[popover]') ?? []).some((menu) => menu.matches(':popover-open'));
}

/**
 * Put initial focus on the dialog's first real control, not on Close.
 *
 * The close (X) button comes first in the page order, so `showModal()`, which focuses the first control
 * it finds, landed on "Close" for every form dialog in the app. A keyboard or screen-reader user opened
 * a form already focused on the way out of it.
 *
 * Anything explicitly marked `autofocus` wins; otherwise the first enabled field. If a dialog has no
 * fields at all, focus stays where the browser put it. A radio button does not count: its group is a setting
 * further down, and the first button of the group is often not the chosen one.
 */
function focusFirstField(dialog: HTMLDialogElement): void {
  const target =
    dialog.querySelector<HTMLElement>('[autofocus]') ??
    dialog.querySelector<HTMLElement>(
      'input:not([type=hidden], [type=radio]):not([disabled]), select:not([disabled]), textarea:not([disabled])',
    );
  target?.focus();
}
