import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  inject,
  input,
  output,
  viewChild,
} from '@angular/core';
import { Icon } from '@icons/icon';
import type { ItemMove } from './item-move';

/**
 * The "Move up" and "Move down" buttons of one item in a list that can also be reordered by dragging.
 * `moved` has the same fields as a drop event, so one handler serves both. The list must track its items by
 * id: the buttons then belong to the item, and keep the focus after it moved.
 */
@Component({
  selector: 'pc-move-buttons',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'inline-flex shrink-0 items-center' },
  template: `
    @if (count() > 1) {
      <button
        #up
        type="button"
        class="btn btn-ghost btn-xs btn-square text-base-content/60 hover:text-base-content"
        title="Move up"
        [attr.aria-label]="'Move ' + name() + ' up'"
        [disabled]="disabled() || index() === 0"
        (click)="move(-1)"
      >
        <pc-icon name="chevron-up" [size]="3"></pc-icon>
      </button>
      <button
        #down
        type="button"
        class="btn btn-ghost btn-xs btn-square text-base-content/60 hover:text-base-content"
        title="Move down"
        [attr.aria-label]="'Move ' + name() + ' down'"
        [disabled]="disabled() || index() === count() - 1"
        (click)="move(1)"
      >
        <pc-icon name="chevron-down" [size]="3"></pc-icon>
      </button>
    }
  `,
})
export class MoveButtons {
  private readonly injector = inject(Injector);
  private readonly up = viewChild<ElementRef<HTMLButtonElement>>('up');
  private readonly down = viewChild<ElementRef<HTMLButtonElement>>('down');

  /** The place of the item in the list, from 0. */
  public readonly index = input.required<number>();
  /** How many items the list has. A single item has no buttons. */
  public readonly count = input.required<number>();
  /** What a screen reader calls the item. */
  public readonly name = input.required<string>();
  public readonly disabled = input(false);

  public readonly moved = output<ItemMove>();

  protected move(by: -1 | 1): void {
    const previousIndex = this.index();
    this.moved.emit({ previousIndex, currentIndex: previousIndex + by });
    // The browser drops the focus when the row is put in its new place.
    afterNextRender({ write: () => this.focus(by) }, { injector: this.injector });
  }

  /** Focuses the button that was used, or the other one when the item has reached the end of the list. */
  private focus(by: -1 | 1): void {
    const used = (by < 0 ? this.up() : this.down())?.nativeElement;
    const other = (by < 0 ? this.down() : this.up())?.nativeElement;
    (used?.disabled ? other : used)?.focus();
  }
}
