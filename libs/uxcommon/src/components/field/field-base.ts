import { Directive, booleanAttribute, computed, input } from '@angular/core';
import type { Field } from '@angular/forms/signals';

let nextId = 0;

/** What is shown for an error that has no message of its own. */
const DEFAULT_MESSAGES: Readonly<Record<string, string>> = {
  email: 'Enter a complete email address, like name@example.com.',
  required: 'Fill in this field.',
};
const FALLBACK_MESSAGE = 'Check this value.';

/**
 * What `pc-input`, `pc-select` and `pc-textarea` have in common: a label, a hint and errors that are
 * connected to the real control, so that a screen reader reads them and a click on the label focuses it.
 * `TValue` is what the control can hold.
 */
@Directive()
export abstract class FieldBase<TValue> {
  /** The name of a control that has no visible label. Prefer `label`. */
  public readonly ariaLabel = input<string>();
  /** The browser's autofill value, e.g. `given-name` on a form about the user, `off` on one about somebody else. */
  public readonly autocomplete = input<string>();
  /** An error the page found itself, e.g. "That address is in use." Shown whenever it is set. */
  public readonly error = input<string | null | undefined>();
  public readonly formField = input.required<Field<TValue>>();
  /** Marks the control as wrong when the page shows the reason elsewhere. Prefer `error`. */
  public readonly hasError = input<boolean>(false);
  /** Help that stays visible under the control. */
  public readonly hint = input<string>();
  public readonly label = input<string>();
  public readonly placeholder = input<string>('');
  /** Only needed when the form's own rules do not say it with `required()`. */
  public readonly required = input(false, { transform: booleanAttribute });

  private readonly idNumber = (nextId += 1);
  protected readonly controlId = `pc-field-${this.idNumber}`;
  protected readonly errorId = `${this.controlId}-error`;
  protected readonly hintId = `${this.controlId}-hint`;

  protected readonly isRequired = computed<boolean>(() => this.required() || this.formField()().required());

  /** Wrong, and the user has been in the field. */
  private readonly showsFormErrors = computed<boolean>(() => {
    const state = this.formField()();
    return state.invalid() && (state.dirty() || state.touched());
  });

  protected readonly messages = computed<string[]>(() => {
    const own = this.error();
    const errors: { kind?: string; message?: string }[] = this.showsFormErrors() ? this.formField()().errors() : [];
    const found = errors.map((err) => err.message || DEFAULT_MESSAGES[err.kind ?? ''] || FALLBACK_MESSAGE);
    return [...(own ? [own] : []), ...found];
  });

  protected readonly isInvalid = computed<boolean>(
    () => this.hasError() || this.messages().length > 0 || this.showsFormErrors(),
  );

  protected readonly describedBy = computed<string | null>(() => {
    const ids = [...(this.hint() ? [this.hintId] : []), ...(this.messages().length ? [this.errorId] : [])];
    return ids.length ? ids.join(' ') : null;
  });

  /** Null with a visible label, which then is the name. */
  protected readonly accessibleName = computed<string | null>(() =>
    this.label() ? null : this.ariaLabel() || this.placeholder() || null,
  );
}
