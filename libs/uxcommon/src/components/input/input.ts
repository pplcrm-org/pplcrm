import { Component, Directive, ElementRef, inject, input, output } from '@angular/core';
import { FormField } from '@angular/forms/signals';

import { FieldBase } from '../field/field-base';
import { FieldLabel, FieldNotes } from '../field/field-parts';

/**
 * Sets the type while the control is made. Angular decides at that moment whether to watch for a date or a
 * time that is only half typed; a type set by a binding comes too late, and such a value would be saved as empty.
 *
 * Angular's watch is a CSS animation that also starts when the control appears on the page. Angular then
 * writes the unchanged value back, which marks the field as changed before anyone has typed. So the
 * animation is passed on only while the value is half typed, and once more when the reader clears it.
 */
@Directive({
  selector: 'input[pcInitialType]',
  host: { '(animationstart)': 'onValidityAnimation($event)' },
})
export class InitialType {
  private readonly control = inject<ElementRef<HTMLInputElement>>(ElementRef).nativeElement;
  private readonly field = inject(Input);
  private halfTyped = false;

  constructor() {
    this.control.type = this.field.type();
  }

  protected onValidityAnimation(event: Event): void {
    const wasHalfTyped = this.halfTyped;
    this.halfTyped = this.control.validity.badInput;
    const clearedByReader = wasHalfTyped && this.control.ownerDocument.activeElement === this.control;
    if (this.halfTyped) this.field.formField()().markAsDirty();
    else if (!clearedByReader) event.stopImmediatePropagation();
  }
}

@Component({
  selector: 'pc-input',
  imports: [FieldLabel, FieldNotes, FormField, InitialType],
  host: { class: 'block' },
  template: `
    <div class="flex flex-col gap-1 w-full">
      @if (label(); as text) {
        <pc-field-label [for]="controlId" [text]="text" [required]="isRequired()" />
      }

      <label class="input w-full flex items-center gap-2" [class.input-error]="isInvalid()">
        <ng-content select="[pc-prefix]"></ng-content>
        <!-- Always true: a view made here can already read the inputs of this component. -->
        @if (type()) {
          <input
            pcInitialType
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
        }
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
