import { Component, ElementRef, input, output, viewChild } from '@angular/core';
import type { InteractionType } from '@common';
import { Icon } from '@icons/icon';

import { INTERACTION_OPTIONS } from './interaction-options';

/** Feeds the unique `id`/`anchor-name` pair each instance needs to anchor its popover menu. */
let nextLogInteractionId = 0;

/**
 * Shared "Log an interaction" button: its menu offers the four interaction types (call / door knock /
 * note / meeting) and `chosen` says which one was picked. The page then opens `pc-log-interaction-window`,
 * which takes the note and writes the activity row. Used on person, household and company views.
 */
@Component({
  selector: 'pc-log-interaction',
  imports: [Icon],
  templateUrl: './log-interaction.html',
  styles: `
    :host {
      display: inline-block;
    }

    /* Near the bottom of the viewport, drop the menu above the trigger. Scoped to sm+
       so the pc-dropdown-sheet fallback below sm is not overridden (mirrors pc-row-actions). */
    @media (width >= 40rem) {
      ul[popover] {
        position-try-fallbacks: flip-block;
      }
    }
  `,
})
export class LogInteraction {
  public readonly label = input<string>('Log an interaction');

  public readonly chosen = output<InteractionType>();

  private readonly menu = viewChild.required<ElementRef<HTMLElement>>('menu');

  protected readonly anchorName = `--pc-log-interaction-${nextLogInteractionId}`;
  protected readonly menuId = `pc-log-interaction-${nextLogInteractionId++}`;
  protected readonly options = INTERACTION_OPTIONS;

  protected choose(type: InteractionType): void {
    // A click inside the popover menu is not a light-dismiss, so close it explicitly, before the window
    // opens: closing it returns the focus to the button.
    // (The `in` guard keeps this safe in test DOMs without the Popover API.)
    const menu = this.menu().nativeElement;
    if ('hidePopover' in menu) menu.hidePopover();
    this.chosen.emit(type);
  }
}
