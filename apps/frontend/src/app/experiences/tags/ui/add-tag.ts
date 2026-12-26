import { Component, ElementRef, inject, output, signal, viewChild } from '@angular/core';
import { form, submit, required, pattern, FormField } from '@angular/forms/signals';
import { TagsService } from '@experiences/tags/services/tags-service';

import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ModalShell } from '@uxcommon/components/modal-shell/modal-shell';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { Input as PcInput } from '@uxcommon/components/input/input';
import { focusFirstInvalidField } from '@frontend/services/focus-first-invalid-field';
import { TagOptionsService } from '@frontend/shared/components/datagrid/services/tag-options.service';
import { getUserErrorMessage } from '../../../services/api/user-message';

function randomHexColor(): string {
  return (
    '#' +
    Math.floor(Math.random() * 0xffffff)
      .toString(16)
      .padStart(6, '0')
  );
}

/** Fig. 10 "New tag" — a popup, not a routed page, so adding a tag never leaves the admin table. */
@Component({
  selector: 'pc-add-tag-dialog',
  imports: [PcInput, FormField, Icon, ModalShell],
  template: `<pc-modal-shell #dlg title="New tag" icon="add-label" boxClass="max-w-md" [dismissible]="false">
    <form id="add-tag-form" (submit)="add($event)" class="flex flex-col gap-4" novalidate>
      <div class="flex flex-col gap-2">
        <p i18n class="text-xs text-base-content/65">Each tag needs a name that no other tag has.</p>
        <pc-input label="Tag name" i18n-label [required]="true" [formField]="form.name"></pc-input>
        <pc-input
          label="Description"
          i18n-label
          placeholder="Optional"
          i18n-placeholder
          [formField]="form.description"
        ></pc-input>
        <div class="flex items-center gap-2">
          <label i18n for="new-tag-colour" class="pl-1 text-xs font-semibold text-base-content/70">Colour</label>
          <input class="input input-bordered input-sm w-24" id="new-tag-colour" type="color" [formField]="form.color" />
          @if (form.color().invalid() && form.color().touched()) {
            <span i18n class="text-error text-xs">Use a value like #3366ff</span>
          }
        </div>
      </div>
    </form>

    <div pc-modal-footer class="flex gap-2">
      <button type="button" class="btn btn-outline btn-accent" (click)="close()" [disabled]="isLoading()">
        Cancel
      </button>
      <button type="submit" form="add-tag-form" class="btn btn-primary gap-2" [disabled]="isLoading()">
        @if (isLoading()) {
          <span class="loading loading-spinner loading-xs"></span>
        } @else {
          <pc-icon name="add-label" [size]="4"></pc-icon>
        }
        Add tag
      </button>
    </div>
  </pc-modal-shell>`,
})
export class AddTagDialog {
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
    required(p.name);
    pattern(p.color, /^#([0-9a-fA-F]{6})$/);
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

    if (this.isLoading()) {
      return;
    }

    // force validation messages to appear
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
          await this.tagSvc.add(formObj);
          await this.tagOptionsSvc.invalidate('tag');
          this.tagSvc.triggerRefresh();
          this.alertSvc.showSuccess('Tag created.');
          this.saved.emit();
          this.close();
        } catch (err) {
          this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t add this tag.'));
        } finally {
          end();
        }
        return null;
      },
    });
  }
}
