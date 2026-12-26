import type { RouterOutputs } from '../../../services/api/trpc-types';
import {
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { form, maxLength } from '@angular/forms/signals';
import { PersonPicker, type PickedPerson } from '@frontend/shared/components/person-picker/person-picker';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { Input } from '@uxcommon/components/input/input';
import { Select } from '@uxcommon/components/select/select';
import { SideDrawer } from '@uxcommon/components/side-drawer/side-drawer';
import { Textarea } from '@uxcommon/components/textarea/textarea';
import { Toggle } from '@uxcommon/components/toggle/toggle';
import { createRequestGuard } from '@uxcommon/request-guard';
import { ConnectionsService } from '../../../services/api/connections-service';
import { getServerErrorCode, getUserErrorMessage } from '../../../services/api/user-message';
import { RELATION_TYPES, RELATION_TYPE_LABELS } from '../../../../../../../libs/common/src';
import type { AddConnectionType } from '../../../../../../../libs/common/src';

const MAX_LABEL_LENGTH = 100;
const MAX_NOTES_LENGTH = 1000;

function emptyConnection() {
  return { relation_type: 'close_friend', custom_label: '', is_mutual: false, notes: '' };
}

@Component({
  selector: 'pc-add-connection-drawer',
  imports: [SideDrawer, PersonPicker, Input, Select, Textarea, Toggle],
  template: `
    <pc-side-drawer
      #drawer
      [isOpen]="isOpen()"
      [hasUnsavedWork]="hasUnsavedWork()"
      title="Add connection"
      i18n-title
      size="sm"
      (closed)="onClose()"
    >
      <div class="flex flex-col gap-4">
        <div class="flex flex-col gap-1">
          <label i18n for="add-connection-person" class="pl-1 text-xs font-semibold text-base-content/70">Person</label>
          <pc-person-picker inputId="add-connection-person" [(person)]="person" [exclude]="[personId()]" />
        </div>

        <pc-select label="Relationship" i18n-label [formField]="form.relation_type">
          @for (type of relationTypes; track type) {
            <option [value]="type">{{ relationTypeLabels[type] }}</option>
          }
        </pc-select>

        @if (payload().relation_type === 'custom') {
          <pc-input
            label="What to call it"
            i18n-label
            placeholder="For example advisor"
            i18n-placeholder
            [required]="true"
            [formField]="form.custom_label"
          ></pc-input>
        }

        <pc-toggle
          label="Mutual connection"
          i18n-label
          hint="It counts the same in both directions."
          i18n-hint
          [formField]="form.is_mutual"
        ></pc-toggle>

        <pc-textarea
          label="Notes"
          i18n-label
          placeholder="Optional"
          i18n-placeholder
          [formField]="form.notes"
        ></pc-textarea>
      </div>

      <!-- Footer -->
      <div pc-drawer-footer class="p-4 border-t border-base-300 flex gap-2">
        <button
          i18n
          type="button"
          class="btn btn-outline btn-accent flex-1"
          (click)="drawer.requestClose()"
          [disabled]="isSaving()"
        >
          Cancel
        </button>
        <button i18n type="button" class="btn btn-primary flex-1" [disabled]="!canSave()" (click)="onSave()">
          @if (isSaving()) {
            <span class="loading loading-spinner loading-sm"></span>
          }
          Add connection
        </button>
      </div>
    </pc-side-drawer>
  `,
})
export class AddConnectionDrawer {
  readonly personId = input.required<string>();
  readonly isOpen = input.required<boolean>();
  readonly closeDrawer = output<void>();
  readonly saved = output<RouterOutputs['connections']['add']>();

  private readonly connectionsSvc = inject(ConnectionsService);
  private readonly alertSvc = inject(AlertService);
  private readonly picker = viewChild(PersonPicker);

  protected readonly person = signal<PickedPerson | null>(null);
  protected readonly payload = signal(emptyConnection());
  protected readonly form = form(this.payload, (p) => {
    maxLength(p.custom_label, MAX_LABEL_LENGTH);
    maxLength(p.notes, MAX_NOTES_LENGTH);
  });
  protected readonly isSaving = signal(false);

  protected readonly relationTypes = RELATION_TYPES;
  protected readonly relationTypeLabels = RELATION_TYPE_LABELS;

  /** Current until the form is emptied, also when that happens while it is being saved. */
  private readonly saveGuard = createRequestGuard(inject(DestroyRef));

  constructor() {
    // The person page keeps this drawer when it moves to another person. What was typed is about the
    // person it was typed for.
    effect(() => {
      this.personId();
      untracked(() => this.resetForm());
    });
  }

  protected readonly canSave = computed(() => {
    if (!this.person() || this.isSaving() || this.form().invalid()) return false;
    const { relation_type, custom_label } = this.payload();
    return relation_type !== 'custom' || custom_label.trim() !== '';
  });

  /** While the connection is being saved, closing loses nothing: the save goes on. */
  protected readonly hasUnsavedWork = computed(() => {
    const { relation_type, custom_label, is_mutual, notes } = this.payload();
    const typed = custom_label.trim() !== '' || notes.trim() !== '';
    const chosen = this.person() !== null || relation_type !== emptyConnection().relation_type || is_mutual;
    return !this.isSaving() && (typed || chosen);
  });

  protected async onSave() {
    const person = this.person();
    const { relation_type, custom_label, is_mutual, notes } = this.payload();
    const relation = RELATION_TYPES.find((type) => type === relation_type);
    if (!person || !relation) return;
    const personId = this.personId();
    const isSameForm = this.saveGuard.begin();
    this.isSaving.set(true);
    try {
      const data: AddConnectionType = {
        to_person_id: person.id,
        relation_type: relation,
        custom_label: relation === 'custom' ? custom_label.trim() : null,
        is_mutual,
        notes: notes.trim() || null,
      };
      const result = await this.connectionsSvc.add(personId, data);
      this.alertSvc.showSuccess('Connection added');
      if (this.personId() === personId) this.saved.emit(result);
      // The drawer can be open for another connection by now: it stays open, with what was typed there.
      if (!isSameForm()) return;
      this.resetForm();
      this.closeDrawer.emit();
    } catch (err) {
      // Branch on the server's error CODE, not its message text: the duplicate-connection
      // refusal is a CONFLICT, and a copy edit or production sanitization must not turn the
      // specific toast into the generic one.
      if (getServerErrorCode(err) === 'CONFLICT') {
        this.alertSvc.showError('These two people already have a connection of this kind.');
      } else {
        // Every other failure used to be swallowed, so the Save click just did nothing.
        this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t add the connection. Try again.'));
      }
    } finally {
      if (isSameForm()) this.isSaving.set(false);
    }
  }

  protected onClose() {
    this.resetForm();
    this.closeDrawer.emit();
  }

  private resetForm() {
    this.saveGuard.begin();
    this.isSaving.set(false);
    this.person.set(null);
    this.picker()?.clearSearch();
    this.payload.set(emptyConnection());
    this.form().reset();
  }
}
