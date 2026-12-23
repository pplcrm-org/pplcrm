/**
 * Moves the cursor to the first field marked invalid, after a rejected save. Waits for the page to
 * mark the fields first: they are only marked once the form counts as touched.
 */
export function focusFirstInvalidField(root: HTMLElement): void {
  setTimeout(() => root.querySelector<HTMLElement>('.input-error input, [aria-invalid="true"]')?.focus());
}
