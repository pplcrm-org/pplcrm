import { Component, computed, input } from '@angular/core';

/**
 * Stroke paths (24×24 grid) for the formatting toolbar. The shared icon set (`pc-icon`) has no
 * text-formatting icons, and these are only used here, so they live with the editor.
 */
const GLYPHS = {
  quote: 'M6 17c2-1 3-3 3-5V7H5v5h4M15 17c2-1 3-3 3-5V7h-4v5h4',
  code: 'M8 8l-4 4 4 4M16 8l4 4-4 4M13.5 5l-3 14',
  bulletList: 'M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01',
  orderedList: 'M10 6h10M10 12h10M10 18h10M4 4.5h1.5V9M3.5 9h3M3.5 14.5h3l-3 4h3',
  indent: 'M4 5h16M11 10h9M11 14h9M4 19h16M4 9l3 3-3 3',
  outdent: 'M4 5h16M11 10h9M11 14h9M4 19h16M7 9l-3 3 3 3',
  rtl: 'M10 4v10M14 4v10M17 4h-7.5a3 3 0 0 0 0 6H10M20 18H6M9 15l-3 3 3 3',
  link: 'M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15.5 8.5h.01',
  video: 'M3 6h13v12H3zM16 10l5-3v10l-5-3',
  clear: 'M6 5h12M12 5 8.5 19M15 14l5 5M20 14l-5 5',
  table: 'M4 5h16v14H4zM4 10h16M4 15h16M10 5v14',
  rowAdd: 'M4 4h16v8H4zM12 15v6M9 18h6',
  columnAdd: 'M4 4h8v16H4zM15 12h6M18 9v6',
  rowDelete: 'M4 4h16v8H4zM9 18h6',
  columnDelete: 'M4 4h8v16H4zM15 12h6',
  tableDelete: 'M4 5h16v14H4zM9 9l6 6M15 9l-6 6',
} as const;

export type RteGlyphName = keyof typeof GLYPHS;

/** One toolbar glyph, drawn in the current text color. Decorative: the button carries the label. */
@Component({
  selector: 'pc-rte-glyph',
  template: `<svg
    class="size-4"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path [attr.d]="path()" />
  </svg>`,
  host: { class: 'inline-flex' },
})
export class RteGlyph {
  public readonly name = input.required<RteGlyphName>();
  protected readonly path = computed(() => GLYPHS[this.name()]);
}
