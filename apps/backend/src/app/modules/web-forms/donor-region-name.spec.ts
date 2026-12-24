import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { DonationsService } from '../donations/services/donations.service';
import {
  addForm,
  outcomeOf,
  removeFormWorkspace,
  seedFormWorkspace,
  submitForm,
  type FormWorkspace,
} from './test-utils/public-form-workspace';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- fixture rows set only the columns under test
const db = BaseRepository.dbInstance as any;

const DONOR = {
  first_name: 'Dana',
  last_name: 'Donor',
  email: 'dana@example.com',
  street1: '1 Main St',
  city: 'Toronto',
  zip: 'M5V 2T6',
  amount: '50',
};
const FIELDS = ['first_name', 'last_name', 'email', 'street1', 'city', 'state', 'zip', 'country'];

/** The donation page asks for the province in a free text box. */
describe('the residence of a donor on a public donation page', () => {
  let w: FormWorkspace;

  const restrictTo = async (countries: string, regions: string): Promise<void> => {
    const by = { tenant_id: w.tenantId, createdby_id: w.userId, updatedby_id: w.userId };
    await db
      .insertInto('settings')
      .values([
        { ...by, key: 'donations.restrict_residency', value: JSON.stringify(true) },
        { ...by, key: 'donations.allowed_countries', value: JSON.stringify(countries) },
        { ...by, key: 'donations.allowed_regions', value: JSON.stringify(regions) },
      ])
      .execute();
  };

  const give = (state: string, country: string) => outcomeOf(submitForm(w, 'give', { ...DONOR, state, country }));

  beforeEach(async () => {
    w = await seedFormWorkspace();
    vi.spyOn(DonationsService.prototype, 'createCheckoutSession').mockResolvedValue({ url: 'https://pay.example/x' });
    await addForm(w, 'give', { form_type: 'donation', fields: FIELDS });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await removeFormWorkspace(w);
  });

  it('accepts ON, refuses QC, and accepts the country written out', async () => {
    await restrictTo('CA', 'ON');
    expect(await give('ON', 'CA')).toBe('saved');
    expect(await give('ON', 'Canada')).toBe('saved');
    expect(await give('QC', 'CA')).toContain('must reside in one of the allowed provinces/states');
  });

  it.each([
    ['CA', 'ON', 'Ontario'],
    ['CA', 'QC', 'Québec'],
    ['CA', 'NL', ' newfoundland and labrador '],
    ['US', 'NY', 'New York'],
    ['DE', 'DE-BW', 'Baden Württemberg'],
    ['FR', 'FR-IDF', 'Ile-de-France'],
    ['IN', 'IN-DL', 'Delhi'],
  ])('accepts a donor who writes the name of an allowed region: %s, %s, "%s"', async (country, region, written) => {
    await restrictTo(country, region);
    expect(await give(written, country)).toBe('saved');
  });

  it('refuses the name of a region that is not allowed, or that lies in another country', async () => {
    await restrictTo('CA,US', 'ON,NY');
    expect(await give('Quebec', 'CA')).toContain('must reside in one of the allowed provinces/states');
    expect(await give('Ontario', 'US')).toContain('must reside in one of the allowed provinces/states');
  });

  it('refuses a donor from another allowed country while regions are named, as the Help Center says', async () => {
    await restrictTo('CA,GB', 'ON');
    expect(await give('Kent', 'GB')).toContain('must reside in one of the allowed provinces/states');
  });
});
