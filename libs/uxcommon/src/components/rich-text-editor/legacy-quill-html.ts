import { FONT_FAMILIES, FONT_SIZES, INDENT_STEP_EM, MAX_INDENT } from './rich-text-extensions';

const ALIGNMENTS = ['center', 'right', 'justify'] as const;

function isKeyOf<T extends object>(record: T, key: string): key is Extract<keyof T, string> {
  return Object.prototype.hasOwnProperty.call(record, key);
}

/** Applies one Quill class to its element as the inline style or attribute this editor reads. */
function applyQuillClass(element: HTMLElement, name: string): void {
  const [, kind = '', value = ''] = /^ql-([a-z]+)-(.+)$/.exec(name) ?? [];
  if (kind === 'align' && (ALIGNMENTS as readonly string[]).includes(value)) {
    element.style.textAlign = value;
  } else if (kind === 'size' && isKeyOf(FONT_SIZES, value)) {
    element.style.fontSize = FONT_SIZES[value];
  } else if (kind === 'font' && isKeyOf(FONT_FAMILIES, value)) {
    element.style.fontFamily = FONT_FAMILIES[value];
  } else if (kind === 'direction' && value === 'rtl') {
    element.setAttribute('dir', 'rtl');
  } else if (kind === 'indent' && element.tagName !== 'LI') {
    const level = Math.min(MAX_INDENT, Number.parseInt(value, 10) || 0);
    if (level > 0) element.style.paddingLeft = `${level * INDENT_STEP_EM}em`;
  }
}

/**
 * The Quill editor stored alignment, font, size, direction and indent as `ql-*` class names.
 * This rewrites those classes as the inline styles and `dir` attribute that the Tiptap editor
 * reads, so text saved before the switch keeps its formatting when it is opened for editing.
 * HTML with no `ql-` class is returned unchanged.
 */
export function upgradeQuillHtml(html: string): string {
  if (!html.includes('ql-')) return html;
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  for (const element of Array.from(doc.body.querySelectorAll<HTMLElement>('[class*="ql-"]'))) {
    const quillClasses = Array.from(element.classList).filter((name) => name.startsWith('ql-'));
    for (const name of quillClasses) {
      applyQuillClass(element, name);
      element.classList.remove(name);
    }
    if (element.classList.length === 0) element.removeAttribute('class');
  }
  return doc.body.innerHTML;
}
