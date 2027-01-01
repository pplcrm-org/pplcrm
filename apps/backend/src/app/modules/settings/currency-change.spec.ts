import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { DEMO_MANIFEST_SETTINGS_KEY } from '../../lib/demo-manifest';
import { SettingsController } from './controller';

/**
 * M1:FIN-05. A workspace has one gift currency (owner decision, 2026-12-23), so the setting cannot
 * change while gifts or monthly gifts in the present one exist. Every page saves settings through this
 * controller.
 */
describe('changing the currency of a workspace', () => {
  const db = (BaseRepository as any)._db;
  const controller = new SettingsController();
  const rand = (): string => String(Math.floor(Math.random() * 100000000) + 1000000);
  const REFUSAL = /currency cannot be changed/;
  let tenantId: string;
  let userId: string;
  let campaignId: string;

  const audit = () => ({ createdby_id: userId, updatedby_id: userId });
  const save = (...entries: Array<{ key: string; value: unknown }>) =>
    controller.upsert({ tenant_id: tenantId, user_id: userId } as any, entries);
  const setCurrency = (value: unknown) => save({ key: 'organization.currency', value });
  const stored = async (key: string): Promise<unknown> =>
    (
      await db
        .selectFrom('settings')
        .select('value')
        .where('tenant_id', '=', tenantId)
        .where('key', '=', key)
        .executeTakeFirst()
    )?.value;
  const addGift = async (overrides: Record<string, unknown> = {}): Promise<string> => {
    const row = await db
      .insertInto('donations')
      .values({ tenant_id: tenantId, campaign_id: campaignId, amount: 5000, status: 'succeeded', ...overrides })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  };
  const addMonthlyGift = async (overrides: Record<string, unknown> = {}): Promise<string> => {
    const row = await db
      .insertInto('donation_pledges')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        monthly_amount: 5000,
        status: 'active',
        ...audit(),
        ...overrides,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  };

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    campaignId = rand();
    await db.insertInto('tenants').values({ id: tenantId, name: 'Currency Change' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `currency-${userId}@example.com`,
        password: 'password',
        first_name: 'Test',
        last_name: 'User',
        verified: true,
        ...audit(),
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ id: campaignId, tenant_id: tenantId, admin_id: userId, name: 'Office', kind: 'office', ...audit() })
      .execute();
  });

  afterEach(async () => {
    for (const table of ['donations', 'donation_pledges', 'settings', 'campaigns', 'user_activity', 'authusers'])
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('control: is allowed while there are no gifts', async () => {
    await setCurrency('USD');
    await setCurrency('GBP');
    expect(await stored('organization.currency')).toBe('GBP');
  });

  it('is refused while a gift in the present currency exists, and saves nothing else either', async () => {
    await setCurrency('USD');
    await addGift({ currency: 'USD' });
    await expect(
      save({ key: 'organization.name', value: 'New Name' }, { key: 'organization.currency', value: 'EUR' }),
    ).rejects.toThrow(REFUSAL);
    expect(await stored('organization.currency')).toBe('USD');
    expect(await stored('organization.name')).toBeUndefined();
  });

  it('is refused while a monthly gift in the present currency exists', async () => {
    await addMonthlyGift();
    // Nothing is stored yet, so the present currency is the default, CAD.
    await expect(setCurrency('USD')).rejects.toThrow(REFUSAL);
    expect(await stored('organization.currency')).toBeUndefined();
  });

  it.each(['refunded', 'disputed'])('counts a gift that is %s, which can still count again', async (status) => {
    await addGift({ status });
    await expect(setCurrency('USD')).rejects.toThrow(REFUSAL);
  });

  it.each([null, 'XYZ'])('is refused when %j would put it back to the default', async (value) => {
    await setCurrency('USD');
    await addGift({ currency: 'USD' });
    await expect(setCurrency(value)).rejects.toThrow(REFUSAL);
  });

  it('allows saving the currency it already has, and other settings', async () => {
    await addGift();
    await setCurrency('CAD');
    await save({ key: 'organization.name', value: 'New Name' });
    expect(await stored('organization.name')).toBe('New Name');
  });

  it('is allowed when the only gifts are in another currency', async () => {
    await setCurrency('USD');
    await addGift({ currency: 'CAD' });
    await setCurrency('CAD');
    expect(await stored('organization.currency')).toBe('CAD');
  });

  it('ignores the sample gifts of a new workspace, and not a gift added beside them', async () => {
    const donations = [await addGift()];
    const donation_pledges = [await addMonthlyGift()];
    const none: string[] = [];
    const manifest = {
      version: 1,
      companies: none,
      households: none,
      persons: none,
      tags: none,
      tasks: none,
      lists: none,
      teams: none,
      volunteer_events: none,
      newsletters: none,
      users: none,
      emails: none,
      donations,
      donation_pledges,
    };
    await db
      .insertInto('settings')
      .values({ tenant_id: tenantId, key: DEMO_MANIFEST_SETTINGS_KEY, value: JSON.stringify(manifest), ...audit() })
      .execute();
    await setCurrency('USD');
    expect(await stored('organization.currency')).toBe('USD');
    await addGift({ currency: 'USD' });
    await expect(setCurrency('CAD')).rejects.toThrow(REFUSAL);
  });
});
