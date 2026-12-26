import { TestBed, type ComponentFixture } from '@angular/core/testing';

import { DonorAddressForm } from './donor-address-form';
import { DonorPortalApiService } from './donor-portal-api';

const ADDRESS = { street: '1 Main St', apt: '', city: 'Ottawa', state: 'ON', zip: 'K1A 0A1', country: 'Canada' };

describe('the mailing address on the giving page', () => {
  const saveAddress = vi.fn().mockResolvedValue({ status: 'ok' });
  let fixture: ComponentFixture<DonorAddressForm>;

  async function open(country: string): Promise<HTMLSelectElement> {
    saveAddress.mockClear();
    TestBed.configureTestingModule({ providers: [{ provide: DonorPortalApiService, useValue: { saveAddress } }] });
    fixture = TestBed.createComponent(DonorAddressForm);
    fixture.componentRef.setInput('token', 'tok1');
    fixture.componentRef.setInput('address', { ...ADDRESS, country });
    fixture.componentRef.setInput('addressShared', false);
    fixture.detectChanges();
    await fixture.whenStable();
    return fixture.nativeElement.querySelector('select');
  }

  async function savedCountry(): Promise<unknown> {
    fixture.nativeElement.querySelector('button[type="submit"]').click();
    await fixture.whenStable();
    return saveAddress.mock.lastCall?.[1].country;
  }

  it('offers the address the browser has saved', async () => {
    await open('Canada');
    const fields: HTMLElement[] = [...fixture.nativeElement.querySelectorAll('input, select')];
    expect(fields.map((field) => field.getAttribute('autocomplete'))).toEqual([
      'address-line1',
      'address-line2',
      'address-level2',
      'address-level1',
      'postal-code',
      'country',
    ]);
  });

  it.each([
    ['Canada', 'Canada'],
    ['CA', 'Canada'],
    ['canada', 'Canada'],
    ['Atlantis', 'Atlantis'],
  ])('shows a saved country %s, and saves it as it was', async (saved, shown) => {
    const select = await open(saved);
    expect(select.selectedOptions[0]?.textContent?.trim()).toBe(shown);
    expect(await savedCountry()).toBe(saved);
  });

  it('asks a donor without a country to choose one', async () => {
    const select = await open('');
    expect(select.selectedOptions[0]?.textContent?.trim()).toBe('Choose…');
    fixture.nativeElement.querySelector('button[type="submit"]').click();
    await fixture.whenStable();
    expect(saveAddress).not.toHaveBeenCalled();
    select.value = 'US';
    select.dispatchEvent(new Event('change'));
    select.dispatchEvent(new Event('input'));
    expect(await savedCountry()).toBe('US');
  });
});
