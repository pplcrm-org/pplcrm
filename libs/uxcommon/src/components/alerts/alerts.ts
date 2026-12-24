import { Component, ElementRef, computed, effect, inject, input, signal, viewChild } from '@angular/core';
import { Icon } from '@icons/icon';
import type { PcIconNameType } from '@icons/icons.index';
import { AnimateIfDirective } from '@uxcommon/directives/animate-if.directive';

import { ALERTTYPE, AlertService } from './alert-service';

/** The support reference that an unexpected error ends with (`withSupportReference` in the CRM). */
const REFERENCE_AT_END = /Reference: ([A-Za-z0-9_-]{8,64})$/;

@Component({
  selector: 'pc-alerts',
  imports: [Icon, AnimateIfDirective],
  templateUrl: './alerts.html',
})
export class Alerts {
  protected alertSvc = inject(AlertService);

  public position = input<'top' | 'bottom' | 'relative'>('bottom');

  protected readonly alerts = computed(() => {
    const list = this.alertSvc.alertList();
    // Service list is newest-first; render newest nearest the pinned edge
    // (bottom of the stack when pinned bottom — spec §2).
    return this.isPositionBottom() ? list.slice().reverse() : list;
  });

  private readonly stack = viewChild<ElementRef<HTMLElement>>('stack');

  constructor() {
    effect(() => {
      const list = this.alertSvc.alertList();
      // A repeated message only raises its count, and it too must appear above a dialog opened since.
      for (const alert of list) alert.count();
      const element = this.stack()?.nativeElement;
      if (element) this.placeOnTop(element, list.length > 0);
    });
  }

  /**
   * An open modal <dialog> is in the browser's top layer, which covers every z-index. Showing the
   * stack as a popover puts it in that layer too. The last element added is drawn on top, so it is
   * closed and shown again for each message.
   */
  private placeOnTop(element: HTMLElement, hasAlerts: boolean): void {
    // Browsers without popover support keep the ordinary fixed position.
    if (typeof element.showPopover !== 'function') return;
    try {
      element.hidePopover();
      if (hasAlerts) element.showPopover();
    } catch {
      /* not connected to the page yet: the next message settles it */
    }
  }

  /** The toast whose reference was copied last, to say so on its button. */
  protected readonly copiedId = signal<string | null>(null);

  protected referenceIn(text: string): string | null {
    return REFERENCE_AT_END.exec(text)?.[1] ?? null;
  }

  protected async copyReference(id: string, reference: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(reference);
      this.copiedId.set(id);
    } catch (err) {
      // The text of the toast can still be selected and copied by hand.
      console.error('The reference could not be copied', err);
    }
  }

  protected dismiss(id: string): void {
    this.alertSvc.dismiss(id);
  }

  protected pause(id: string): void {
    this.alertSvc.pause(id);
  }

  /** Goes on once neither the pointer nor the keyboard focus is in the toast. */
  protected resume(id: string, card: HTMLElement, event: FocusEvent | MouseEvent): void {
    const movedTo = event.relatedTarget;
    if (movedTo instanceof Node && card.contains(movedTo)) return;
    if (event.type === 'mouseleave' ? card.contains(document.activeElement) : card.matches(':hover')) return;
    this.alertSvc.resume(id);
  }

  protected getEnterAnim(): string {
    return this.isPositionTop() || this.isPositionRelative() ? 'animate-down' : 'animate-up';
  }

  protected getExitAnim(): string {
    return this.isPositionTop() || this.isPositionRelative() ? 'animate-exit-up' : 'animate-exit-down';
  }

  protected icon(type?: ALERTTYPE): PcIconNameType {
    return type === 'success'
      ? 'check-circle'
      : type === 'warning'
        ? 'exclamation-triangle'
        : type === 'error'
          ? 'exclamation-circle'
          : 'information-circle';
  }

  protected isPositionBottom() {
    return this.position() === 'bottom';
  }

  protected isPositionRelative() {
    return this.position() === 'relative';
  }

  protected isPositionTop() {
    return this.position() === 'top';
  }

  /** Tone accent bar hugging the card's left edge — the card surface and text stay neutral. */
  protected barToneClass(type?: ALERTTYPE): string {
    return type === 'success'
      ? 'bg-success'
      : type === 'warning'
        ? 'bg-warning'
        : type === 'error'
          ? 'bg-error'
          : 'bg-info';
  }

  /** Soft tinted background for the icon chip — echoes the accent bar without shouting. */
  protected chipToneClass(type?: ALERTTYPE): string {
    return type === 'success'
      ? 'bg-success/10'
      : type === 'warning'
        ? 'bg-warning/10'
        : type === 'error'
          ? 'bg-error/10'
          : 'bg-info/10';
  }

  /** Tone lives on the icon and the left accent bar — the card surface and text stay neutral. */
  protected toneClass(type?: ALERTTYPE): string {
    return type === 'success'
      ? 'text-success'
      : type === 'warning'
        ? 'text-warning'
        : type === 'error'
          ? 'text-error'
          : 'text-info';
  }
}
