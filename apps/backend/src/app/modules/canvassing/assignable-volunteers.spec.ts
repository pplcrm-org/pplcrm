import { beforeEach, describe, expect, it } from 'vitest';

import { AssignableVolunteersObj, type IAuthKeyPayload } from '@common';

import { BaseRepository } from '../../lib/base.repo';
import { CanvassingController } from './controller';

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

/** The "Assign turfs" page: who is offered, in which order, and how many people one turf takes. */
describe('people who can be put on a turf', () => {
  const db = BaseRepository.dbInstance;
  const controller = new CanvassingController();
  let auth: IAuthKeyPayload;
  let campaignId: string;
  let householdId: string;

  beforeEach(async () => {
    const tenantId = rand();
    const userId = rand();
    campaignId = rand();
    householdId = rand();
    const audit = { createdby_id: userId, updatedby_id: userId };
    await db.insertInto('tenants').values({ id: tenantId, name: 'Assign Test' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `t-${userId}@example.com`,
        password: 'x',
        first_name: 'T',
        last_name: 'U',
        verified: true,
        ...audit,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ id: campaignId, tenant_id: tenantId, admin_id: userId, name: 'C', ...audit })
      .execute();
    await db
      .insertInto('households')
      .values({ id: householdId, tenant_id: tenantId, ...audit })
      .execute();
    auth = { tenant_id: tenantId, user_id: userId, session_id: 's', role: 'admin' } as IAuthKeyPayload;
  });

  async function person(first: string, over: Record<string, unknown> = {}): Promise<string> {
    const id = rand();
    await db
      .insertInto('persons')
      .values({
        id,
        tenant_id: auth.tenant_id,
        household_id: householdId,
        first_name: first,
        last_name: 'Tester',
        volunteer_status: 'active',
        createdby_id: auth.user_id,
        updatedby_id: auth.user_id,
        ...over,
      })
      .execute();
    return id;
  }

  async function turf(name: string): Promise<string> {
    const { id } = await controller.addTurf(auth, { name, campaign_id: campaignId });
    return id;
  }

  const find = (input: Record<string, unknown> = {}) =>
    controller.findAssignable(auth, AssignableVolunteersObj.parse(input));

  it('offers volunteers only, those without a turf first, and names the turf of the others', async () => {
    const ann = await person('Ann', { email: 'ann@example.com' });
    await person('Bo', { mobile: '(613) 555-0142' });
    await person('Cy', { volunteer_status: null });
    await person('Di', { deceased_at: new Date() });
    const elm = await turf('Elm Street');
    await controller.assignTurf(auth, { turf_id: elm, volunteer_person_id: ann });

    const res = await find();

    expect(res.total).toBe(2);
    expect(res.rows).toEqual([
      expect.objectContaining({ name: 'Bo Tester', turfs: [], can_email: false, can_text: true }),
      expect.objectContaining({
        name: 'Ann Tester',
        turfs: [{ id: elm, name: 'Elm Street' }],
        can_email: true,
        can_text: false,
      }),
    ]);
  });

  it('does not offer a text to a mobile number outside Canada and the US', async () => {
    await person('Eve', { mobile: '+44 7700 900123' });

    expect((await find()).rows).toEqual([expect.objectContaining({ can_email: false, can_text: false })]);
  });

  it('no longer counts a turf that was retired', async () => {
    const ann = await person('Ann', { email: 'ann@example.com' });
    const elm = await turf('Elm Street');
    await controller.assignTurf(auth, { turf_id: elm, volunteer_person_id: ann });
    await controller.retireTurf(auth, elm);
    expect((await find()).rows[0]?.turfs).toEqual([]);
  });

  it('offers someone approved in the volunteer app who has no volunteer standing', async () => {
    const cy = await person('Cy', { volunteer_status: null });
    await db
      .insertInto('companion_volunteers')
      .values({ tenant_id: auth.tenant_id, person_id: cy, status: 'approved' })
      .execute();
    expect((await find()).rows.map((r) => r.person_id)).toEqual([cy]);
  });

  it('finds people by name, and everyone in People when asked', async () => {
    await person('Ann');
    const cy = await person('Cy', { volunteer_status: null });
    expect((await find({ search: 'cy' })).rows).toEqual([]);
    expect((await find({ search: 'cy test', everyone: true })).rows.map((r) => r.person_id)).toEqual([cy]);
  });

  it('re-reads exactly the named people, and none of another workspace', async () => {
    const cy = await person('Cy', { volunteer_status: null });
    await person('Ann');
    expect((await find({ person_ids: [cy] })).rows.map((r) => r.person_id)).toEqual([cy]);
    expect((await find({ person_ids: [] })).rows).toEqual([]);
    const other = { ...auth, tenant_id: rand() };
    expect((await controller.findAssignable(other, { everyone: true, person_ids: [cy] })).rows).toEqual([]);
  });

  it('takes a group of five on one turf, and still limits repeated links to one person', async () => {
    const elm = await turf('Elm Street');
    const group: string[] = [];
    for (const name of ['Ann', 'Bo', 'Cy', 'Di', 'Ed'])
      group.push(await person(name, { email: `${name}@example.com` }));
    for (const id of group) await controller.assignTurf(auth, { turf_id: elm, volunteer_person_id: id });
    expect(await controller.getTurfCanvassers(auth, elm)).toHaveLength(5);

    const again = { turf_id: elm, volunteer_person_id: group[0] ?? '' };
    await controller.assignTurf(auth, again);
    await controller.assignTurf(auth, again);
    await expect(controller.assignTurf(auth, again)).rejects.toThrow('re-sent several times recently');
  });
});
