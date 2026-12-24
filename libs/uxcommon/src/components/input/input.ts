import { Component, input, output } from '@angular/core';
import { FormField } from '@angular/forms/signals';

import { FieldBase } from '../field/field-base';
import { FieldLabel, FieldNotes } from '../field/field-parts';

@Component({
  selector: 'pc-input',
  imports: [FieldLabel, FieldNotes, FormField],
  host: { class: 'block' },
  template: `
    <div class="flex flex-col gap-1 w-full">
      @if (label(); as text) {
        <pc-field-label [for]="controlId" [text]="text" [required]="isRequired()" />
      }

      <label class="input w-full flex items-center gap-2" [class.input-error]="isInvalid()">
        <ng-content select="[pc-prefix]"></ng-content>
        <input
          [id]="controlId"
          [type]="type()"
          [placeholder]="placeholder()"
          [formField]="formField()"
          class="grow"
          [attr.aria-describedby]="describedBy()"
          [attr.aria-invalid]="isInvalid() || null"
          [attr.aria-label]="accessibleName()"
          [attr.aria-required]="isRequired() || null"
          [attr.autocomplete]="autocomplete() ?? null"
          [attr.inputmode]="inputmode() ?? null"
          (blur)="blurred.emit()"
        />
        <ng-content select="[pc-suffix]"></ng-content>
      </label>

      <pc-field-notes [errorId]="errorId" [hint]="hint()" [hintId]="hintId" [messages]="messages()" />
    </div>
  `,
})
export class Input extends FieldBase<string | number | boolean | Date | null> {
  /** The keyboard a phone shows, when `type` does not already choose it. */
  public readonly inputmode = input<'decimal' | 'email' | 'numeric' | 'tel' | 'text' | 'url'>();
  public readonly type = input<string>('text');
  public readonly blurred = output<void>();
}
