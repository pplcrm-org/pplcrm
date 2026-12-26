import { Component, input, output, signal } from '@angular/core';
import { Icon } from '@icons/icon';

let nextId = 0;

/** Whether a file is of a kind that the `accept` text of a file input allows. */
export function isAcceptedFile(file: Pick<File, 'name' | 'type'>, accept: string): boolean {
  const kinds = accept
    .split(',')
    .map((kind) => kind.trim().toLowerCase())
    .filter(Boolean);
  if (kinds.length === 0) return true;
  const [name, type] = [file.name.toLowerCase(), file.type.toLowerCase()];
  return kinds.some((kind) => {
    if (kind.startsWith('.')) return name.endsWith(kind);
    return kind.endsWith('/*') ? type.startsWith(kind.slice(0, -1)) : type === kind;
  });
}

/**
 * The one way to choose a file: drop it here or click to browse, then its name with a Remove button.
 * The page keeps the file: it sets `fileName` once it has taken what `picked` gave it, and clears it on
 * `removed`. The size and the contents are the page's to check; a file of the wrong kind is refused here,
 * because a browser does not check a dropped file.
 */
@Component({
  selector: 'pc-file-picker',
  imports: [Icon],
  host: { class: 'block' },
  template: `
    @if (busy()) {
      <p
        role="status"
        class="flex items-center gap-2 rounded-lg border border-line px-3 py-2.5 text-xs text-base-content/70"
      >
        <span class="loading loading-spinner loading-xs shrink-0" aria-hidden="true"></span>
        <span class="min-w-0 truncate">{{ busyText() }}</span>
      </p>
    } @else if (fileName(); as name) {
      <div class="flex items-center gap-3 rounded-lg border border-line px-3 py-2.5 text-xs">
        <pc-icon name="document-text" [size]="5" class="shrink-0 text-primary" />
        <div class="min-w-0 flex-1">
          <p class="truncate font-medium">{{ name }}</p>
          @if (fileNote(); as note) {
            <p class="text-base-content/70">{{ note }}</p>
          }
        </div>
        <button
          type="button"
          class="btn btn-ghost btn-xs shrink-0"
          [attr.aria-label]="'Remove ' + name"
          [disabled]="disabled()"
          (click)="remove()"
        >
          <pc-icon name="x-mark" [size]="4" />
          Remove
        </button>
      </div>
    } @else {
      <label
        class="flex w-full flex-col items-center gap-1 rounded-xl border border-dashed px-4 text-center text-xs transition-colors focus-within:border-primary"
        [class]="
          (compact() ? 'py-4 ' : 'py-10 ') +
          (dragOver() ? 'border-primary bg-primary/5 ' : 'border-base-300 ') +
          (disabled() ? 'opacity-60' : 'cursor-pointer hover:border-primary')
        "
        [attr.for]="inputId"
        (dragover)="onDragOver($event)"
        (dragleave)="dragOver.set(false)"
        (drop)="onDrop($event)"
      >
        <pc-icon name="arrow-up-tray" [size]="compact() ? 5 : 8" class="text-primary" />
        <span class="font-medium">
          {{ prompt() }}
          <span class="text-primary">or click to browse</span>
        </span>
        @if (hint(); as text) {
          <span class="text-base-content/70">{{ text }}</span>
        }
        <input
          type="file"
          class="sr-only"
          [id]="inputId"
          [accept]="accept()"
          [disabled]="disabled()"
          [attr.aria-label]="label()"
          (change)="onChosen($event)"
        />
      </label>
      @if (wrongKind()) {
        <p class="mt-1 pl-1 text-xs text-error" role="alert">{{ wrongKindText() }}</p>
      }
    }
  `,
})
export class FilePicker {
  /** The name of the control for a screen reader, e.g. "Screenshot". */
  public readonly label = input.required<string>();
  /** As for `<input type="file">`: "image/*", ".csv,text/csv". */
  public readonly accept = input<string>('');
  public readonly prompt = input<string>('Drop a file here,');
  /** What is allowed, e.g. "An image up to 5 MB." */
  public readonly hint = input<string>();
  /** For a dialog or a settings row. */
  public readonly compact = input<boolean>(false);
  public readonly disabled = input<boolean>(false);
  /** True while the chosen file is read or uploaded. */
  public readonly busy = input<boolean>(false);
  public readonly busyText = input<string>('Uploading the file…');
  /** The name of the file that is chosen or stored. Null shows the drop area. */
  public readonly fileName = input<string | null | undefined>();
  /** One line under the name, e.g. "2.1 MB" or "318 rows". */
  public readonly fileNote = input<string>();
  /** Shown for a file of a kind that `accept` does not allow. */
  public readonly wrongKindText = input<string>('That kind of file can’t be used here. Choose another file.');

  public readonly picked = output<File>();
  public readonly removed = output<void>();

  protected readonly inputId = `pc-file-picker-${(nextId += 1)}`;
  protected readonly dragOver = signal(false);
  protected readonly wrongKind = signal(false);

  protected onDragOver(event: DragEvent): void {
    // Without this the browser opens the dropped file in place of the app.
    event.preventDefault();
    if (!this.disabled()) this.dragOver.set(true);
  }

  protected onDrop(event: DragEvent): void {
    event.preventDefault();
    this.dragOver.set(false);
    if (!this.disabled()) this.take(event.dataTransfer?.files[0]);
  }

  protected onChosen(event: Event): void {
    const control = event.target;
    if (!(control instanceof HTMLInputElement)) return;
    const file = control.files?.[0];
    // So that the same file can be chosen again after it was removed or changed on disk.
    control.value = '';
    this.take(file);
  }

  protected remove(): void {
    this.wrongKind.set(false);
    this.removed.emit();
  }

  private take(file: File | undefined): void {
    if (!file) return;
    const accepted = isAcceptedFile(file, this.accept());
    this.wrongKind.set(!accepted);
    if (accepted) this.picked.emit(file);
  }
}
