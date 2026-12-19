import { NgTemplateOutlet } from '@angular/common';
import { Component, input, output } from '@angular/core';
import { Icon } from '@icons/icon';
import { PcIconNameType } from '@icons/icons.index';

@Component({
  selector: 'pc-swap',
  imports: [Icon, NgTemplateOutlet],
  // The name belongs on the button inside, not on this wrapper element as well.
  host: { '[attr.aria-label]': 'null' },
  template: `
    @if (decorative()) {
      <span
        class="swap ml-auto flex-none cursor-pointer p-2"
        aria-hidden="true"
        [class.swap-flip]="animation() === 'flip'"
        [class.swap-rotate]="animation() === 'rotate'"
        [class.swap-active]="checked()"
      >
        <ng-container [ngTemplateOutlet]="icons" />
      </span>
    } @else {
      <button
        type="button"
        class="swap ml-auto flex-none cursor-pointer p-2"
        [class.swap-flip]="animation() === 'flip'"
        [class.swap-rotate]="animation() === 'rotate'"
        [class.swap-active]="checked()"
        [attr.aria-label]="ariaLabel()"
        [attr.aria-expanded]="expanded()"
        (click)="emitClick($event)"
      >
        <ng-container [ngTemplateOutlet]="icons" />
      </button>
    }

    <ng-template #icons>
      <pc-icon [name]="swapOnIcon()" class="swap-on" [size]="size()" />
      <pc-icon [name]="swapOffIcon()" [hover]="hoverIcon()" class="swap-off" [size]="size()" />
    </ng-template>
  `,
})
export class Swap {
  // eslint-disable-next-line @angular-eslint/no-output-native -- pre-existing public API; renaming `click` breaks every pc-swap consumer and is out of scope here
  public readonly click = output<void>();

  /** The button's accessible name. Required in practice: the button holds only icons. */
  public ariaLabel = input<string | null>(null, { alias: 'aria-label' });

  /** Icon only, with no button and no click output: for use inside a button that does the work. */
  public decorative = input(false);

  /** Set when the swap shows or hides a section, so the state is announced. */
  public expanded = input<boolean | null>(null);

  public animation = input<'flip' | 'rotate'>('rotate');

  public checked = input<boolean>(false);
  public hoverIcon = input<PcIconNameType | null>(null);
  public size = input(6);

  public swapOffIcon = input.required<PcIconNameType>();

  public swapOnIcon = input.required<PcIconNameType>();

  public emitClick(event: Event) {
    event.stopPropagation();
    this.click.emit();
  }
}
