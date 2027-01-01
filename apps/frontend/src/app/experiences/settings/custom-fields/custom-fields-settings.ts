import { Component, computed, ElementRef, inject, type OnInit, signal } from '@angular/core';
import { form, validateTree } from '@angular/forms/signals';
import {
  AddCustomFieldObj,
  CUSTOM_FIELD_CHOICES_MAX,
  CUSTOM_FIELD_LIMIT,
  CUSTOM_FIELD_TYPE_LABELS,
  CUSTOM_FIELD_TYPES,
  type AddCustomFieldType,
  type CustomField,
  type CustomFieldType,
} from '@common';
import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { Input as PcInput } from '@uxcommon/components/input/input';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { RowActions } from '@uxcommon/components/row-actions/row-actions';
import { Select as PcSelect } from '@uxcommon/components/select/select';
import { Textarea as PcTextarea } from '@uxcommon/components/textarea/textarea';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { countOf } from '@uxcommon/number-text';

import { focusFirstInvalidField } from '../../../services/focus-first-invalid-field';
import { getUserErrorMessage, loadFailureReason } from '../../../services/api/user-message';
import { CustomFieldsService } from '../../../services/custom-fields.service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';

const EMPTY_FIELD: { name: string; field_type: CustomFieldType; choices: string } = {
  name: '',
  field_type: 'text',
  choices: '',
};

/** How many choices of a dropdown the list shows. */
const CHOICES_SHOWN = 5;

/** The form as the server takes it: the choices are typed one per line. */
function toInput({ name, field_type, choices }: typeof EMPTY_FIELD): AddCustomFieldType {
  const lines = choices
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  return { name, field_type, ...(field_type === 'choice' ? { choices: lines } : {}) };
}

/** The fields an organization adds to its people: add, rename, put in order and delete. */
@Component({
  selector: 'pc-custom-fields-settings',
  imports: [EmptyState, Icon, LoadFailed, PcInput, PcSelect, PcTextarea, RowActions],
  templateUrl: './custom-fields-settings.html',
})
export class CustomFieldsSettings implements OnInit {
  private readonly alerts = inject(AlertService);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly customFields = inject(CustomFieldsService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  protected readonly _loading = createLoadingGate();
  protected readonly loaded = this._loading.loaded;
  protected readonly failed = this._loading.failed;
  protected readonly reading = this._loading.active;

  protected readonly limit = CUSTOM_FIELD_LIMIT;
  protected readonly choicesMax = CUSTOM_FIELD_CHOICES_MAX;
  protected readonly types = CUSTOM_FIELD_TYPES.map((value) => ({ value, label: CUSTOM_FIELD_TYPE_LABELS[value] }));

  protected readonly fields = signal<readonly CustomField[]>([]);
  protected readonly isFull = computed(() => this.fields().length >= CUSTOM_FIELD_LIMIT);
  protected readonly saving = signal(false);

  /** The field in the form: one of the list, a new one, or none while the form is closed. */
  protected readonly editing = signal<CustomField | 'new' | null>(null);
  protected readonly payload = signal({ ...EMPTY_FIELD });
  protected readonly form = form(this.payload, (p) => {
    validateTree(p, ({ value, fieldTree }) => {
      const checked = AddCustomFieldObj.safeParse(toInput(value()));
      if (checked.success) return [];
      return checked.error.issues.map(({ path, message }) => ({
        kind: 'custom_field',
        message,
        fieldTree: path[0] === 'choices' ? fieldTree.choices : fieldTree.name,
      }));
    });
  });

  public ngOnInit(): void {
    void this.refresh();
  }

  protected async refresh(): Promise<void> {
    using _ = this._loading.begin();
    try {
      this.fields.set(await this.customFields.load());
    } catch (err) {
      this._loading.fail(loadFailureReason(err));
      if (this.loaded()) this.alerts.showError('We couldn’t load your custom fields. Refresh the page to try again.');
    }
  }

  /** "Dropdown: Small, Medium, Large and 3 more", or only the type. */
  protected describe(field: CustomField): string {
    const type = CUSTOM_FIELD_TYPE_LABELS[field.field_type];
    if (field.field_type !== 'choice') return type;
    const more = field.choices.length - CHOICES_SHOWN;
    return `${type}: ${field.choices.slice(0, CHOICES_SHOWN).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
  }

  protected openForm(field: CustomField | 'new'): void {
    this.payload.set(
      field === 'new'
        ? { ...EMPTY_FIELD }
        : { name: field.name, field_type: field.field_type, choices: field.choices.join('\n') },
    );
    this.form().reset();
    this.editing.set(field);
  }

  protected closeForm(): void {
    this.editing.set(null);
  }

  protected async save(event: Event): Promise<void> {
    event.preventDefault();
    const editing = this.editing();
    if (editing === null || this.saving()) return;
    this.form().markAsTouched();
    if (this.form().invalid()) {
      focusFirstInvalidField(this.host.nativeElement);
      return;
    }
    const input = AddCustomFieldObj.parse(toInput(this.payload()));
    await this.change(
      () =>
        editing === 'new'
          ? this.customFields.add(input)
          : this.customFields.update({ id: editing.id, name: input.name, choices: input.choices }),
      editing === 'new' ? `Added the field “${input.name}”.` : `Saved the field “${input.name}”.`,
      'We couldn’t save the field. Try again.',
      () => this.closeForm(),
    );
  }

  protected async move(index: number, step: -1 | 1): Promise<void> {
    const ids = this.fields().map(({ id }) => id);
    const [moved] = ids.splice(index, 1);
    if (moved === undefined) return;
    ids.splice(index + step, 0, moved);
    await this.change(() => this.customFields.reorder(ids), null, 'We couldn’t move the field. Try again.');
  }

  protected async remove(field: CustomField): Promise<void> {
    if (this.saving()) return;
    this.saving.set(true);
    let confirmed: boolean;
    try {
      confirmed = await this.confirmRemoval(field);
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t check where the field is used. Try again.'));
      return;
    } finally {
      this.saving.set(false);
    }
    if (!confirmed) return;
    await this.change(
      () => this.customFields.delete(field.id),
      `Deleted the field “${field.name}”.`,
      'We couldn’t delete the field. Try again.',
    );
  }

  /** The server refuses to delete a field that a list or automation uses, so those are named instead of asking. */
  private async confirmRemoval(field: CustomField): Promise<boolean> {
    const { lists, automations, people } = await this.customFields.usesOf(field.id);
    const uses = [...lists, ...automations];
    if (uses.length > 0) {
      await this.dialogs.alert({
        title: `“${field.name}” is in use`,
        message: `Remove it from the rules of ${usesNoun(lists.length, automations.length)} first: ${uses.join(', ')}.`,
      });
      return false;
    }
    return this.dialogs.confirm({
      title: `Delete “${field.name}”?`,
      message:
        people === 0
          ? 'Nobody has a value for this field.'
          : `The values of ${countOf(people, 'person', 'people')} are deleted with it. This cannot be undone.`,
      variant: 'danger',
      confirmText: 'Delete field',
    });
  }

  private async change(
    act: () => Promise<void>,
    success: string | null,
    failure: string,
    done?: () => void,
  ): Promise<void> {
    if (this.saving()) return;
    this.saving.set(true);
    try {
      await act();
      if (success) this.alerts.showSuccess(success);
      done?.();
      await this.refresh();
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, failure));
    } finally {
      this.saving.set(false);
    }
  }
}

function usesNoun(lists: number, automations: number): string {
  if (automations === 0) return lists === 1 ? 'this list' : 'these lists';
  if (lists === 0) return automations === 1 ? 'this automation' : 'these automations';
  return 'these lists and automations';
}
