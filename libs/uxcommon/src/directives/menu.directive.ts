import { Directive, ElementRef, inject, input } from '@angular/core';

/** Feeds the unique `id` and `anchor-name` that tie each menu to its button. */
let nextMenuId = 0;

/**
 * The house menu: a button and a panel that the browser's own popover opens and closes.
 *
 * ```html
 * <button type="button" [pcMenuTrigger]="menu">Actions</button>
 * <ul pcMenu #menu="pcMenu" class="dropdown dropdown-end pc-dropdown-sheet menu sm:w-56 …">
 *   <li><button type="button" (click)="rename()">Rename</button></li>
 * </ul>
 * ```
 *
 * The browser opens it on click, Enter and Space, closes it on Escape and on a click outside, reports
 * whether it is open to screen readers, and draws it above everything, so no scroll box cuts it off.
 * A DaisyUI `.dropdown` that is open while it holds the focus does none of this in Safari, where a
 * clicked button gets no focus.
 *
 * The surface (`pc-overlay`) and the corners come from here: do not add a border, background or shadow.
 * Do not put a `flex`, `grid` or `block` utility on the panel itself: it would show while closed.
 */
@Directive({
  selector: '[pcMenu]',
  exportAs: 'pcMenu',
  host: {
    popover: 'auto',
    // When there is no room below the button, or beside it, the browser tries the other side.
    // Every menu has the same raised surface and corners. The call site gives only width and padding.
    class: 'pc-overlay rounded-box [position-try-fallbacks:flip-block,flip-inline,flip-block_flip-inline]',
    '[id]': 'id',
    '[style.position-anchor]': 'anchorName',
  },
})
export class Menu {
  /** Turn off for a panel the user keeps working in; its buttons then call `close()` where they should. */
  public readonly closeOnChoice = input(true);

  private readonly panel = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private trigger: HTMLElement | null = null;

  public readonly id = `pc-menu-${nextMenuId}`;
  public readonly anchorName = `--pc-menu-${nextMenuId++}`;

  constructor() {
    // In the capture phase, so the menu is closed and the focus is back on the button before the chosen
    // item acts. A dialog opened by the item then returns the focus to a button that is still on screen.
    this.panel.addEventListener('click', (event) => this.onClick(event), { capture: true });
  }

  public close(): void {
    // jsdom has no popovers.
    if (typeof this.panel.hidePopover !== 'function') return;
    this.panel.hidePopover();
    // Safari gives a clicked item no focus, so there the browser has none to return.
    if (document.activeElement === document.body) this.trigger?.focus();
  }

  /** Remembers which button opens the menu. */
  public openedBy(trigger: HTMLElement): void {
    this.trigger = trigger;
  }

  private onClick(event: Event): void {
    if (!this.closeOnChoice() || !(event.target instanceof Element)) return;
    const choice = event.target.closest('a, button');
    // A button that opens a menu inside this one is not a choice yet.
    if (choice && this.panel.contains(choice) && !choice.hasAttribute('popovertarget')) this.close();
  }
}

/** The button that opens a `pcMenu`. */
@Directive({
  selector: 'button[pcMenuTrigger]',
  host: {
    '[attr.popovertarget]': 'pcMenuTrigger().id',
    '[style.anchor-name]': 'pcMenuTrigger().anchorName',
    '(click)': 'onClick()',
  },
})
export class MenuTrigger {
  public readonly pcMenuTrigger = input.required<Menu>();
  /** Turn off where the focus must stay in the text being edited. */
  public readonly takesFocus = input(true);

  private readonly button = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  /** Runs before the menu opens. Safari does not focus a clicked button, and Escape returns to what had the focus. */
  protected onClick(): void {
    this.pcMenuTrigger().openedBy(this.button);
    if (this.takesFocus()) this.button.focus();
  }
}
