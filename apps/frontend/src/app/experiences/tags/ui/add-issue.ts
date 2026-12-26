import { Component, ElementRef, inject, output, signal, viewChild } from '@angular/core';
import { form, submit, FormField, validateStandardSchema } from '@angular/forms/signals';
import { TagsService } from '@experiences/tags/services/tags-service';
import { AddTagObj } from '../../../../../../../libs/common/src';
import { getUserErrorMessage } from '../../../services/api/user-message';

import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ModalShell } from '@uxcommon/components/modal-shell/modal-shell';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { Input as PcInput } from '@uxcommon/components/input/input';
import { focusFirstInvalidField } from '@frontend/services/focus-first-invalid-field';
import { TagOptionsService } from '@frontend/shared/components/datagrid/services/tag-options.service';

function randomHexColor(): string {
  return (
    '#' +
    Math.floor(Math.random() * 0xffffff)
      .toString(16)
      .padStart(6, '0')
  );
}

/** Fig. 11 "New issue" — a popup, not a routed page, so adding an issue never leaves the admin table. */
@Component({
  selector: 'pc-add-issue-dialog',
  imports: [PcInput, FormField, Icon, ModalShell],
  template: `<pc-modal-shell #dlg title="New issue" icon="add-issue" boxClass="max-w-md" [dismissible]="false">
    <form id="add-issue-form" (submit)="add($event)" class="flex flex-col gap-4" novalidate>
      <div class="flex flex-col gap-2">
        <p i18n class="text-xs text-base-content/65">Each issue needs a name that no other issue has.</p>
        <pc-input label="Issue name" i18n-label [required]="true" [formField]="form.name"></pc-input>
        <pc-input
          label="Description"
          i18n-label
          placeholder="Optional"
          i18n-placeholder
          [formField]="form.description"
        ></pc-input>
        <div class="flex items-center gap-2">
          <label i18n for="new-issue-colour" class="pl-1 text-xs font-semibold text-base-content/70">Colour</label>
          <input
            class="input input-bordered input-sm w-24"
            id="new-issue-colour"
            type="color"
            [formField]="form.color"
            [class.input-error]="form.color().invalid() && (form.color().dirty() || form.color().touched())"
          />
          @if (form.color().invalid() && (form.color().dirty() || form.color().touched())) {
            @for (err of form.color().errors(); track err) {
              <span class="text-error text-xs">{{ err.message }}</span>
            }
          }
        </div>
      </div>
    </form>

    <div pc-modal-footer class="flex gap-2">
      <button type="button" class="btn btn-outline btn-accent" (click)="close()" [disabled]="isLoading()">
        Cancel
      </button>
      <button type="submit" form="add-issue-form" class="btn btn-primary gap-2" [disabled]="isLoading()">
        @if (isLoading()) {
          <span class="loading loading-spinner loading-xs"></span>
        } @else {
          <pc-icon name="add-issue" [size]="4"></pc-icon>
        }
        Add issue
      </button>
    </div>
  </pc-modal-shell>`,
})
export class AddIssueDialog {
  private readonly alertSvc = inject(AlertService);
  private readonly tagSvc = inject(TagsService);
  private readonly tagOptionsSvc = inject(TagOptionsService);

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  private readonly dlgRef = viewChild.required<ModalShell>('dlg');

  private _loading = createLoadingGate();

  protected readonly payload = signal({
    name: '',
    description: '',
    color: randomHexColor(),
  });

  public readonly form = form(this.payload, (p) => {
    validateStandardSchema(p, AddTagObj);
  });

  protected isLoading = this._loading.visible;

  public readonly saved = output<void>();

  public open(): void {
    this.payload.set({ name: '', description: '', color: randomHexColor() });
    this.form().reset();
    this.dlgRef().show();
  }

  public close(): void {
    this.dlgRef().close();
  }

  protected async add(event?: Event) {
    if (event) {
      event.preventDefault();
    }

    if (this.isLoading()) return;

    this.form().markAsTouched();
    if (this.form().invalid()) {
      focusFirstInvalidField(this.host.nativeElement);
      return;
    }

    await submit(this.form, {
      action: async () => {
        const end = this._loading.begin();
        try {
          const formObj = this.payload();
          await this.tagSvc.add({ ...formObj, type: 'issue' });
          await this.tagOptionsSvc.invalidate('issue');
          this.tagSvc.triggerRefresh();
          this.alertSvc.showSuccess('Issue created.');
          this.saved.emit();
          this.close();
        } catch (err) {
          this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t add this issue.'));
        } finally {
          end();
        }
        return null;
      },
    });
  }
}
