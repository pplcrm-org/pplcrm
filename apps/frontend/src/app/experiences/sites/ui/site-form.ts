import { Component, computed, input } from '@angular/core';
import { PublicFormComponent } from '@experiences/forms/ui/public-form';

/**
 * A live form of the organization inside its website. It is the form of /f/:slug itself, so a change
 * to the form shows here at once. In the editor a place without a form says what goes there.
 */
@Component({
  selector: 'pc-site-form',
  imports: [PublicFormComponent],
  host: { class: 'block' },
  template: `
    <!-- One form per address part: choosing another form in the editor loads that one. -->
    @for (address of addresses(); track address) {
      <pc-public-form [embeddedSlug]="address" [tenant]="tenant()" [inert]="preview() || inert()" />
    } @empty {
      @if (preview()) {
        <p class="site-placeholder">{{ placeholder() }}</p>
      }
    }
  `,
})
export class SiteForm {
  /** The address part of the form, or null for none. */
  public readonly slug = input.required<string | null>();
  public readonly tenant = input.required<string>();
  public readonly preview = input(false);
  /** Sends nothing, without the editor's hints. */
  public readonly inert = input(false);
  public readonly placeholder = input('The form you choose shows here once it is published.');

  protected readonly addresses = computed(() => {
    const slug = this.slug();
    return slug === null ? [] : [slug];
  });
}
