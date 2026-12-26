import { Component, ElementRef, afterNextRender, computed, inject, input, output, signal } from '@angular/core';
import { form, validateStandardSchema } from '@angular/forms/signals';
import { AddressAutocomplete } from '@uxcommon/components/address-autocomplete/address-autocomplete';
import { AddressFormGroup } from '@uxcommon/components/address-form-group/address-form-group';
import { focusFirstInvalidField } from '@frontend/services/focus-first-invalid-field';

import { UpdateHouseholdsObj, type UpdateHouseholdsType } from '../../../../../../../libs/common/src';
import type { AddressType } from '../../../../../../../libs/common/src/lib/kysely.models';
import {
  EMPTY_ADDRESS,
  addressFieldsFrom,
  addressText,
  addressToStore,
  isAddressBlank,
  locationKey,
} from '../services/household-address-fields';

/** An address someone entered: as the server takes it, and as one line to show. */
export interface NewAddress {
  readonly household: UpdateHouseholdsType;
  readonly text: string;
}

/** Input ids must differ when two of these are on one page. */
let nextId = 0;

/**
 * The fields for an address that has no household yet, for use inside another form. It stores nothing:
 * the host gets the address and decides when the household is made.
 *
 * Do not put it in a modal dialog. Google draws its suggestions under the dialog.
 */
@Component({
  selector: 'pc-new-household-address',
  imports: [AddressAutocomplete, AddressFormGroup],
  template: `
    <div class="flex flex-col gap-3 rounded-lg border border-base-300 p-3">
      <div class="flex flex-col gap-1.5">
        <label [for]="inputId" class="pl-1 text-xs font-semibold text-base-content/70">New address</label>
        <pc-address-autocomplete
          [inputId]="inputId"
          [value]="searchText()"
          [disabled]="saving()"
          [error]="problem()"
          (textChange)="onSearchText($event)"
          (addressSelected)="onPlacePicked($event)"
        ></pc-address-autocomplete>
        <p class="pl-1 text-xs text-base-content/55">
          Pick a suggestion to fill in every field. Suggestions are powered by Google.
        </p>
      </div>

      <details class="group" [open]="manualOpen()" (toggle)="onManualToggle($event)">
        <summary
          class="cursor-pointer select-none py-1 text-xs font-medium text-base-content/60 hover:text-base-content"
        >
          Enter address manually
        </summary>
        <fieldset class="mt-3" [disabled]="saving()">
          <pc-address-form-group [form]="form" [showPhone]="false"></pc-address-form-group>
        </fieldset>
      </details>

      <div class="flex flex-wrap justify-end gap-2">
        <button
          type="button"
          class="btn btn-sm btn-outline btn-accent"
          [disabled]="saving()"
          (click)="cancelled.emit()"
        >
          Cancel
        </button>
        <button type="button" class="btn btn-sm btn-outline btn-primary" [disabled]="saving()" (click)="useAddress()">
          Use this address
        </button>
      </div>
    </div>
  `,
})
export class NewHouseholdAddress {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** True while the host stores the address. */
  public readonly saving = input(false);
  public readonly addressChosen = output<NewAddress>();
  public readonly cancelled = output<void>();

  protected readonly inputId = `pc-new-household-address-${(nextId += 1)}`;
  protected readonly searchText = signal('');
  protected readonly manualOpen = signal(false);

  private readonly payload = signal({ ...EMPTY_ADDRESS });
  protected readonly form = form(this.payload, (p) => {
    validateStandardSchema(p, UpdateHouseholdsObj);
  });

  /** The address that the coordinates in the payload belong to. */
  private readonly locatedAddress = signal(locationKey(EMPTY_ADDRESS));
  /** Set when the address cannot be used as it is. Any later change of the address takes it away. */
  private readonly refusal = signal<{ text: string; about: string } | null>(null);
  private readonly typed = computed(() => JSON.stringify([this.searchText(), this.payload()]));
  protected readonly problem = computed(() => {
    const refusal = this.refusal();
    return refusal && refusal.about === this.typed() ? refusal.text : null;
  });

  /** True while nothing was typed. */
  public readonly isEmpty = computed(() => !this.searchText().trim() && isAddressBlank(this.payload()));

  constructor() {
    afterNextRender(() => this.host.nativeElement.querySelector('input')?.focus());
  }

  /** Hands the address to the host. False, with a message at the field, when there is no usable one. */
  public useAddress(): boolean {
    this.form().markAsTouched();
    const address = this.payload();
    if (this.form().invalid()) {
      this.manualOpen.set(true);
      focusFirstInvalidField(this.host.nativeElement);
      return false;
    }
    if (isAddressBlank(address)) {
      this.refuse(
        this.searchText().trim()
          ? 'Pick one of the suggestions, or enter the address in the fields below.'
          : 'Enter an address.',
      );
      return false;
    }
    const outdated = locationKey(address) !== this.locatedAddress();
    this.addressChosen.emit({
      household: addressToStore(address, outdated),
      text: addressText(address, outdated),
    });
    return true;
  }

  /** Says that the typed address is not saved yet, for a host whose own Save button was pressed. */
  public remindToFinish(): void {
    this.refusal.set({ text: 'Select “Use this address” or “Cancel” first.', about: this.typed() });
    this.host.nativeElement.querySelector('input')?.focus();
  }

  protected onSearchText(text: string): void {
    this.searchText.set(text);
  }

  protected onManualToggle(event: Event): void {
    if (event.target instanceof HTMLDetailsElement) this.manualOpen.set(event.target.open);
  }

  protected onPlacePicked(address: AddressType): void {
    if (!address?.street1) {
      this.refuse('That suggestion has no street. Pick another one, or enter the address in the fields below.');
      return;
    }
    this.payload.set(addressFieldsFrom(address));
    this.locatedAddress.set(locationKey(this.payload()));
  }

  private refuse(text: string): void {
    this.manualOpen.set(true);
    this.refusal.set({ text, about: this.typed() });
    this.host.nativeElement.querySelector('input')?.focus();
  }
}
