import { Component, computed, input, output } from '@angular/core';
import { contactFieldInput } from '@common';

import { answerErrorId, answerHelpId, answerId } from '../../public-answers';

/** One question on a public page. */
export interface PublicQuestion {
  key: string;
  label: string;
  required?: boolean;
  /** `checks` is a group of boxes, `checkbox` a single "Yes" box. Anything else is one line of text. */
  type: string;
  options?: readonly (string | { value: string; label: string })[];
  help?: string | null;
  placeholder?: string | null;
}

/**
 * A question with its label, control, help and error, for the pages supporters fill in. It decides the
 * keyboard, the browser's autofill and the size to touch, and connects the texts for a screen reader.
 */
@Component({
  selector: 'pc-public-field',
  host: { class: 'block' },
  template: `
    @let field = question();
    @if (field.type === 'checks') {
      <fieldset class="flex flex-col" [attr.aria-describedby]="describedBy()">
        <legend class="mb-1 text-sm font-medium">
          {{ field.label }}
          @if (field.required) {
            <span class="text-error" aria-hidden="true">*</span>
            <span class="sr-only">(required)</span>
          }
        </legend>
        @for (option of options(); track option.value; let first = $first) {
          <label class="flex min-h-11 items-center gap-3 text-sm">
            <input
              type="checkbox"
              class="checkbox checkbox-sm"
              [attr.data-answer]="first ? field.key : null"
              [attr.aria-describedby]="first && error() ? errorId() : null"
              (change)="toggle(option.value)"
            />
            {{ option.label }}
          </label>
        }
      </fieldset>
    } @else {
      <label class="mb-2 block text-sm font-medium" [id]="controlId() + '-label'" [attr.for]="controlId()">
        {{ field.label }}
        @if (field.required) {
          <span class="text-error" aria-hidden="true">*</span>
        }
      </label>
      @switch (field.type) {
        @case ('area') {
          <textarea
            class="textarea min-h-24 w-full text-base sm:text-sm"
            [class.textarea-error]="!!error()"
            [id]="controlId()"
            [attr.data-answer]="field.key"
            [attr.aria-required]="!!field.required"
            [attr.aria-invalid]="!!error()"
            [attr.aria-describedby]="describedBy()"
            [placeholder]="field.placeholder ?? ''"
            (input)="answered.emit($any($event.target).value)"
          ></textarea>
        }
        @case ('select') {
          <select
            class="select min-h-11 w-full text-base sm:text-sm"
            [class.select-error]="!!error()"
            [id]="controlId()"
            [attr.autocomplete]="contact().autocomplete"
            [attr.data-answer]="field.key"
            [attr.aria-required]="!!field.required"
            [attr.aria-invalid]="!!error()"
            [attr.aria-describedby]="describedBy()"
            (change)="answered.emit($any($event.target).value)"
          >
            <option value="">Choose…</option>
            @for (option of options(); track option.value) {
              <option [value]="option.value">{{ option.label }}</option>
            }
          </select>
        }
        @case ('checkbox') {
          <label class="flex min-h-11 items-center gap-3 text-sm">
            <input
              type="checkbox"
              class="checkbox checkbox-sm"
              [id]="controlId()"
              [attr.data-answer]="field.key"
              [attr.aria-labelledby]="controlId() + '-label ' + controlId() + '-yes'"
              [attr.aria-required]="!!field.required"
              [attr.aria-invalid]="!!error()"
              [attr.aria-describedby]="describedBy()"
              (change)="answered.emit($any($event.target).checked ? 'yes' : '')"
            />
            <span [id]="controlId() + '-yes'">Yes</span>
          </label>
        }
        @default {
          <input
            class="input min-h-11 w-full text-base sm:text-sm"
            [class.input-error]="!!error()"
            [id]="controlId()"
            [type]="contact().type"
            [attr.autocomplete]="contact().autocomplete"
            [attr.data-answer]="field.key"
            [attr.aria-required]="!!field.required"
            [attr.aria-invalid]="!!error()"
            [attr.aria-describedby]="describedBy()"
            [placeholder]="field.placeholder ?? ''"
            (input)="answered.emit($any($event.target).value)"
          />
        }
      }
    }
    @if (error()) {
      <p class="mt-1 text-sm text-error" [id]="errorId()">{{ error() }}</p>
    }
    @if (field.help) {
      <p class="mt-1 text-xs text-base-content/65" [id]="helpId()">{{ field.help }}</p>
    }
  `,
})
export class PublicField {
  public readonly question = input.required<PublicQuestion>();
  /** What is wrong with the answer, once the visitor tried to send it. */
  public readonly error = input<string>();
  /** Set it on a page with more than one form, so that their fields do not share an id. */
  public readonly scope = input('');
  /** The new answer. Several ticked boxes are joined with commas, and an empty text is no answer. */
  public readonly answered = output<string>();

  protected readonly controlId = computed(() => answerId(this.question().key, this.scope()));
  protected readonly errorId = computed(() => answerErrorId(this.question().key, this.scope()));
  protected readonly helpId = computed(() => answerHelpId(this.question().key, this.scope()));
  protected readonly contact = computed(() => contactFieldInput(this.question().key));
  protected readonly options = computed(() =>
    (this.question().options ?? []).map((option) =>
      typeof option === 'string' ? { value: option, label: option } : option,
    ),
  );
  /** The texts a screen reader reads after the label: what is wrong, then the help. */
  protected readonly describedBy = computed(() => {
    const ids = [...(this.error() ? [this.errorId()] : []), ...(this.question().help ? [this.helpId()] : [])];
    return ids.length ? ids.join(' ') : null;
  });

  private readonly ticked = new Set<string>();

  protected toggle(value: string): void {
    if (!this.ticked.delete(value)) this.ticked.add(value);
    this.answered.emit([...this.ticked].join(', '));
  }
}
