import { Component, DestroyRef, ElementRef, inject, input, linkedSignal, output, viewChild } from '@angular/core';
import { SEARCH_TYPING_PAUSE_MS } from '@frontend/services/api/search-service';
import { Icon } from '@uxcommon/components/icons/icon';

const MAX_TYPED_LENGTH = 200;

/** The search box above the email list. It waits for a pause in the typing before it searches. */
@Component({
  selector: 'pc-email-search-box',
  imports: [Icon],
  template: `
    <label class="input input-sm w-full gap-2">
      <pc-icon name="magnifying-glass" [size]="4" class="text-base-content/50" />
      <input
        #box
        type="search"
        autocomplete="off"
        class="[&::-webkit-search-cancel-button]:hidden"
        [attr.aria-label]="label()"
        [placeholder]="label()"
        [attr.maxlength]="maxLength"
        [value]="typed()"
        (input)="onType(box.value)"
        (keydown.enter)="searchNow()"
        (keydown.escape)="onEscape($event)"
      />
      @if (typed()) {
        <button type="button" class="btn btn-ghost btn-xs btn-circle" aria-label="Clear search" (click)="clear()">
          <pc-icon name="x-mark" [size]="4" />
        </button>
      }
    </label>
  `,
})
export class EmailSearchBox {
  public readonly label = input.required<string>();
  /** The search the list shows now. */
  public readonly applied = input.required<string>();
  public readonly searched = output<string>();

  protected readonly maxLength = MAX_TYPED_LENGTH;
  /** The box as typed. The applied search has no spaces around it, and must not take them out of the box. */
  protected readonly typed = linkedSignal<string, string>({
    source: () => this.applied(),
    computation: (applied, previous) => (previous?.value.trim() === applied ? previous.value : applied),
  });

  private readonly box = viewChild.required<ElementRef<HTMLInputElement>>('box');
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.timer));
  }

  protected onType(text: string): void {
    this.typed.set(text);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.searchNow(), SEARCH_TYPING_PAUSE_MS);
  }

  protected searchNow(): void {
    clearTimeout(this.timer);
    this.searched.emit(this.typed().trim());
  }

  protected clear(): void {
    this.typed.set('');
    this.searchNow();
    this.box().nativeElement.focus();
  }

  /** Escape in an empty box is left to the page. */
  protected onEscape(event: Event): void {
    if (!this.typed()) return;
    event.preventDefault();
    event.stopPropagation();
    this.clear();
  }
}
