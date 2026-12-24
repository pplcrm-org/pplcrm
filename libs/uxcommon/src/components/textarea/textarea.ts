import { Component, input } from '@angular/core';
import { FormField } from '@angular/forms/signals';

import { FieldBase } from '../field/field-base';
import { FieldLabel, FieldNotes } from '../field/field-parts';

@Component({
  selector: 'pc-textarea',
  imports: [FieldLabel, FieldNotes, FormField],
  // Block, so the vertical spacing a form puts between its fields also applies to this one.
  host: { class: 'block' },
  template: `
    <div class="flex flex-col gap-1 w-full">
      @if (label(); as text) {
        <pc-field-label [for]="controlId" [text]="text" [required]="isRequired()" />
      }

      <textarea
        [id]="controlId"
        [placeholder]="placeholder()"
        [formField]="formField()"
        [rows]="rows()"
        class="textarea textarea-bordered w-full"
        [class.textarea-error]="isInvalid()"
        [attr.aria-describedby]="describedBy()"
        [attr.aria-invalid]="isInvalid() || null"
        [attr.aria-label]="accessibleName()"
        [attr.aria-required]="isRequired() || null"
        [attr.autocomplete]="autocomplete() ?? null"
      ></textarea>

      <pc-field-notes [errorId]="errorId" [hint]="hint()" [hintId]="hintId" [messages]="messages()" />
    </div>
  `,
})
export class Textarea extends FieldBase<string> {
  public readonly rows = input<number>(3);
}
