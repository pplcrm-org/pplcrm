import { Component, Signal, computed, input, output, signal } from '@angular/core';
import { Icon } from '@icons/icon';

@Component({
  selector: 'pc-tagitem',
  imports: [Icon],
  styleUrl: './tagitem.css',
  template: `<div
    class="badge rounded-lg px-0 gap-1 pl-2"
    [class.badge-compact]="compact()"
    [class.tag-tinted]="!!tagColor()"
    [style.--pc-tag-color]="tagColor()"
  >
    <span
      (click)="emitClick()"
      class="tag-label cursor-pointer pr-1"
      [class.pr-2]="!canDelete()"
      [attr.title]="displayName()"
    >
      {{ displayName() }}</span
    >
    <button
      type="button"
      class="tag-remove hover:text-error cursor-pointer"
      [class.hidden]="!canDelete()"
      [attr.aria-label]="'Remove ' + displayName()"
      (click)="emitClose()"
    >
      <pc-icon name="x-mark" [size]="3" />
    </button>
  </div> `,
})
export class TagItem {
  /** The tag's own colour. The stylesheet makes a pale tint of it, so the words keep the page's text colour. */
  protected readonly tagColor = computed(() => this.normalizeColor(this.color()));
  protected readonly displayName = computed(() => {
    const n = this.name();
    return n ? n.charAt(0).toUpperCase() + n.slice(1) : '';
  });

  // Named `tagClicked`/`tagClosed`, not `click`/`close`: an output that shadows a native DOM
  // event makes `(click)` on the host ambiguous — the consumer can no longer tell whether they
  // are binding the component's output or the real DOM event (@angular-eslint/no-output-native).
  public readonly tagClicked = output<string>();
  public readonly tagClosed = output<string>();

  public canDelete = input<boolean>(true);
  public color = input<string | null | undefined>(null);
  public compact = input<boolean>(false);
  public invisible = input<Signal<boolean>>(signal(false));
  public name = input.required<string>();

  public emitClick() {
    this.tagClicked.emit(this.name());
  }

  public emitClose() {
    this.tagClosed.emit(this.name());
  }

  private normalizeColor(value: string | null | undefined): string | null {
    if (!value) return null;
    const trimmed = value.trim();
    if (!/^#?[0-9a-fA-F]{6}$/.test(trimmed)) return null;
    return trimmed.startsWith('#') ? trimmed : `#${trimmed}`;
  }
}
