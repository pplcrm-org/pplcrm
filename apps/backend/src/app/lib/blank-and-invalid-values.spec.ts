import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ListsRepo } from '../modules/lists/repositories/lists.repo';
import { DeliveryRequestsRepo } from '../modules/deliveries/repositories/delivery-requests.repo';
import { PersonConnectionsRouter } from '../modules/person-connections/trpc.router';
import { PersonsRouter } from '../modules/persons/trpc.router';
import { TasksRouter } from '../modules/tasks/trpc.router';
import { TeamsRouter } from '../modules/teams/trpc.router';
import { BaseRepository } from './base.repo';
import { hashToken } from './token-hash';

/**
 * Values that the input checks let through and that then failed in the database, and names that vanished
 * because a person has no last name (REVIEW12 C6:CORE-5 and C6:CORE-7). Through the real routers.
 */
const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 100_000_000) + 10_000_000);
const tenantId = rand();
const ownerId = rand();
/** A user without a last name. */
const monoId = rand();
const campaignId = rand();
const householdId = rand();
const sessionToken = `blank-values-${rand()}`;

const ctx = {
  auth: { tenant_id: tenantId, user_id: ownerId, session_id: sessionToken, name: 'Core Owner', role: 'owner' },
} as never;
const persons = PersonsRouter.createCaller(ctx);
const tasks = TasksRouter.createCaller(ctx);
const teams = TeamsRouter.createCaller(ctx);
const connections = PersonConnectionsRouter.createCaller(ctx);

const idOf = (row: unknown): string => String((row as { id: unknown }).id);
const codeOf = (call: Promise<unknown>): Promise<unknown> =>
  call.then(
    () => 'OK',
    (err: { code?: unknown }) => err.code,
  );

beforeAll(async () => {
  const by = { tenant_id: tenantId, createdby_id: ownerId, updatedby_id: ownerId };
  await db
    .insertInto('tenants')
    .values({ id: tenantId, name: 'Core', subscription_plan: 'movement', campaign_addon_status: 'active' })
    .execute();
  const user = { ...by, password: 'x', verified: true };
  await db
    .insertInto('authusers')
    .values([
      {
        ...user,
        id: ownerId,
        email: `core-${ownerId}@example.com`,
        first_name: 'Zed',
        last_name: 'Owner',
        role: 'owner',
      },
      {
        ...user,
        id: monoId,
        email: `core-${monoId}@example.com`,
        first_name: 'Mononym',
        last_name: null,
        role: 'user',
      },
    ])
    .execute();
  await db
    .insertInto('campaigns')
    .values({ ...by, id: campaignId, admin_id: ownerId, name: 'Office', kind: 'office' })
    .execute();
  await db
    .insertInto('households')
    .values({ ...by, id: householdId, campaign_id: campaignId, is_placeholder: true })
    .execute();
  await db
    .updateTable('tenants')
    .set({ admin_id: ownerId, createdby_id: ownerId, placeholder_household_id: householdId })
    .where('id', '=', tenantId)
    .execute();
  await db
    .insertInto('settings')
    .values({ ...by, key: 'current_campaign', value: JSON.stringify({ id: Number(campaignId) }) })
    .execute();
  await db
    .insertInto('sessions')
    .values({
      session_id: hashToken(sessionToken),
      user_id: ownerId,
      tenant_id: tenantId,
      ip_address: '127.0.0.1',
      status: 'active',
      expires_at: new Date(Date.now() + 3_600_000),
    })
    .execute();
});

afterAll(async () => {
  await db
    .updateTable('tenants')
    .set({ admin_id: null, createdby_id: null, placeholder_household_id: null })
    .where('id', '=', tenantId)
    .execute();
  for (const table of [
    'user_activity',
    'background_jobs',
    'notifications',
    'delivery_requests',
    'lists',
    'person_connections',
    'map_teams_persons',
    'teams',
    'tasks',
    'settings',
    'persons',
    'companies',
    'households',
    'sessions',
    'campaigns',
    'authusers',
  ]) {
    await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
  }
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
});

const addPerson = async (first_name: string, last_name: string | null = null): Promise<string> =>
  idOf(await persons.add({ first_name, last_name, volunteer_status: 'active' }));

describe('an empty choice in a picker', () => {
  it('clears the assignee, team and person of a task', async () => {
    const person_id = await addPerson('Tara');
    const team_id = idOf(await teams.add({ name: 'Blank' }));
    const id = idOf(await tasks.add({ name: 'T', assigned_to: ownerId, team_id, person_id }));
    const blank = { assigned_to: '', team_id: '', person_id: '' };
    expect(await codeOf(tasks.update({ id, data: blank }))).toBe('OK');
    expect(await tasks.getById(id)).toMatchObject({ assigned_to: null, team_id: null, person_id: null });
    expect(await codeOf(tasks.add({ name: 'New', ...blank }))).toBe('OK');
  });

  it('clears the captain and the lead of a team', async () => {
    const captain = await addPerson('Cap');
    const blank = { team_captain_id: '', team_lead_user_id: '' };
    const id = idOf(await teams.add({ name: 'T3', team_captain_id: captain, team_lead_user_id: ownerId }));
    expect(await codeOf(teams.update({ id, data: { name: 'T3', ...blank } }))).toBe('OK');
    const row = (await teams.getById(id)) as Record<string, unknown>;
    expect([row['team_captain_id'] ?? null, row['team_lead_user_id'] ?? null]).toEqual([null, null]);
    expect(await codeOf(teams.add({ name: 'T4', ...blank }))).toBe('OK');
  });

  it('clears the company and the assignee of a person', async () => {
    const id = await addPerson('Pat');
    await persons.update({ id, data: { assigned_to: ownerId } });
    expect(await codeOf(persons.update({ id, data: { company_id: '', assigned_to: '' } }))).toBe('OK');
    expect(await persons.getById(id)).toMatchObject({ company_id: null, assigned_to: null });
  });
});

describe('a connection that the database would refuse', () => {
  const pair = async (): Promise<[string, string]> => [await addPerson('A'), await addPerson('B')];

  it('control: a custom connection with a label is stored', async () => {
    const [a, b] = await pair();
    const data = { to_person_id: b, relation_type: 'custom' as const, custom_label: 'Neighbour' };
    expect(await codeOf(connections.add({ person_id: a, data }))).toBe('OK');
  });

  it.each([undefined, null])('a custom connection with the label %s is refused', async (custom_label) => {
    const [a, b] = await pair();
    const data = { to_person_id: b, relation_type: 'custom' as const, custom_label };
    expect(await codeOf(connections.add({ person_id: a, data }))).toBe('BAD_REQUEST');
  });

  it('a connection to the same person is refused', async () => {
    const [a] = await pair();
    const data = { to_person_id: a, relation_type: 'spouse' as const };
    expect(await codeOf(connections.add({ person_id: a, data }))).toBe('BAD_REQUEST');
  });

  it('an id that is not a number is refused as a wrong id', async () => {
    const [a] = await pair();
    const data = { to_person_id: 'abc', relation_type: 'spouse' as const };
    await expect(connections.add({ person_id: a, data })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: expect.stringContaining('Invalid ID format'),
    });
  });

  it('so is one to the same person written with zeros in front', async () => {
    const [a] = await pair();
    const data = { to_person_id: `0${a}`, relation_type: 'spouse' as const };
    expect(await codeOf(connections.add({ person_id: a, data }))).toBe('BAD_REQUEST');
  });
});

describe('a name without a last name', () => {
  const names = (rows: unknown[], key: string): unknown[] => (rows as Record<string, unknown>[]).map((r) => r[key]);

  it('is shown, found and sorted on in the teams list, for the captain and the lead', async () => {
    const cap = await addPerson('Capuchin');
    const other = await addPerson('Aaron', 'Zimmer');
    const mono = idOf(await teams.add({ name: 'Mono', team_captain_id: cap, team_lead_user_id: monoId }));
    const full = idOf(await teams.add({ name: 'Full', team_captain_id: other, team_lead_user_id: ownerId }));

    const byCaptain: any = await teams.getAll({ searchStr: 'capuchin' });
    expect(byCaptain.rows).toEqual([
      expect.objectContaining({ id: mono, team_captain_name: 'Capuchin', team_lead_user_name: 'Mononym' }),
    ]);
    const byLead: any = await teams.getAll({ searchStr: 'mononym' });
    expect(names(byLead.rows, 'id')).toEqual([mono]);
    const byFullName: any = await teams.getAll({ searchStr: 'aaron zimmer' });
    expect(names(byFullName.rows, 'id')).toEqual([full]);

    for (const [colId, expected] of [
      ['team_captain_name', [full, mono]],
      ['team_lead_user_name', [mono, full]],
    ] as const) {
      const sorted: any = await teams.getAll({ sortModel: [{ colId, sort: 'asc' }] });
      expect(names(sorted.rows, 'id').filter((id) => id === mono || id === full)).toEqual(expected);
    }
  });

  it('is found and sorted on as the assignee and creator of a task', async () => {
    const mono = idOf(await tasks.add({ name: 'For one name', assigned_to: monoId }));
    const full = idOf(await tasks.add({ name: 'For two names', assigned_to: ownerId }));
    const filtered: any = await tasks.getAll({ filterModel: { assigned_to: { value: 'monon' } } } as any);
    expect(names(filtered.rows, 'id').map(String)).toEqual([mono]);
    const sorted: any = await tasks.getAll({ sortModel: [{ colId: 'assigned_to', sort: 'asc' }] });
    const order = names(sorted.rows, 'id').map(String);
    expect(order.indexOf(mono)).toBeLessThan(order.indexOf(full));
  });

  it('is found as the creator of a list and as the requester of a delivery', async () => {
    const list = await db
      .insertInto('lists')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        name: 'Made by one name',
        object: 'people',
        is_dynamic: false,
        createdby_id: monoId,
        updatedby_id: monoId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const lists = await new ListsRepo().getAllWithCounts({
      tenant_id: tenantId,
      options: { filterModel: { created_by: { value: 'monon' } } } as any,
    });
    expect(names(lists.rows, 'id').map(String)).toEqual([String(list.id)]);

    const person_id = await addPerson('Requester');
    await db
      .insertInto('delivery_requests')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        household_id: householdId,
        person_id,
        status: 'new',
        createdby_id: ownerId,
        updatedby_id: ownerId,
      })
      .execute();
    const requests: any = await new DeliveryRequestsRepo().getAllWithCounts({
      tenant_id: tenantId,
      options: { searchStr: 'requester' } as any,
    } as any);
    expect(names(requests.rows, 'person_id').map(String)).toEqual([person_id]);
  });
});
