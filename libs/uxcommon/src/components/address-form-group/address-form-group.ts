import type { FieldTree } from '@angular/forms/signals';
import { Component, input } from '@angular/core';
import { Input as PcInput } from '../input/input';

/** The address fields of a form. The form around them may hold others too. */
type AddressFieldTree = Record<
  'apt' | 'city' | 'country' | 'state' | 'street1' | 'street_num' | 'zip',
  FieldTree<string, string | number>
> & { home_phone?: FieldTree<string, string | number> };

@Component({
  selector: 'pc-address-form-group',
  imports: [PcInput],
  template: `
    <!-- One column where the form is narrow, whatever the width of the window. -->
    <div class="@container">
      <div class="flex flex-col gap-4">
        <div class="flex flex-col @md:flex-row gap-3">
          <pc-input class="flex-1" label="Unit / apt" autocomplete="off" [formField]="form().apt"></pc-input>
          <pc-input class="flex-1" label="Street number" autocomplete="off" [formField]="form().street_num"></pc-input>
          <pc-input class="flex-2" label="Street name" autocomplete="off" [formField]="form().street1"></pc-input>
        </div>
        <div class="flex flex-col @md:flex-row gap-3">
          <pc-input class="flex-1" label="City" autocomplete="off" [formField]="form().city"></pc-input>
          <pc-input class="flex-1" label="State / province" autocomplete="off" [formField]="form().state"></pc-input>
          <pc-input class="flex-1" label="Country" autocomplete="off" [formField]="form().country"></pc-input>
        </div>
        <div class="flex flex-col @md:flex-row gap-3">
          <pc-input class="flex-1" label="Zip / postal code" autocomplete="off" [formField]="form().zip"></pc-input>
          @if (showPhone() && form().home_phone; as phone) {
            <pc-input class="flex-1" type="tel" label="Home phone" autocomplete="off" [formField]="phone"></pc-input>
          }
          <div class="flex-1"></div>
        </div>
      </div>
    </div>
  `,
})
export class AddressFormGroup {
  public form = input.required<AddressFieldTree>();
  /** Off where the household's phone number has no place, such as an address typed inside another form. */
  public readonly showPhone = input(true);
}
