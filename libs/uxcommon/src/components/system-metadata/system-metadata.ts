import { Component, input } from '@angular/core';

@Component({
  selector: 'pc-system-metadata',
  template: `
    <div
      class="flex w-full flex-wrap gap-x-4 gap-y-1 text-2xs text-base-content/60"
      [class.justify-between]="layout() === 'row'"
      [class.flex-col]="layout() === 'col'"
      [class.gap-1]="layout() === 'col'"
    >
      @if (createdAt()) {
        <span
          >Created
          @if (createdBy() && createdBy() !== '?') {
            by {{ createdBy() }}
          }
          on {{ createdAt() }}</span
        >
      }
      @if (updatedAt()) {
        <span
          >Updated {{ updatedAt() }}
          @if (updatedBy() && updatedBy() !== '?') {
            by {{ updatedBy() }}
          }
        </span>
      }
    </div>
  `,
})
export class SystemMetadata {
  /** The dates as text, already written in the workspace's date format. */
  public createdAt = input<string | null | undefined>();
  public updatedAt = input<string | null | undefined>();
  public createdBy = input<string | null | undefined>();
  public updatedBy = input<string | null | undefined>();
  public layout = input<'row' | 'col'>('row');
}
