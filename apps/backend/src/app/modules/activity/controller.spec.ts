import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { BaseRepository } from '../../lib/base.repo';
import { ActivityController } from './controller';

vi.mock('../../lib/mail/transactional-mail.service', () => ({
  TransactionalEmailService: class {
    sendMail = vi.fn().mockResolvedValue(undefined);
  },
}));

describe('ActivityController', () => {
  let controller: ActivityController;

  beforeEach(() => {
    controller = new ActivityController();
    vi.restoreAllMocks();
  });

  it('should log a user-authored interaction against a record via repo.log', async () => {
    const auth = { tenant_id: 'tenant-1', user_id: 'user-1' } as any;
    const spy = vi.spyOn((controller as any).repo, 'log').mockResolvedValue(undefined);

    await controller.logInteraction(auth, {
      entity: 'persons',
      entityId: 'p-42',
      type: 'call',
      note: '  left a voicemail  ',
    });

    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        tenant_id: 'tenant-1',
        user_id: 'user-1',
        activity: 'call',
        entity: 'persons',
        entity_id: 'p-42',
        metadata: expect.objectContaining({ note: 'left a voicemail', occurred_at: expect.any(String) }),
      }),
    );
  });

  it('should store a null note when none is provided', async () => {
    const auth = { tenant_id: 'tenant-1', user_id: 'user-1' } as any;
    const spy = vi.spyOn((controller as any).repo, 'log').mockResolvedValue(undefined);

    await controller.logInteraction(auth, { entity: 'households', entityId: 'h-1', type: 'door_knock' });

    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({ activity: 'door_knock', metadata: expect.objectContaining({ note: null }) }),
    );
  });

  it('should delete activities older than the flat 90-day retention window for every tenant', async () => {
    const db = (BaseRepository as any)._db;
    const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
    const DAY_MS = 24 * 60 * 60 * 1000;
    const tenantIds = [rand(), rand()];
    try {
      for (const tenant_id of tenantIds) {
        const user_id = rand();
        await db.insertInto('tenants').values({ id: tenant_id, name: 'Retention' }).execute();
        await db
          .insertInto('authusers')
          .values({
            id: user_id,
            tenant_id,
            email: `t-${user_id}@example.com`,
            password: 'x',
            first_name: 'T',
            last_name: 'U',
            verified: true,
            createdby_id: user_id,
            updatedby_id: user_id,
          })
          .execute();
        for (const [activity, ageDays] of [
          ['create', 91],
          ['update', 89],
        ] as const) {
          await db
            .insertInto('user_activity')
            .values({
              tenant_id,
              user_id,
              activity,
              entity: 'persons',
              createdby_id: user_id,
              updatedby_id: user_id,
              created_at: new Date(Date.now() - ageDays * DAY_MS),
            })
            .execute();
        }
      }

      await controller.deleteOldActivities();

      for (const tenant_id of tenantIds) {
        const left = await db
          .selectFrom('user_activity')
          .select('activity')
          .where('tenant_id', '=', tenant_id)
          .execute();
        expect(left).toEqual([{ activity: 'update' }]);
      }
    } finally {
      for (const table of ['user_activity', 'authusers'] as const) {
        await db.deleteFrom(table).where('tenant_id', 'in', tenantIds).execute();
      }
      await db.deleteFrom('tenants').where('id', 'in', tenantIds).execute();
    }
  });

  describe('exporting the activity log', () => {
    const db = (BaseRepository as any)._db;
    const rand = (): string => String(Math.floor(Math.random() * 100_000_000) + 10_000_000);
    let auth: any;

    beforeEach(async () => {
      auth = { tenant_id: rand(), user_id: rand(), name: 'Dana' };
      const by = { tenant_id: auth.tenant_id, createdby_id: auth.user_id, updatedby_id: auth.user_id };
      await db.insertInto('tenants').values({ id: auth.tenant_id, name: 'Activity export' }).execute();
      await db
        .insertInto('authusers')
        .values({ ...by, id: auth.user_id, email: `ax-${auth.user_id}@example.com`, password: 'x', first_name: 'Dana' })
        .execute();
    });

    afterEach(async () => {
      for (const table of ['background_jobs', 'data_exports', 'authusers']) {
        await db.deleteFrom(table).where('tenant_id', '=', auth.tenant_id).execute();
      }
      await db.deleteFrom('tenants').where('id', '=', auth.tenant_id).execute();
    });

    const run = () => controller.exportCsv({ tenant_id: auth.tenant_id, options: { userId: auth.user_id } }, auth);
    const rowsOf = (table: string): Promise<any[]> =>
      db.selectFrom(table).selectAll().where('tenant_id', '=', auth.tenant_id).execute();

    it('should queue activity export as a background job and return processing status', async () => {
      expect(await run()).toEqual({ status: 'processing' });

      const [stored, ...others] = await rowsOf('data_exports');
      expect(others).toEqual([]);
      expect(stored).toMatchObject({
        user_id: auth.user_id,
        entity: 'user_activity',
        status: 'pending',
        file_name: expect.any(String),
        columns: expect.any(Array),
      });
      expect(await rowsOf('background_jobs')).toEqual([
        expect.objectContaining({
          queue: 'default',
          status: 'pending',
          payload: expect.objectContaining({ type: 'export_csv', export_id: String(stored.id), user_id: auth.user_id }),
        }),
      ]);
    });

    // D4:13, the same fault as the Exports page had.
    it('stores no export when its job cannot be queued', async () => {
      vi.spyOn((controller as any).activityRepo, 'enqueueActivityExportJob').mockRejectedValue(new Error('no job'));
      await expect(run()).rejects.toThrow('no job');
      expect(await rowsOf('data_exports')).toEqual([]);
    });
  });
});

/** The Activity page: what every user of the workspace did, newest first. */
describe('the activity log of the workspace', () => {
  const db = (BaseRepository as any)._db;
  const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
  const [tenantId, otherTenantId, anaId, benId, strangerId] = [rand(), rand(), rand(), rand(), rand()];
  const auth = { tenant_id: tenantId, user_id: anaId } as any;
  /** Oldest first. */
  const DONE = [
    [anaId, 'create', 'persons'],
    [benId, 'update', 'person'],
    [benId, 'delete', 'tasks'],
    [anaId, 'export', 'tasks_archived'],
    [benId, 'update', 'households'],
  ] as const;

  const feed = async (options: Record<string, unknown> = {}) => {
    const { rows, count } = await new ActivityController().getFeed(auth, options);
    return { done: rows.map((row: any) => `${row.first_name} ${row.activity} ${row.entity}`), count };
  };

  beforeAll(async () => {
    const addUser = async (tenant_id: string, id: string, first_name: string) =>
      db
        .insertInto('authusers')
        .values({
          id,
          tenant_id,
          email: `activity-${id}@example.com`,
          password: 'x',
          first_name,
          last_name: 'User',
          createdby_id: id,
          updatedby_id: id,
        })
        .execute();
    const log = async (tenant_id: string, user_id: string, activity: string, entity: string, hour: number) =>
      db
        .insertInto('user_activity')
        .values({
          tenant_id,
          user_id,
          activity,
          entity,
          createdby_id: user_id,
          updatedby_id: user_id,
          created_at: new Date(Date.UTC(2026, 0, 5, hour)),
        })
        .execute();
    for (const id of [tenantId, otherTenantId]) await db.insertInto('tenants').values({ id, name: 'Log' }).execute();
    await addUser(tenantId, anaId, 'Ana');
    await addUser(tenantId, benId, 'Ben');
    await addUser(otherTenantId, strangerId, 'Ana');
    for (const [hour, [user, activity, entity]] of DONE.entries()) await log(tenantId, user, activity, entity, hour);
    await log(otherTenantId, strangerId, 'create', 'persons', 9);
  });

  afterAll(async () => {
    for (const table of ['user_activity', 'authusers']) {
      await db.deleteFrom(table).where('tenant_id', 'in', [tenantId, otherTenantId]).execute();
    }
    await db.deleteFrom('tenants').where('id', 'in', [tenantId, otherTenantId]).execute();
  });

  it('shows everything that was done in this workspace only, newest first', async () => {
    expect(await feed()).toEqual({
      done: [
        'Ben update households',
        'Ana export tasks_archived',
        'Ben delete tasks',
        'Ben update person',
        'Ana create persons',
      ],
      count: 5,
    });
  });

  it.each([
    [{ entity: 'persons' }, ['Ben update person', 'Ana create persons']],
    [{ entity: 'task' }, ['Ana export tasks_archived', 'Ben delete tasks']],
    [{ activity: 'update' }, ['Ben update households', 'Ben update person']],
    [{ userId: benId, activity: 'update', entity: 'people' }, ['Ben update person']],
    [{ searchStr: ' ana ' }, ['Ana export tasks_archived', 'Ana create persons']],
    [{ searchStr: 'n_' }, []],
  ])('with the filter %j shows and counts only what matches', async (options, done) => {
    expect(await feed(options)).toEqual({ done, count: done.length });
  });

  it('gives a page of it with the number of all', async () => {
    expect(await feed({ startRow: 1, endRow: 3 })).toEqual({
      done: ['Ana export tasks_archived', 'Ben delete tasks'],
      count: 5,
    });
  });

  it('a call or visit that staff write down is in the history of that person, with its note and time', async () => {
    const controller = new ActivityController();
    const occurredAt = new Date(Date.UTC(2026, 0, 4, 18));
    await controller.logInteraction(auth, {
      entity: 'persons',
      entityId: '42',
      type: 'call',
      note: '  left a voicemail  ',
      occurredAt,
    });
    await controller.logInteraction(auth, { entity: 'persons', entityId: '42', type: 'door_knock', note: '  ' });
    await controller.logInteraction(auth, { entity: 'persons', entityId: '43', type: 'note', note: 'Someone else' });

    const { rows } = await controller.getActivities(tenantId, 'persons', '42');
    expect(rows.map((row: any) => [row.activity, row.first_name, row.metadata])).toEqual([
      ['door_knock', 'Ana', { note: null, occurred_at: expect.any(String) }],
      ['call', 'Ana', { note: 'left a voicemail', occurred_at: occurredAt.toISOString() }],
    ]);
    await db
      .deleteFrom('user_activity')
      .where('tenant_id', '=', tenantId)
      .where('entity_id', 'in', ['42', '43'])
      .execute();
  });
});
