import { beforeEach, describe, expect, it } from 'vitest';

import { useTestTransaction } from '../../lib/test-utils/db-test-isolation';
import { findOrCreateSubmittedAddressHousehold } from './submitted-address';

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

describe('findOrCreateSubmittedAddressHousehold with another spelling of a stored address', () => {
  const ctx = useTestTransaction();
  let tenantId: string;
  let userId: string;
  let campaignId: string;

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    campaignId = rand();
    await ctx.trx.insertInto('tenants').values({ id: tenantId, name: 'Spellings' }).execute();
    await ctx.trx
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `spellings-${userId}@example.com`,
        password: 'password',
        first_name: 'Staff',
        verified: true,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await ctx.trx
      .insertInto('campaigns')
      .values({
        id: campaignId,
        tenant_id: tenantId,
        admin_id: userId,
        name: 'Spellings',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
  });

  const submit = (city: string, zip: string): Promise<string> =>
    findOrCreateSubmittedAddressHousehold(ctx.trx, {
      tenant_id: tenantId,
      campaign_id: campaignId,
      user_id: userId,
      address: { street1: '12 Main Street', city, state: 'QC', zip, country: 'CA' },
    });

  it('the same address with another street abbreviation finds the same household', async () => {
    const first = await submit('Montréal', 'H2X 1Y4');
    const second = await findOrCreateSubmittedAddressHousehold(ctx.trx, {
      tenant_id: tenantId,
      campaign_id: campaignId,
      user_id: userId,
      address: { street1: '12 main st', city: 'Montréal', state: 'QC', zip: 'H2X 1Y4', country: 'CA' },
    });
    expect(second).toBe(first);
  });

  it('"Montréal" and "Montreal" find the same household', async () => {
    const first = await submit('Montréal', 'H2X 1Y4');
    expect(await submit('Montreal', 'H2X 1Y4')).toBe(first);
  });

  it('"H2X 1Y4" and "H2X1Y4" find the same household', async () => {
    const first = await submit('Montréal', 'H2X 1Y4');
    expect(await submit('Montréal', 'H2X1Y4')).toBe(first);
  });
});
