import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, output, signal } from '@angular/core';
import { form, required } from '@angular/forms/signals';
import { ADDRESS_COUNTRIES } from '@common';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { Input as PcInput } from '@uxcommon/components/input/input';
import { Select } from '@uxcommon/components/select/select';

import { DonorPortalAddress, DonorPortalApiService, donorErrorMessage, isDeadLinkError } from './donor-portal-api';

/**
 * The donor's mailing address — the donation address shape (street/apt/city/state/zip/country),
 * deliberately NOT pc-address-form-group. This address decides whether the year-end run can issue
 * a real tax receipt, which is why the helper line says exactly what it is used for.
 */
@Component({
  selector: 'pc-donor-address-form',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PcInput, Select],
  template: `
    <form
      class="pc-panel flex flex-col gap-3 p-5 [&_.input]:min-h-11 [&_.select]:min-h-11"
      (submit)="$event.preventDefault(); save()"
      novalidate
    >
      <div>
        <p class="pc-eyebrow">Mailing address</p>
        <p class="text-xs text-base-content/75">Used on your donation receipts.</p>
      </div>

      @if (addressShared()) {
        <p class="text-xs text-base-content/75">
          Others in our records share this address. Saving a change here updates it for you only.
        </p>
      }

      <pc-input id="street" autocomplete="address-line1" label="Street address" [formField]="form.street"></pc-input>
      <pc-input
        id="apt"
        autocomplete="address-line2"
        label="Apartment or unit (optional)"
        [formField]="form.apt"
      ></pc-input>
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <pc-input id="city" autocomplete="address-level2" label="City" [formField]="form.city"></pc-input>
        <pc-input
          id="state"
          autocomplete="address-level1"
          label="Province or state"
          [formField]="form.state"
        ></pc-input>
        <pc-input id="zip" autocomplete="postal-code" label="Postal or ZIP code" [formField]="form.zip"></pc-input>
        <pc-select id="country" autocomplete="country" label="Country" placeholder="Choose…" [formField]="form.country">
          @for (country of countries(); track country.value) {
            <option [value]="country.value">{{ country.name }}</option>
          }
        </pc-select>
      </div>

      <div class="flex justify-end pt-1">
        <button type="submit" class="btn btn-primary min-h-11" [disabled]="saving()">
          @if (saving()) {
            <span class="loading loading-spinner loading-xs"></span>
          }
          Save address
        </button>
      </div>
    </form>
  `,
})
export class DonorAddressForm implements OnInit {
  readonly token = input.required<string>();
  readonly address = input.required<DonorPortalAddress | null>();
  readonly addressShared = input.required<boolean>();

  /** The backend answered 404 mid-session: the link died under us — the page flips to dead. */
  readonly linkDead = output<void>();

  private readonly api = inject(DonorPortalApiService);
  private readonly alerts = inject(AlertService);

  protected readonly saving = signal(false);

  /**
   * The countries to choose from. The saved country keeps its own spelling ("Canada" or "CA"), and one
   * that is not in the list stays a choice, so saving the form never changes a country nobody touched.
   */
  protected readonly countries = computed(() => {
    const saved = this.address()?.country.trim() ?? '';
    const isSaved = (text: string): boolean => text.toLowerCase() === saved.toLowerCase();
    const listed = ADDRESS_COUNTRIES.map(({ code, name }) => ({
      name,
      value: isSaved(code) || isSaved(name) ? saved : code,
    }));
    return !saved || listed.some(({ value }) => value === saved) ? listed : [{ name: saved, value: saved }, ...listed];
  });

  protected readonly payload = signal<DonorPortalAddress>({
    street: '',
    apt: '',
    city: '',
    state: '',
    zip: '',
    country: '',
  });

  protected readonly form = form(this.payload, (p) => {
    required(p.street);
    required(p.city);
    required(p.state);
    required(p.zip);
    required(p.country);
  });

  public ngOnInit(): void {
    const address = this.address();
    if (address) this.payload.set({ ...address, country: address.country.trim() });
  }

  protected async save(): Promise<void> {
    this.form().markAsTouched();
    if (this.form().invalid()) return;

    this.saving.set(true);
    try {
      const p = this.payload();
      await this.api.saveAddress(this.token(), {
        street: p.street.trim(),
        apt: p.apt.trim(),
        city: p.city.trim(),
        state: p.state.trim(),
        zip: p.zip.trim(),
        country: p.country.trim(),
      });
      this.form().reset();
      this.alerts.showSuccess('Address saved.');
    } catch (err) {
      if (isDeadLinkError(err)) {
        this.linkDead.emit();
        return;
      }
      this.alerts.showError(donorErrorMessage(err, 'We couldn’t save your address. Try again.'));
    } finally {
      this.saving.set(false);
    }
  }
}
