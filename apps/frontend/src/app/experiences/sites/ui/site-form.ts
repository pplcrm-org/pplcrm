import { Component, computed, input } from '@angular/core';
import { SITE_READY_FORMS } from '@common';
import { PublicFormComponent, type PublicForm } from '@experiences/forms/ui/public-form';

import { DRAFT_ADDRESS, readyPlaceOf } from '../site-editor-model';

/**
 * A live form of the organization inside its website. It is the form of /f/:slug itself, so a change
 * to the form shows here at once. In the editor a draft form says that it is not published.
 */
@Component({
  selector: 'pc-site-form',
  imports: [PublicFormComponent],
  host: { class: 'block' },
  template: `
    <!-- One form per address part: choosing another form in the editor loads that one. -->
    @for (address of addresses(); track address) {
      <pc-public-form
        [embeddedSlug]="address"
        [tenant]="tenant()"
        [definition]="readyForm()"
        [inert]="preview() || inert()"
      />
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
  public readonly placeholder = input('The form you chose shows here once you publish it in Forms.');

  /** In the editor, a ready-made form that the next save makes: there is nothing to fetch yet. */
  protected readonly readyForm = computed<PublicForm | null>(() => {
    const place = readyPlaceOf(this.slug() ?? '');
    if (!place) return null;
    const ready = SITE_READY_FORMS[place];
    return {
      id: '',
      name: ready.name,
      description: ready.description,
      submit_label: ready.submitLabel,
      thanks_title: null,
      thanks_body: ready.thanksBody,
      redirect_url: null,
      fields: ready.fields.filter(({ on }) => on),
    };
  });

  protected readonly addresses = computed(() => {
    const slug = this.slug();
    return slug === null || slug === DRAFT_ADDRESS ? [] : [slug];
  });
}
