import { DOCUMENT, Injectable, inject } from '@angular/core';

/** The controls whose `title` this replaces. Text that is only shortened keeps the browser's own. */
const CONTROLS = 'button[title], a[title], summary[title], [role="button"][title]';
const SHOW_AFTER_MS = 400;
const GAP_PX = 6;
const EDGE_PX = 8;

/**
 * Shows the `title` of a button or a link in the app's own tooltip and not in the browser's.
 *
 * It works on the whole page from one place, so a control needs nothing but its `title`. The tooltip is a
 * top-layer popover: a scrolling table or a dialog cannot cut it off. While it is open the `title` is away
 * from the control (the browser would show it as well), and an icon button without a label keeps its name
 * through `aria-label`.
 */
@Injectable({ providedIn: 'root' })
export class TitleTooltips {
  private readonly doc = inject(DOCUMENT);

  private control: HTMLElement | null = null;
  private text = '';
  private tip: HTMLElement | null = null;
  private open = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  /** Starts listening and returns the function that stops it. */
  public start(): () => void {
    const over = (event: PointerEvent): void => {
      if (event.pointerType === 'mouse') this.enter(event.target, SHOW_AFTER_MS);
    };
    const out = (event: PointerEvent): void => {
      if (this.control && !(event.relatedTarget instanceof Node && this.control.contains(event.relatedTarget)))
        this.leave();
    };
    const focus = (event: FocusEvent): void => {
      if (event.target instanceof Element && event.target.matches(':focus-visible')) this.enter(event.target, 0);
    };
    const close = (): void => this.leave();
    const escape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') this.leave();
    };
    this.doc.addEventListener('pointerover', over);
    this.doc.addEventListener('pointerout', out);
    this.doc.addEventListener('focusin', focus);
    this.doc.addEventListener('focusout', close);
    this.doc.addEventListener('pointerdown', close, true);
    this.doc.addEventListener('scroll', close, true);
    this.doc.addEventListener('keydown', escape, true);
    return () => {
      this.leave();
      this.tip?.remove();
      this.tip = null;
      this.doc.removeEventListener('pointerover', over);
      this.doc.removeEventListener('pointerout', out);
      this.doc.removeEventListener('focusin', focus);
      this.doc.removeEventListener('focusout', close);
      this.doc.removeEventListener('pointerdown', close, true);
      this.doc.removeEventListener('scroll', close, true);
      this.doc.removeEventListener('keydown', escape, true);
    };
  }

  private enter(target: EventTarget | null, delayMs: number): void {
    if (!(target instanceof Element)) return;
    const control = target.closest<HTMLElement>(CONTROLS);
    if (!control || control === this.control) return;
    this.leave();
    const text = control.title.trim();
    if (!text) return;
    this.control = control;
    this.text = control.title;
    if (!control.hasAttribute('aria-label') && !control.textContent?.trim()) control.setAttribute('aria-label', text);
    control.removeAttribute('title');
    // A tooltip that only repeats the words on the control says nothing.
    if (control.textContent?.trim() === text) return;
    this.timer = setTimeout(() => this.show(control, text), delayMs);
  }

  private leave(): void {
    clearTimeout(this.timer);
    if (this.open) this.tip?.hidePopover();
    this.open = false;
    // The page may have written a new title while the tooltip was open. That one stays.
    if (this.control && !this.control.hasAttribute('title')) this.control.title = this.text;
    this.control = null;
  }

  private show(control: HTMLElement, text: string): void {
    if (!control.isConnected) return;
    const tip = (this.tip ??= this.create());
    tip.textContent = text;
    tip.showPopover();
    this.open = true;
    const box = control.getBoundingClientRect();
    const size = tip.getBoundingClientRect();
    const width = this.doc.documentElement.clientWidth;
    const left = Math.min(Math.max(EDGE_PX, box.left + box.width / 2 - size.width / 2), width - size.width - EDGE_PX);
    const above = box.top - size.height - GAP_PX;
    tip.style.left = `${left}px`;
    tip.style.top = `${above >= EDGE_PX ? above : box.bottom + GAP_PX}px`;
  }

  private create(): HTMLElement {
    const tip = this.doc.createElement('div');
    tip.className = 'pc-tooltip';
    tip.setAttribute('popover', 'manual');
    // The control already carries the same words, so a screen reader does not need this copy.
    tip.setAttribute('aria-hidden', 'true');
    this.doc.body.appendChild(tip);
    return tip;
  }
}
