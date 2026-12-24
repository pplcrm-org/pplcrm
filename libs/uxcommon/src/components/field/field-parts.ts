import { Component, input } from '@angular/core';

/** The label of a field, with the one mark for a required field. */
@Component({
  selector: 'pc-field-label',
  host: { class: 'contents' },
  template: `
    <label class="label py-0 pl-1" [attr.for]="for()">
      <span class="label-text text-xs font-semibold text-base-content/70"
        >{{ text() }}
        @if (required()) {
          <!-- The control itself says it is required, so the mark is not read out. -->
          <span class="text-error" aria-hidden="true">*</span>
        }
      </span>
    </label>
  `,
})
export class FieldLabel {
  public readonly for = input.required<string>();
  public readonly required = input<boolean>(false);
  public readonly text = input.required<string>();
}

/** The hint and the errors under a field. */
@Component({
  selector: 'pc-field-notes',
  host: { class: 'contents' },
  template: `
    @if (hint()) {
      <p class="pl-1 text-xs text-base-content/60" [id]="hintId()">{{ hint() }}</p>
    }
    @if (messages().length) {
      <div [id]="errorId()">
        @for (message of messages(); track $index) {
          <p class="pl-1 text-xs text-error">{{ message }}</p>
        }
      </div>
    }
  `,
})
export class FieldNotes {
  public readonly errorId = input.required<string>();
  public readonly hint = input<string>();
  public readonly hintId = input.required<string>();
  public readonly messages = input.required<string[]>();
}
