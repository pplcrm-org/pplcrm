import { Component, computed, input, output, signal } from '@angular/core';

/** The whole number in what somebody typed: "2,500", "2 500" and "2500.4" are all 2,500. */
export function wholeNumber(typed: string): number {
  return Number(typed.replace(/\.\d{0,2}$|\D/g, ''));
}

/** A number of people: a slider for a quick answer and a field for an exact one. */
@Component({
  selector: 'pc-people-input',
  host: { class: 'block' },
  template: `
    <div class="flex items-center justify-between gap-4">
      <label [for]="inputId()" class="text-[17px] font-semibold leading-tight">{{ label() }}</label>
      <input
        [id]="inputId()"
        type="text"
        inputmode="numeric"
        autocomplete="off"
        class="input w-[8.5rem] text-right text-xl font-bold tabular-nums"
        [value]="shown()"
        (focus)="draft.set(shown())"
        (input)="onType($event)"
        (blur)="draft.set(null)"
      />
    </div>
    <input
      type="range"
      min="0"
      step="1"
      class="range range-primary range-sm mt-3 w-full"
      [max]="stops().length - 1"
      [value]="position()"
      [attr.aria-label]="label() + ' slider'"
      [attr.aria-valuetext]="valueLabel()"
      (input)="onSlide($event)"
    />
  `,
})
export class PeopleInput {
  public readonly inputId = input.required<string>();
  public readonly label = input.required<string>();
  public readonly value = input.required<number>();
  /** The values the slider moves between. The field takes any number. */
  public readonly stops = input.required<readonly number[]>();
  public readonly valueChange = output<number>();

  /** What is being typed. The formatted number replaces it when the visitor leaves the field. */
  protected readonly draft = signal<string | null>(null);
  protected readonly valueLabel = computed(() => this.value().toLocaleString('en-US'));
  protected readonly shown = computed(() => this.draft() ?? this.valueLabel());
  /** The first stop that covers the number, as the price brackets do. */
  protected readonly position = computed(() => {
    const index = this.stops().findIndex((stop) => this.value() <= stop);
    return index === -1 ? this.stops().length - 1 : index;
  });

  protected onType(event: Event): void {
    if (!(event.target instanceof HTMLInputElement)) return;
    this.draft.set(event.target.value);
    this.valueChange.emit(wholeNumber(event.target.value));
  }

  protected onSlide(event: Event): void {
    if (!(event.target instanceof HTMLInputElement)) return;
    const stop = this.stops()[Number(event.target.value)];
    if (stop !== undefined) this.valueChange.emit(stop);
  }
}

export const CONTACT_STOPS = [
  0, 1_000, 2_500, 5_000, 10_000, 25_000, 50_000, 100_000, 200_000, 500_000, 1_000_000,
] as const;
