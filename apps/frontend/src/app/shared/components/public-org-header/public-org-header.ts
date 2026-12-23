import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

/** Shown when the organization's name has no letters to take initials from. */
const FALLBACK_INITIALS = 'pC';

/** The organization's initials and name at the top of every public supporter page. */
@Component({
  selector: 'pc-public-org-header',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="flex items-center gap-2.5">
      <div
        class="flex size-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-xs font-semibold text-primary"
        aria-hidden="true"
      >
        {{ initials() }}
      </div>
      <span class="text-sm font-semibold text-base-content">{{ name() }}</span>
    </div>
  `,
})
export class PublicOrgHeader {
  public readonly name = input.required<string>();

  protected readonly initials = computed(() => {
    const words = this.name().trim().split(/\s+/).slice(0, 2);
    return words.map((word) => word.charAt(0).toUpperCase()).join('') || FALLBACK_INITIALS;
  });
}
