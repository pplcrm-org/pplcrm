import { Component, ElementRef, OnInit, afterNextRender, inject, input, output, signal } from '@angular/core';
import { FormField, email, form, maxLength } from '@angular/forms/signals';
import { AlertService } from '@uxcommon/components/alerts/alert-service';

import { PERSON_NAME_MAX_LENGTH } from '../../../../../../../libs/common/src';
import { getUserErrorMessage } from '../../../services/api/user-message';
import { focusFirstInvalidField } from '../../../services/focus-first-invalid-field';
import { RecordListsService } from '../../../services/record-lists.service';
import { PersonsService } from '../services/persons-service';

/** A person this form has just stored. */
export interface AddedPerson {
  id: string;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
}

/** What was typed in a people search, as the start of a new person: an email address or a name. */
function fromTyped(typed: string): { first_name: string; last_name: string; email: string } {
  const text = typed.trim();
  if (text.includes('@')) return { first_name: '', last_name: '', email: text };
  const [first = '', ...rest] = text.split(/\s+/);
  return { first_name: first, last_name: rest.join(' '), email: '' };
}

/**
 * Adds somebody who is not in the workspace yet, in the middle of another task: a walk-in at an event.
 * Only a name is needed. It stores the person and hands them on; what happens with them is the page's.
 */
@Component({
  selector: 'pc-new-person-inline',
  imports: [FormField],
  template: `
    <div class="flex flex-col gap-3 rounded-lg border border-base-300 p-3" (keydown.enter)="onEnter($event)">
      <p class="text-xs font-semibold">New person</p>
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        @for (field of fields; track field.key) {
          <div class="flex flex-col gap-1">
            <label class="text-xs" [for]="'new-person-' + field.key">{{ field.label }}</label>
            <input
              class="input input-bordered input-sm w-full"
              autocomplete="off"
              [id]="'new-person-' + field.key"
              [type]="field.type"
              [class.input-error]="isInvalid(field.key)"
              [attr.aria-invalid]="isInvalid(field.key)"
              [formField]="personForm[field.key]"
            />
          </div>
        }
      </div>
      @if (showErrors() && !isNamed()) {
        <p class="text-xs text-error">Enter a first or a last name.</p>
      }
      @if (showErrors() && personForm.email().invalid()) {
        <p class="text-xs text-error">Enter a complete email address, or leave it empty.</p>
      }
      <div class="flex flex-wrap justify-end gap-2">
        <button
          type="button"
          class="btn btn-outline btn-accent btn-sm"
          [disabled]="saving()"
          (click)="cancelled.emit()"
        >
          Cancel
        </button>
        <button type="button" class="btn btn-primary btn-sm" [disabled]="saving()" (click)="save()">
          {{ saveLabel() }}
        </button>
      </div>
    </div>
  `,
})
export class NewPersonInline implements OnInit {
  private readonly alerts = inject(AlertService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly persons = inject(PersonsService);
  private readonly recordLists = inject(RecordListsService);

  /** The text of the search that found nobody. */
  public readonly typed = input('');
  public readonly saveLabel = input('Add person');

  public readonly added = output<AddedPerson>();
  public readonly cancelled = output<void>();

  protected readonly fields = [
    { key: 'first_name', label: 'First name', type: 'text' },
    { key: 'last_name', label: 'Last name', type: 'text' },
    { key: 'email', label: 'Email (optional)', type: 'email' },
    { key: 'mobile', label: 'Mobile (optional)', type: 'tel' },
  ] as const;

  protected readonly saving = signal(false);
  protected readonly showErrors = signal(false);
  protected readonly person = signal({ first_name: '', last_name: '', email: '', mobile: '' });
  protected readonly personForm = form(this.person, (p) => {
    maxLength(p.first_name, PERSON_NAME_MAX_LENGTH);
    maxLength(p.last_name, PERSON_NAME_MAX_LENGTH);
    email(p.email);
  });

  constructor() {
    afterNextRender(() => {
      this.host.nativeElement.querySelector<HTMLInputElement>('#new-person-first_name')?.focus();
    });
  }

  public ngOnInit(): void {
    this.person.update((p) => ({ ...p, ...fromTyped(this.typed()) }));
  }

  protected isNamed(): boolean {
    return Boolean(this.person().first_name.trim() || this.person().last_name.trim());
  }

  protected isInvalid(key: 'first_name' | 'last_name' | 'email' | 'mobile'): boolean {
    if (!this.showErrors()) return false;
    return this.personForm[key]().invalid() || (key === 'first_name' && !this.isNamed());
  }

  protected onEnter(event: Event): void {
    if (!(event.target instanceof HTMLInputElement)) return;
    event.preventDefault();
    void this.save();
  }

  protected async save(): Promise<void> {
    if (this.saving()) return;
    this.showErrors.set(true);
    if (!this.isNamed() || this.personForm().invalid()) {
      focusFirstInvalidField(this.host.nativeElement);
      return;
    }
    const typed = this.person();
    const person = {
      first_name: typed.first_name.trim() || null,
      last_name: typed.last_name.trim() || null,
      email: typed.email.trim() || null,
      mobile: typed.mobile.trim() || null,
    };
    this.saving.set(true);
    try {
      const created = await this.persons.add(person, { context: { skipErrorHandler: true } });
      this.recordLists.reload('persons');
      this.added.emit({ id: String(created.id), ...person });
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'Could not add the person. Please try again.'));
    } finally {
      this.saving.set(false);
    }
  }
}
