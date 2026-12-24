import { Component, input } from '@angular/core';
import { FormField } from '@angular/forms/signals';

@Component({
  selector: 'pc-textarea',
  imports: [FormField],
  // Block, so the vertical spacing a form puts between its fields also applies to this one.
  host: { class: 'block' },
  template: `
    <div class="flex flex-col gap-1 w-full">
      @if (label()) {
        <label class="label py-0 pl-1">
          <span class="label-text text-xs font-semibold text-base-content/70">{{ label() }}</span>
        </label>
      }

      <textarea
        [placeholder]="placeholder()"
        [formField]="formField()"
        [rows]="rows()"
        class="textarea textarea-bordered w-full"
        [class.textarea-error]="
          hasError() || (formField()().invalid() && (formField()().dirty() || formField()().touched()))
        "
      ></textarea>

      @if ((hasError() || formField()().invalid()) && (formField()().dirty() || formField()().touched())) {
        @for (err of formField()().errors(); track err) {
          <p class="text-[11px] text-error pl-1">{{ err.message }}</p>
        }
      }
    </div>
  `,
})
export class Textarea {
  public label = input<string>();
  public placeholder = input<string>('');
  public rows = input<number>(3);
  public formField = input.required<any>();
  public hasError = input<boolean>(false);
}
