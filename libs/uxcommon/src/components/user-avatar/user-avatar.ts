import { Component, computed, input } from '@angular/core';

/** "JS" for "Jane A. Smith", "C" for "Cher", "?" for no name. Also for a map pin, where no component fits. */
export function initialsOf(name: string | null | undefined): string {
  const words = (name ?? '').trim().split(/\s+/).filter(Boolean);
  const last = words.length > 1 ? words[words.length - 1] : undefined;
  return `${words[0]?.charAt(0) ?? ''}${last?.charAt(0) ?? ''}`.toUpperCase() || '?';
}

@Component({
  selector: 'pc-user-avatar',
  template: `
    <div class="avatar" [class.placeholder]="!avatarUrl()">
      @if (avatarUrl()) {
        <div
          class="rounded-full overflow-hidden ring ring-base-100 ring-offset-1"
          [style.width.rem]="sizeRem()"
          [style.height.rem]="sizeRem()"
        >
          <img
            [src]="avatarUrl()!"
            [alt]="name() + ' avatar'"
            class="w-full h-full object-cover"
            referrerpolicy="no-referrer"
          />
        </div>
      } @else {
        <div
          class="rounded-full grid place-items-center font-bold ring ring-base-100 ring-offset-1 bg-primary/15 text-primary"
          [style.width.rem]="sizeRem()"
          [style.height.rem]="sizeRem()"
          [style.font-size.rem]="fontSizeRem()"
        >
          <span>{{ initials() }}</span>
        </div>
      }
    </div>
  `,
  host: { class: 'contents' },
})
export class UserAvatarComponent {
  readonly avatarUrl = input<string | null | undefined>(null);

  readonly name = input.required<string>();

  readonly size = input<number>(8);

  protected readonly sizeRem = computed(() => this.size() * 0.25);
  protected readonly fontSizeRem = computed(() => Math.max(0.5, this.size() * 0.25 * 0.4));

  protected readonly initials = computed(() => initialsOf(this.name()));
}
