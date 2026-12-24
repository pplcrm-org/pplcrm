import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { IAuthKeyPayload, UpdatePersonsType } from '@common';

import { BaseRepository } from '../../../lib/base.repo';
import { PersonsRepo } from '../repositories/persons.repo';
import { PersonsService } from './persons.service';

const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

/**
 * "Person updated" is told to Zapier when a save changed something (E1:EV-06).
 *
 * It used to be told on every save. A Zap that writes the person back then never stopped: the write
 * changed nothing, was told to Zapier, and started the Zap again.
 */
describe('Zapier "Person updated"', () => {
  const service = new PersonsService();
  let tenantId: string;
  let personId: string;
  let auth: IAuthKeyPayload;

  beforeEach(async () => {
    tenantId = rand();
    const userId = rand();
    const campaignId = rand();
    const householdId = rand();
    const by = { createdby_id: userId, updatedby_id: userId };
    await db
      .insertInto('tenants')
      .values({ id: tenantId, name: 'Person updated', subscription_plan: 'grassroots' })
      .execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `u-${userId}@example.com`,
        password: 'x',
        first_name: 'Test',
        last_name: 'User',
        verified: true,
        ...by,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ id: campaignId, tenant_id: tenantId, admin_id: userId, name: 'Office', ...by })
      .execute();
    await db
      .insertInto('households')
      .values({ id: householdId, tenant_id: tenantId, campaign_id: campaignId, ...by })
      .execute();
    const person = await db
      .insertInto('persons')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        household_id: householdId,
        first_name: 'Alice',
        senior: true,
        deceased_at: new Date('2020-01-02T00:00:00Z'),
        ...by,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    personId = String(person.id);
    await db
      .insertInto('zapier_subscriptions')
      .values({ tenant_id: tenantId, event_type: 'person_updated', webhook_url: 'https://hooks.zapier.test/updated' })
      .execute();
    auth = { tenant_id: tenantId, user_id: userId, name: 'Test User', session_id: 's' };
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const table of [
      'background_jobs',
      'zapier_subscriptions',
      'user_activity',
      'persons',
      'households',
      'campaigns',
      'authusers',
    ] as const)
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  const save = (data: Record<string, unknown>, id = personId): Promise<unknown> =>
    service.updatePerson(id, data as UpdatePersonsType, auth);

  async function told(): Promise<number> {
    const rows = await db.selectFrom('background_jobs').select('payload').where('tenant_id', '=', tenantId).execute();
    return rows.filter((row: { payload: { type?: string; event_type?: string } }) => {
      return row.payload.type === 'zapier_trigger' && row.payload.event_type === 'person_updated';
    }).length;
  }

  it('is told once for a real change', async () => {
    await save({ first_name: 'Alicia' });
    expect(await told()).toBe(1);
  });

  it.each([
    ['the same name', { first_name: 'Alice' }],
    ['the same date', { deceased_at: new Date('2020-01-02T00:00:00Z') }],
    ['an empty text for a blank field, as the person page sends', { last_name: '', notes: '', senior: true }],
    ['no field at all', {}],
  ])('is not told when the save holds %s', async (_, data) => {
    await save(data);
    expect(await told()).toBe(0);
  });

  it('is told when a field is emptied', async () => {
    await save({ first_name: '' });
    expect(await told()).toBe(1);
  });

  it('is not told about a person who does not exist', async () => {
    await expect(save({ first_name: 'Nobody' }, rand())).rejects.toThrow(/deleted or merged/);
    expect(await told()).toBe(0);
  });

  it('is told when the stored person could not be read, because nothing can be compared', async () => {
    vi.spyOn(PersonsRepo.prototype, 'getOneBy').mockRejectedValue(new Error('read failed'));
    await save({ first_name: 'Alice' });
    expect(await told()).toBe(1);
  });
});
