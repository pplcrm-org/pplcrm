const FIELD = 'input, select, textarea, [contenteditable="true"]';
const MARKED_INVALID = '[aria-invalid="true"], .input-error, .select-error, .textarea-error';

/**
 * Moves the cursor to the first field marked invalid, after a rejected save, and scrolls to it. A
 * closed section around the field is opened. Waits for the page to mark the fields first: they are
 * only marked once the form counts as touched.
 */
export function focusFirstInvalidField(root: HTMLElement): void {
  setTimeout(() => {
    for (const marked of root.querySelectorAll<HTMLElement>(MARKED_INVALID)) {
      // The mark can be on the field or on a box around it.
      const field = marked.matches(FIELD) ? marked : marked.querySelector<HTMLElement>(FIELD);
      if (!field || field.matches(':disabled')) continue;
      for (let box = field.closest('details'); box; box = box.parentElement?.closest('details') ?? null)
        box.open = true;
      field.focus({ preventScroll: true });
      // Optional call: jsdom, which runs the unit tests, has no scrollIntoView.
      field.scrollIntoView?.({ block: 'center' });
      return;
    }
  });
}
