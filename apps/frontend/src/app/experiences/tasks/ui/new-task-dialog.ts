import { Component, ElementRef, inject, output, signal } from '@angular/core';
import { focusFirstInvalidField } from '@frontend/services/focus-first-invalid-field';
import { ModalShell } from '@uxcommon/components/modal-shell/modal-shell';

import { TaskDraft, type TaskStart } from './task-draft';
import { TaskFields } from './task-fields';

/**
 * New task in a window, for a page that must stay open: a person's page, an email. The page opens it with
 * `open()`. It must stand in the page itself, not beside its button in the header: on a phone the header's
 * buttons are in a menu, and a window inside a menu disappears when the menu closes.
 */
@Component({
  selector: 'pc-new-task-dialog',
  // Only a dialog: out of the flow, so that a page's spacing does not count it as a block.
  host: { class: 'absolute' },
  imports: [ModalShell, TaskFields],
  providers: [TaskDraft],
  template: `
    @if (shown(); as options) {
      <pc-modal-shell
        #dialog
        [open]="true"
        (closed)="close()"
        title="New task"
        icon="add-task"
        boxClass="max-w-2xl"
        [dismissible]="!draft.saving()"
        [hasUnsavedWork]="draft.changed() && !draft.saving()"
      >
        @if (options.note) {
          <p class="-mt-3 mb-4 text-xs text-base-content/60">{{ options.note }}</p>
        }
        <form id="new-task-form" novalidate (submit)="$event.preventDefault(); save()">
          <pc-task-fields [richDetails]="options.richDetails" />
        </form>
        <div pc-modal-footer class="flex gap-2">
          <button type="button" class="btn btn-outline btn-accent btn-sm" (click)="dialog.requestClose()">
            Cancel
          </button>
          <button type="submit" form="new-task-form" class="btn btn-primary btn-sm" [disabled]="draft.saving()">
            @if (draft.saving()) {
              <span class="loading loading-spinner loading-xs"></span>
            }
            Create task
          </button>
        </div>
      </pc-modal-shell>
    }
  `,
})
export class NewTaskDialog {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  protected readonly draft = inject(TaskDraft);

  /** A task was created. The value is the person it is about, or null. */
  public readonly created = output<string | null>();

  protected readonly shown = signal<{ note: string; richDetails: boolean } | null>(null);

  /** `note` is one line above the fields. `richDetails` is for details that start as formatted text (HTML). */
  public open(start: TaskStart, { note = '', richDetails = false } = {}): void {
    this.draft.begin(start);
    this.shown.set({ note, richDetails });
    void this.draft.loadChoices();
  }

  public close(): void {
    this.shown.set(null);
  }

  protected async save(): Promise<void> {
    const personId = this.draft.person()?.id ?? null;
    if (await this.draft.save()) {
      this.close();
      this.created.emit(personId);
    } else if (this.draft.form().invalid()) {
      focusFirstInvalidField(this.host.nativeElement);
    }
  }
}
