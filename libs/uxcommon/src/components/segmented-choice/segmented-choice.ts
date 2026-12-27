import { Component, booleanAttribute, computed, input, model } from '@angular/core';

export interface SegmentedOption<T extends string | number> {
  id: T;
  label: string;
  count?: number;
}

let nextId = 0;

/**
 * Pick one of two to five short options, all in view: walk or drive, light or dark, all or any. These are
 * real radio buttons, so the arrow keys move the choice and a screen reader says "2 of 3".
 *
 * Not for moving between sections (`pc-tab-bar`), for a choice that a second tap takes back (a radio button
 * cannot be cleared), for options that need a sentence each (a list of radio buttons), or for more than five
 * (a select).
 */
@Component({
  selector: 'pc-segmented-choice',
  host: { '[class]': "size() === 'lg' ? 'block' : 'inline-block shrink-0 align-middle'" },
  template: `
    <div
      class="relative grid auto-cols-fr grid-flow-col bg-base-200"
      [class]="size() === 'lg' ? 'rounded-xl p-1' : 'rounded-lg p-0.5'"
      role="radiogroup"
      [attr.aria-label]="label()"
    >
      <!-- The fill. It moves by its own width, which is the width of one option. In a high-contrast theme
           the browser removes its colour, so it gets an outline there. -->
      @if (index() >= 0) {
        <span
          class="absolute left-(--pad) top-(--pad) bottom-(--pad) bg-primary transition-transform duration-150 ease-out forced-colors:outline-2"
          [class]="size() === 'lg' ? 'rounded-lg [--pad:0.25rem]' : 'rounded-md [--pad:0.125rem]'"
          [class.opacity-50]="disabled()"
          [style.width]="'calc((100% - 2 * var(--pad)) / ' + options().length + ')'"
          [style.transform]="'translateX(' + index() * 100 + '%)'"
          aria-hidden="true"
        ></span>
      }
      @for (option of options(); track option.id) {
        <label
          class="relative flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors duration-150 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-primary"
          [class]="
            (size() === 'lg'
              ? 'min-h-11 rounded-lg px-2 text-sm '
              : 'min-h-7 rounded-md px-3 text-xs pointer-coarse:min-h-10 ') +
            (value() === option.id
              ? 'font-semibold text-primary-content'
              : 'font-medium text-base-content/80 hover:bg-base-content/5')
          "
          [class.cursor-pointer]="!disabled()"
        >
          <!-- Over the whole option, so that the browser's own control is what is pressed and focused. -->
          <input
            type="radio"
            class="absolute inset-0 appearance-none opacity-0"
            [class.cursor-pointer]="!disabled()"
            [name]="name"
            [value]="option.id"
            [checked]="value() === option.id"
            [disabled]="disabled()"
            (change)="value.set(option.id)"
          />
          {{ option.label }}
          @if (option.count !== undefined) {
            <span class="text-xs tabular-nums opacity-80">{{ option.count }}</span>
          }
        </label>
      }
    </div>
  `,
})
export class SegmentedChoice<T extends string | number> {
  public readonly options = input.required<readonly SegmentedOption<T>[]>();
  public readonly value = model.required<T>();
  /** What the choice is about, for a screen reader. */
  public readonly label = input.required<string>();
  /** `lg` fills the width and suits a thumb: the volunteer app. `md` is as wide as its options: the CRM. */
  public readonly size = input<'md' | 'lg'>('md');
  public readonly disabled = input(false, { transform: booleanAttribute });

  protected readonly name = `pc-choice-${(nextId += 1)}`;
  protected readonly index = computed(() => this.options().findIndex((option) => option.id === this.value()));
}
