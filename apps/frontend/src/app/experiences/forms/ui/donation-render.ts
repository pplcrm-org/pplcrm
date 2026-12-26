import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { ADDRESS_COUNTRIES, onlineDonationLimitsLabel } from '@common';

import { WorkspaceCurrencyService } from '../../../shared/services/currency.service';
import { FormDetail } from '../services/forms-service';

/** What the preview shows of a donation page. The editor has no more than this before a page is saved. */
export type DonationPagePreview = Pick<FormDetail, 'name' | 'description' | 'form_type'>;

/**
 * Read-only render of a donation form's public card — the donation counterpart to
 * `pc-form-render`, shown in the Forms preview pane and beside the donation page editor. Like
 * `pc-form-render` it takes no clicks, and is not `disabled`, which would grey it out. It mirrors the fixed shape of the server-rendered `/d/:slug` page (amount + contact
 * + address + Stripe checkout), which donation forms always use regardless of their stored
 * `fields`, so it stays truthful without reading the (standard-shaped) normalized field list.
 */
@Component({
  selector: 'pc-donation-render',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="mx-auto w-full max-w-[440px] pc-panel p-8" [class.opacity-70]="closed()">
      @if (closed()) {
        <h2 class="mb-2 text-xl font-bold text-base-content">This form is closed</h2>
        <p class="text-sm text-base-content/60">{{ orgName() }} isn’t taking donations here right now.</p>
      } @else {
        <h2 class="mb-1 text-center text-xl font-bold text-base-content">{{ form().name }}</h2>
        @if (form().description) {
          <p class="mb-6 text-center text-sm leading-relaxed text-base-content/60">{{ form().description }}</p>
        } @else {
          <div class="mb-6"></div>
        }

        <div class="pointer-events-none flex flex-col gap-5">
          <!-- Amount leads the donation page (one-time vs monthly). -->
          <div class="flex flex-col gap-2">
            <label class="text-sm font-medium text-base-content">
              {{ recurring() ? 'Monthly amount' : 'Donation amount' }}
              <span class="text-error" aria-hidden="true">*</span>
              <span class="sr-only">(required)</span>
            </label>
            <label class="input input-bordered flex w-full items-center gap-2 text-sm">
              <span class="text-base-content/50">{{ money.currency() }}</span>
              <input aria-label="Amount" class="grow" placeholder="50" readonly tabindex="-1" />
            </label>
            <span class="text-xs text-base-content/60">Give {{ limitsLabel() }}.</span>
            @if (recurring()) {
              <span class="text-xs text-base-content/60">Billed to the donor every month until they cancel.</span>
            }
          </div>

          @for (f of contactFields; track f.key) {
            <div class="flex flex-col gap-2">
              <label class="text-sm font-medium text-base-content">
                {{ f.label }}
                @if (f.required) {
                  <span class="text-error" aria-hidden="true">*</span>
                  <span class="sr-only">(required)</span>
                }
              </label>
              @if (f.key === 'country') {
                <select [attr.aria-label]="f.label" class="select select-bordered w-full text-sm" tabindex="-1">
                  @for (country of countries; track country.code) {
                    <option>{{ country.name }}</option>
                  }
                </select>
              } @else {
                <input
                  [attr.aria-label]="f.label"
                  class="input input-bordered w-full text-sm"
                  [placeholder]="f.placeholder"
                  readonly
                  tabindex="-1"
                />
              }
            </div>
          }

          <button class="btn btn-primary mt-1 w-full" type="button" tabindex="-1">Continue to payment</button>
        </div>
      }

      <p class="mt-6 text-center text-xs text-base-content/60">Powered by pplCRM</p>
    </div>
  `,
})
export class DonationFormRenderComponent {
  protected readonly money = inject(WorkspaceCurrencyService);

  public readonly form = input.required<DonationPagePreview>();
  public readonly orgName = input<string>('Your organization');
  /** When true, render the "closed" card instead of the form (archived/unpublished public page). */
  public readonly closed = input<boolean>(false);

  protected readonly countries = ADDRESS_COUNTRIES;

  /** The fixed contact + address fields the /d/:slug page always collects, in render order. */
  protected readonly contactFields = [
    { key: 'first_name', label: 'First name', required: true, placeholder: 'John' },
    { key: 'last_name', label: 'Last name', required: true, placeholder: 'Doe' },
    { key: 'email', label: 'Email address', required: true, placeholder: 'you@example.com' },
    { key: 'street1', label: 'Street address', required: true, placeholder: '123 Main St' },
    { key: 'city', label: 'City', required: true, placeholder: 'Toronto' },
    { key: 'country', label: 'Country', required: true, placeholder: '' },
    { key: 'state', label: 'State / province', required: true, placeholder: 'ON or NY' },
    { key: 'zip', label: 'Zip / postal code', required: true, placeholder: 'M5V 2T6' },
  ] as const;

  protected readonly limitsLabel = computed(() => onlineDonationLimitsLabel(this.money.currency()));

  protected readonly recurring = computed(() => this.form().form_type === 'recurring_donation');
}
