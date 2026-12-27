import type { FieldTree } from '@angular/forms/signals';
import { Component, input } from '@angular/core';
import { FormField } from '@angular/forms/signals';

@Component({
  selector: 'pc-toggle',
  host: { class: 'block' },
  imports: [FormField],
  template: `
    <div class="flex flex-col gap-1 w-full">
      <label class="label cursor-pointer justify-between gap-4 py-1">
        @if (label()) {
          <span class="min-w-0 whitespace-normal">
            <span class="label-text block text-xs font-semibold text-base-content">{{ label() }}</span>
            @if (hint(); as text) {
              <span class="mt-0.5 block text-xs font-normal text-base-content/60">{{ text }}</span>
            }
          </span>
        }
        <input
          type="checkbox"
          class="toggle toggle-primary shrink-0"
          [formField]="formField()"
          [class.toggle-error]="formField()().invalid() && (formField()().dirty() || formField()().touched())"
        />
      </label>

      @if (formField()().invalid() && (formField()().dirty() || formField()().touched())) {
        @for (err of formField()().errors(); track err) {
          <p class="text-xs text-error pl-1">{{ err.message }}</p>
        }
      }
    </div>
  `,
})
export class Toggle {
  public label = input<string>();
  /** One line under the label that says what the switch does. */
  public hint = input<string>();
  public formField = input.required<FieldTree<boolean>>();
}
