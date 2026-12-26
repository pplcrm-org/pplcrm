import { PublicOrgHeader } from '../../../shared/components/public-org-header/public-org-header';
import { Component, computed, input } from '@angular/core';
import { FormField } from '../../../../../../../libs/common/src';

import { FormDetail } from '../services/forms-service';

/**
 * A picture of the public /f/:slug page for the Forms page and its editor. It has to look like
 * `public-form.ts`, so nothing in it is `disabled` (that greys out the fields and the button).
 * It takes no clicks and no keyboard focus instead.
 */
@Component({
  selector: 'pc-form-render',
  imports: [PublicOrgHeader],
  template: `
    <div class="mx-auto w-full max-w-[480px]" [class.opacity-70]="closed()">
      <pc-public-org-header class="mb-5 block" [name]="orgName()" />

      <div class="pc-panel p-6">
        @if (closed()) {
          <h2 class="mb-2 text-xl font-bold text-base-content">This form is closed</h2>
          <p class="text-sm text-base-content/60">{{ orgName() }} isn’t taking new responses here right now.</p>
        } @else {
          <h2 class="mb-1 text-xl font-bold text-base-content">{{ form().name }}</h2>
          @if (form().description) {
            <p class="mb-6 text-sm leading-relaxed text-base-content/60">{{ form().description }}</p>
          } @else {
            <div class="mb-6"></div>
          }

          <div class="pointer-events-none flex flex-col gap-5">
            @for (field of enabledFields(); track field.key) {
              <div class="flex flex-col gap-2">
                <label class="text-sm font-medium text-base-content">
                  {{ field.label }}
                  @if (field.required) {
                    <span class="text-error" aria-hidden="true">*</span>
                    <span class="sr-only">(required)</span>
                  }
                </label>

                @switch (field.type) {
                  @case ('area') {
                    <textarea
                      [attr.aria-label]="field.label"
                      class="textarea textarea-bordered min-h-[76px] w-full resize-none text-sm"
                      [placeholder]="field.placeholder ?? ''"
                      readonly
                      tabindex="-1"
                    ></textarea>
                  }
                  @case ('select') {
                    <select [attr.aria-label]="field.label" class="select select-bordered w-full text-sm" tabindex="-1">
                      <option>Choose…</option>
                      @for (opt of field.options ?? []; track opt) {
                        <option>{{ opt }}</option>
                      }
                    </select>
                  }
                  @case ('checks') {
                    <div class="flex flex-col gap-2">
                      @for (opt of field.options ?? []; track opt) {
                        <label class="flex items-center gap-2 text-sm text-base-content">
                          <input type="checkbox" class="checkbox checkbox-sm" tabindex="-1" />
                          {{ opt }}
                        </label>
                      }
                    </div>
                  }
                  @case ('checkbox') {
                    <label class="flex items-center gap-2 text-sm text-base-content">
                      <input type="checkbox" class="checkbox checkbox-sm" tabindex="-1" />
                      Yes
                    </label>
                  }
                  @default {
                    <input
                      [attr.aria-label]="field.label"
                      class="input input-bordered w-full text-sm"
                      [placeholder]="field.placeholder ?? ''"
                      readonly
                      tabindex="-1"
                    />
                  }
                }

                @if (field.help) {
                  <span class="text-xs text-base-content/60">{{ field.help }}</span>
                }
              </div>
            }

            <button class="btn btn-primary mt-1 w-full" type="button" tabindex="-1">
              {{ form().submit_label || 'Submit' }}
            </button>
          </div>
        }
      </div>

      <p class="mt-6 text-center text-xs text-base-content/60">Powered by pplCRM</p>
    </div>
  `,
})
export class FormRenderComponent {
  public readonly form = input.required<FormDetail>();
  public readonly orgName = input<string>('Your organization');
  /** When true, render the "closed" card instead of the form (archived/unpublished public page). */
  public readonly closed = input<boolean>(false);

  protected readonly enabledFields = computed<FormField[]>(() => this.form().fields.filter((f) => f.on));
}
