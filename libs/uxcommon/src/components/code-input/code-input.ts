import { Component, computed, input, model } from '@angular/core';
import type { FormValueControl } from '@angular/forms/signals';

import { FieldLabel } from '../field/field-parts';

/** Every code that pplCRM sends has six digits. */
export const CODE_LENGTH = 6;
const BOXES = Array.from({ length: CODE_LENGTH }, (_, i) => i);

let nextId = 0;

/**
 * The field for a one-time code: one box for each digit. It is a single real input, so a phone can fill in
 * the code from the message, and a code pasted with spaces ("123 456") is accepted.
 *
 * Bind it with `[formField]` in a form, or with `[(value)]` without one.
 */
@Component({
  selector: 'pc-code-input',
  imports: [FieldLabel],
  host: { class: 'flex flex-col gap-1' },
  template: `
    @if (label(); as text) {
      <pc-field-label [for]="controlId" [text]="text" />
    }
    <label class="otp" [class.otp-lg]="size() === 'lg'" [class.otp-error]="showsError()">
      @for (box of boxes; track box) {
        <span></span>
      }
      <!-- DaisyUI reads :valid to know that the last box is filled, which needs required and pattern. -->
      <input
        type="text"
        inputmode="numeric"
        autocomplete="one-time-code"
        pattern="[0-9]{6}"
        required
        [id]="controlId"
        [value]="value()"
        [disabled]="disabled()"
        [attr.aria-label]="label() ? null : ariaLabel()"
        [attr.aria-invalid]="showsError() || null"
        (input)="onInput($event)"
        (blur)="touched.set(true)"
      />
    </label>
  `,
})
export class CodeInput implements FormValueControl<string> {
  public readonly value = model('');
  public readonly touched = model(false);
  public readonly disabled = input(false);
  public readonly invalid = input(false);

  /** The name when there is no visible label. */
  public readonly ariaLabel = input('6-digit code');
  public readonly label = input<string>();
  /** `lg` for a phone held at arm's length. */
  public readonly size = input<'md' | 'lg'>('md');

  protected readonly boxes = BOXES;
  protected readonly controlId = `pc-code-${(nextId += 1)}`;
  protected readonly showsError = computed(() => this.invalid() && this.touched());

  protected onInput(event: Event): void {
    if (!(event.target instanceof HTMLInputElement)) return;
    const digits = event.target.value.replace(/\D/g, '').slice(0, CODE_LENGTH);
    // Written back here: the binding does not run when the digits are the same as before.
    if (event.target.value !== digits) event.target.value = digits;
    this.value.set(digits);
  }
}
