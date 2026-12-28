import { Component, WritableSignal, computed, effect, input, signal } from '@angular/core';
import { BypassHtmlSanitizerPipe } from '@uxcommon/pipes/svg-html-pipe';

import { PcIconNameType, loadIconSvg } from './icons.index';

@Component({
  selector: 'pc-icon',
  imports: [BypassHtmlSanitizerPipe],
  host: {
    '[attr.role]': "label() ? 'img' : null",
    '[attr.aria-label]': 'label() || null',
    '[attr.aria-hidden]': "label() ? null : 'true'",
  },
  template: `
    <div [class]="class()" (mouseenter)="hovering.set(true)" (mouseleave)="hovering.set(false)">
      @if (!hover() || !hovering()) {
        <div [innerHTML]="svgHtml() | bypassHtmlSanitizer"></div>
      } @else {
        <div [innerHTML]="hoverSvgHtml() | bypassHtmlSanitizer"></div>
      }
    </div>
  `,
})
export class Icon {
  private _hoverSvgHtml = signal<string>('');

  private _svgHtml = signal<string>('');

  public class = input<string>('');
  public hover = input<PcIconNameType | null>();
  public hoverSvgHtml = computed(() => this._hoverSvgHtml() || this.emptySvg());
  public hovering = signal(false);

  /** What the icon means, for screen readers. Set it only when no text beside the icon says the same. */
  public label = input<string | null | undefined>();

  public name = input.required<PcIconNameType>();

  public size = input<number>(6);
  public svgHtml = computed(() => this._svgHtml() || this.emptySvg());

  /** Holds the icon's place while its file loads, so the text beside it does not move when it appears. */
  private emptySvg = computed(() =>
    this.name() === 'none' ? '' : `<svg class="w-${this.size()} h-${this.size()}"></svg>`,
  );

  constructor() {
    // Re-load whenever name or size changes
    effect(() => {
      void this.loadSvg(this.name(), this.size(), this._svgHtml);
    });

    effect(() => {
      const hoverName = this.hover();
      const size = this.size();
      if (!hoverName) {
        this._hoverSvgHtml.set('');
        return;
      }
      void this.loadSvg(hoverName, size, this._hoverSvgHtml);
    });
  }

  private injectClassOnSvg(svg: string, cls: string): string {
    // Normalize whitespace on the opening tag
    const openTagMatch = svg.match(/<svg\b[^>]*>/i);
    if (!openTagMatch) return svg; // not an SVG? bail

    const openTag = openTagMatch[0];

    // If class already exists, merge; otherwise add new class attribute
    if (/\bclass=/.test(openTag)) {
      const merged = openTag.replace(/\bclass=(["'])(.*?)\1/i, (_m, q, existing) => {
        // Remove existing sizing classes to prevent override conflicts (e.g. w-6, h-6, size-6)
        const cleaned = existing
          .split(/\s+/)
          .filter((c: string) => !/^(w-\d+(\.\d+)?|h-\d+(\.\d+)?|size-\d+(\.\d+)?)$/.test(c))
          .join(' ');
        return `class=${q}${cleaned} ${cls}${q}`.trim();
      });
      return svg.replace(openTag, merged);
    } else {
      const augmented = openTag.replace(/^<svg\b/i, `<svg class="${cls}"`);
      return svg.replace(openTag, augmented);
    }
  }

  private async loadSvg(name: PcIconNameType, size: number, target: WritableSignal<string>) {
    if (name === 'none') {
      target.set('');
    } else {
      // Fetch raw SVG text from /assets
      const raw = await loadIconSvg(name);
      // Inject Tailwind classes into the <svg> element
      const withClass = this.injectClassOnSvg(raw, `w-${size} h-${size}`);
      target.set(withClass);
    }
  }
}
