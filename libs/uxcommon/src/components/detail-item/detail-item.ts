import { Component, inject, input, output } from '@angular/core';
import { AlertService } from '../alerts/alert-service';
import { Icon } from '@icons/icon';

/** One property of a record: its name on the left, its value on the right. */
@Component({
  selector: 'pc-detail-item',
  imports: [Icon],
  host: { class: 'block' },
  template: `
    <div class="pc-prop">
      <span class="pc-prop-label">{{ label() }}</span>
      <div class="flex min-w-0 items-center gap-1">
        @if (value() && link()) {
          <button
            type="button"
            class="min-w-0 cursor-pointer break-words py-1 text-left font-medium text-primary hover:underline"
            (click)="linkClicked.emit()"
          >
            {{ value() }}
          </button>
        } @else {
          <span class="min-w-0 break-words py-1 font-medium text-base-content [overflow-wrap:anywhere]" data-value>
            @if (value()) {
              {{ value() }}
            } @else {
              <span class="font-normal text-base-content/60" data-empty>Not provided</span>
            }
          </span>
        }
        @if (value() && copyable()) {
          <button
            type="button"
            class="btn btn-ghost btn-xs btn-square tooltip tooltip-left ml-auto shrink-0 text-base-content/50 hover:text-primary"
            [attr.data-tip]="'Copy ' + label()"
            [attr.aria-label]="'Copy ' + label()"
            (click)="copyToClipboard($event)"
          >
            <pc-icon name="document-duplicate" [size]="4"></pc-icon>
          </button>
        }
      </div>
    </div>
  `,
})
export class DetailItem {
  public label = input.required<string>();
  public value = input<string | null | undefined>();
  public copyable = input<boolean>(false);
  /** Render the value as a clickable link that emits `linkClicked` (e.g. Address → Household). */
  public link = input<boolean>(false);
  public readonly linkClicked = output<void>();

  private readonly alertSvc = inject(AlertService);

  protected copyToClipboard(event: MouseEvent): void {
    event.stopPropagation();
    event.preventDefault();
    const val = this.value();
    if (!val) return;

    navigator.clipboard
      .writeText(val)
      .then(() => {
        this.alertSvc.showSuccess(`${this.label()} copied to clipboard`);
      })
      .catch(() => {
        this.alertSvc.showError('We couldn’t copy that. Select the text and copy it manually.');
      });
  }
}
