import { Component, input, model } from '@angular/core';

export interface SegmentedOption<T extends string> {
  id: T;
  label: string;
  count?: number;
}

/** One choice out of two or three that changes what a list or a map shows. */
@Component({
  selector: 'pc-segmented-choice',
  host: { class: 'block' },
  template: `
    <div class="flex gap-1 rounded-xl bg-base-200 p-1" role="group" [attr.aria-label]="label()">
      @for (option of options(); track option.id) {
        <button
          type="button"
          class="flex min-h-11 flex-1 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-sm transition-colors"
          [class]="
            value() === option.id
              ? 'bg-primary font-semibold text-primary-content'
              : 'font-medium text-base-content/80 hover:bg-base-content/5'
          "
          [attr.aria-pressed]="value() === option.id"
          (click)="value.set(option.id)"
        >
          {{ option.label }}
          @if (option.count !== undefined) {
            <span class="text-xs tabular-nums opacity-80">{{ option.count }}</span>
          }
        </button>
      }
    </div>
  `,
})
export class SegmentedChoice<T extends string> {
  public readonly options = input.required<readonly SegmentedOption<T>[]>();
  public readonly value = model.required<T>();
  /** What the choice is about, for a screen reader. */
  public readonly label = input.required<string>();
}
