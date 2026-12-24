/** The first word of the label of a control that creates or changes something. */
const WRITE_WORDS =
  /^(add|archive|assign|clone|compose|create|delete|duplicate|edit|import|invite|log|mark|merge|move|new|record|remove|rename|resend|save|schedule|send|star|take|undo|redo|upload)\b/i;

/** `hidden` alone hides at every width; with `sm:inline-flex` or the like it shows on a wider screen. */
function isHidden(control: Element): boolean {
  const box = control.closest('.hidden');
  return !!box && ![...box.classList].some((name) => /^(sm|md|lg|xl):/.test(name));
}

/** Every enabled button, link, field and menu row in `root` that creates or changes something, by label. */
export function writeControls(root: Element): string[] {
  const controls = root.querySelectorAll(
    'button, a, [role="button"], [role="menuitem"], pc-grid-tool-btn li[data-tip]',
  );
  const labels = [...controls]
    .filter((control) => !control.matches(':disabled') && !isHidden(control))
    .flatMap((control) => [
      control.getAttribute('aria-label'),
      control.getAttribute('data-tip'),
      control.getAttribute('title'),
      control.textContent,
    ])
    .map((label) => (label ?? '').replace(/\s+/g, ' ').trim());
  return [...new Set(labels.filter((label) => WRITE_WORDS.test(label)))];
}
