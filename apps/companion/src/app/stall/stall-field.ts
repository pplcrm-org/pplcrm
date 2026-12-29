import { Component, computed, input, output } from '@angular/core';

import { FORM_SUBMISSION_MAX_VALUE_LENGTH, type FormField } from '@common/companion';

/** Between the options a person ticked for one question, as the public form page writes them. */
const ANSWER_SEPARATOR = ', ';

/** The keyboard a tablet shows for a contact field. Never the input type, which invites autofill. */
const INPUT_MODES: Readonly<Record<string, string>> = { email: 'email', mobile: 'tel', zip: 'text' };

/**
 * One question of the sign-up sheet, sized for a finger on a tablet.
 *
 * It differs from the field of the public web form in one way that matters: the browser must never
 * offer what an earlier person typed. So every control switches autofill off, has a name that is new
 * for each person (`person`), and is a plain text input with only the keyboard chosen by `inputmode`.
 * The page builds new fields for each person, so nothing typed stays in the document either.
 */
@Component({
  selector: 'pc-stall-field',
  host: { class: 'block', '[class.md:landscape:col-span-2]': 'wide()' },
  template: `
    @let field = question();
    @if (field.type === 'checks') {
      <fieldset class="flex flex-col" [attr.aria-describedby]="error() ? errorId() : null">
        <legend class="mb-2 text-base font-medium">
          {{ field.label }}
          @if (field.required) {
            <span class="text-error" aria-hidden="true">*</span>
            <span class="sr-only">(required)</span>
          }
        </legend>
        @for (option of field.options ?? []; track option; let first = $first) {
          <label class="flex min-h-14 items-center gap-4 text-lg">
            <input
              type="checkbox"
              class="checkbox checkbox-lg"
              autocomplete="off"
              [attr.name]="controlName() + '-' + $index"
              [attr.data-answer]="first ? field.key : null"
              (change)="toggle(option)"
            />
            {{ option }}
          </label>
        }
      </fieldset>
    } @else {
      <label class="mb-2 block text-base font-medium" [attr.for]="controlId()">
        {{ field.label }}
        @if (field.required) {
          <span class="text-error" aria-hidden="true">*</span>
          <span class="sr-only">(required)</span>
        }
      </label>
      @switch (field.type) {
        @case ('area') {
          <textarea
            class="textarea min-h-32 w-full text-lg"
            autocomplete="off"
            autocorrect="off"
            data-lpignore="true"
            data-form-type="other"
            [class.textarea-error]="!!error()"
            [id]="controlId()"
            [attr.name]="controlName()"
            [attr.data-answer]="field.key"
            [attr.aria-required]="field.required"
            [attr.aria-invalid]="!!error()"
            [attr.aria-describedby]="error() ? errorId() : null"
            [attr.maxlength]="maxLength"
            [placeholder]="field.placeholder ?? ''"
            (input)="answered.emit($any($event.target).value)"
          ></textarea>
        }
        @case ('select') {
          <select
            class="select min-h-14 w-full text-lg"
            autocomplete="off"
            [class.select-error]="!!error()"
            [id]="controlId()"
            [attr.name]="controlName()"
            [attr.data-answer]="field.key"
            [attr.aria-required]="field.required"
            [attr.aria-invalid]="!!error()"
            [attr.aria-describedby]="error() ? errorId() : null"
            (change)="answered.emit($any($event.target).value)"
          >
            <option value="">Choose…</option>
            @for (option of field.options ?? []; track option) {
              <option [value]="option">{{ option }}</option>
            }
          </select>
        }
        @case ('checkbox') {
          <label class="flex min-h-14 items-center gap-4 text-lg">
            <input
              type="checkbox"
              class="checkbox checkbox-lg"
              autocomplete="off"
              [id]="controlId()"
              [attr.name]="controlName()"
              [attr.data-answer]="field.key"
              [attr.aria-invalid]="!!error()"
              [attr.aria-describedby]="error() ? errorId() : null"
              (change)="answered.emit($any($event.target).checked ? 'yes' : '')"
            />
            Yes
          </label>
        }
        @default {
          <input
            class="input min-h-14 w-full text-lg"
            type="text"
            autocomplete="off"
            autocorrect="off"
            spellcheck="false"
            data-lpignore="true"
            data-form-type="other"
            [class.input-error]="!!error()"
            [id]="controlId()"
            [attr.name]="controlName()"
            [attr.inputmode]="inputMode()"
            [attr.autocapitalize]="field.key === 'email' ? 'none' : 'sentences'"
            [attr.data-answer]="field.key"
            [attr.aria-required]="field.required"
            [attr.aria-invalid]="!!error()"
            [attr.aria-describedby]="error() ? errorId() : null"
            [attr.maxlength]="maxLength"
            [placeholder]="field.placeholder ?? ''"
            (input)="answered.emit($any($event.target).value)"
          />
        }
      }
    }
    @if (error()) {
      <p class="mt-2 text-base text-error" role="alert" [id]="errorId()">{{ error() }}</p>
    }
    @if (field.help) {
      <p class="mt-2 text-sm text-base-content/70">{{ field.help }}</p>
    }
  `,
})
export class StallField {
  public readonly question = input.required<FormField>();
  /** Counts the people who have used the sheet. Part of every control's name. */
  public readonly person = input.required<number>();
  public readonly error = input<string>();
  public readonly answered = output<string>();

  protected readonly controlId = computed(() => `stall-${this.person()}-${this.question().key}`);
  protected readonly controlName = computed(() => `entry${this.person()}-${this.question().key}`);
  protected readonly errorId = computed(() => `${this.controlId()}-error`);
  protected readonly inputMode = computed(() => INPUT_MODES[this.question().key] ?? 'text');
  protected readonly wide = computed(() => this.question().type === 'area' || this.question().type === 'checks');

  /** The longest answer the server stores. A longer one would be refused when the tablet uploads it. */
  protected readonly maxLength = FORM_SUBMISSION_MAX_VALUE_LENGTH;

  private readonly ticked = new Set<string>();

  protected toggle(option: string): void {
    if (this.ticked.has(option)) this.ticked.delete(option);
    else this.ticked.add(option);
    const inOrder = (this.question().options ?? []).filter((each) => this.ticked.has(each));
    this.answered.emit(inOrder.join(ANSWER_SEPARATOR));
  }
}
