import { Component, input } from '@angular/core';
import { Input as PcInput } from '../input/input';

@Component({
  selector: 'pc-address-form-group',
  imports: [PcInput],
  template: `
    <div class="flex flex-col gap-4">
      <div class="flex flex-col md:flex-row gap-3">
        <pc-input class="flex-1" placeholder="Unit / apt" [formField]="form().apt"></pc-input>
        <pc-input class="flex-1" placeholder="Street number" [formField]="form().street_num"></pc-input>
        <pc-input class="flex-2" placeholder="Street name" [formField]="form().street1"></pc-input>
      </div>
      <div class="flex flex-col md:flex-row gap-3">
        <pc-input class="flex-1" placeholder="City" [formField]="form().city"></pc-input>
        <pc-input class="flex-1" placeholder="State / province" [formField]="form().state"></pc-input>
        <pc-input class="flex-1" placeholder="Country" [formField]="form().country"></pc-input>
      </div>
      <div class="flex flex-col md:flex-row gap-3">
        <pc-input class="flex-1" placeholder="Zip / postal code" [formField]="form().zip"></pc-input>
        <pc-input class="flex-1" type="tel" placeholder="Home phone" [formField]="form().home_phone"></pc-input>
        <div class="flex-1"></div>
      </div>
    </div>
  `,
})
export class AddressFormGroup {
  public form = input.required<any>();
}
