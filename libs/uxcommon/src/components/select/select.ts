import { Component } from '@angular/core';
import { FormField } from '@angular/forms/signals';

import { FieldBase } from '../field/field-base';
import { FieldLabel, FieldNotes } from '../field/field-parts';

@Component({
  selector: 'pc-select',
  imports: [FieldLabel, FieldNotes, FormField],
  template: `
    <div class="flex flex-col gap-1 w-full">
      @if (label(); as text) {
        <pc-field-label [for]="controlId" [text]="text" [required]="isRequired()" />
      }

      <select
        [id]="controlId"
        [formField]="formField()"
        class="select select-bordered w-full"
        [class.select-error]="isInvalid()"
        [attr.aria-describedby]="describedBy()"
        [attr.aria-invalid]="isInvalid() || null"
        [attr.aria-label]="accessibleName()"
        [attr.aria-required]="isRequired() || null"
        [attr.autocomplete]="autocomplete() ?? null"
      >
        @if (placeholder()) {
          <option value="">{{ placeholder() }}</option>
        }
        <ng-content></ng-content>
      </select>

      <pc-field-notes [errorId]="errorId" [hint]="hint()" [hintId]="hintId" [messages]="messages()" />
    </div>
  `,
})
export class Select extends FieldBase<string> {}
