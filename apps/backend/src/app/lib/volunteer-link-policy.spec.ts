import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { localDateStartUtc } from './local-time';
import { useTestTransaction } from './test-utils/db-test-isolation';
import { MAX_ASSIGNMENT_TTL_DAYS, turfAssignmentExpiry } from './volunteer-link-policy';

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

const ZONE = 'America/Toronto';
/** 9:30 PM on 9 March 2027 in Toronto, which is already 10 March in UTC. */
const NOW = new Date('2027-03-10T02:30:00Z');
const CEILING = new Date(NOW.getTime() + MAX_ASSIGNMENT_TTL_DAYS * 24 * 60 * 60 * 1000);

/**
 * field-1: `campaigns.enddate` arrives from the driver as a Date, and building a string from it gave
 * an invalid date, so every link ran for the full 30 days. Real rows on purpose: a mocked row holding
 * a string would hide that.
 */
describe('turfAssignmentExpiry', () => {
  const ctx = useTestTransaction();
  let tenantId: string;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** When a link assigned now stops working, for a campaign with this end date. */
  async function expiryFor(enddate: string | null): Promise<Date> {
    tenantId = rand();
    const userId = rand();
    const campaignId = rand();
    await ctx.trx.insertInto('tenants').values({ id: tenantId, name: 'Link expiry test' }).execute();
    await ctx.trx
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `t-${userId}@example.com`,
        password: 'x',
        first_name: 'T',
        last_name: 'U',
        verified: true,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await ctx.trx
      .insertInto('settings')
      .values({
        tenant_id: tenantId,
        key: 'organization.timezone',
        value: JSON.stringify(ZONE),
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
        name: 'C',
        enddate,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    return turfAssignmentExpiry(ctx.trx, tenantId, campaignId);
  }

  it('stops at the end of the campaign’s last day, on the clock of the workspace', async () => {
    // The clocks go forward on 14 March 2027, so the end of that day is 04:00 UTC and not 05:00.
    expect(await expiryFor('2027-03-14')).toEqual(new Date('2027-03-15T04:00:00Z'));
    expect(localDateStartUtc(2027, 3, 15, ZONE)).toEqual(new Date('2027-03-15T04:00:00Z'));
  });

  it('still works for the rest of today when the campaign ends today', async () => {
    expect(await expiryFor('2027-03-09')).toEqual(new Date('2027-03-10T05:00:00Z'));
  });

  it('stops after 30 days with no end date, a later one, or one that has passed', async () => {
    expect(await expiryFor(null)).toEqual(CEILING);
    expect(await expiryFor('2027-05-09')).toEqual(CEILING);
    expect(await expiryFor('2027-03-08')).toEqual(CEILING);
  });
});
