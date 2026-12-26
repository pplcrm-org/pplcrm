import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ExportsController } from './controller';
import { ExportsRepo } from './repositories/exports.repo';
import { BaseRepository } from '../../lib/base.repo';

const { deleteBlob } = vi.hoisted(() => ({ deleteBlob: vi.fn() }));
vi.mock('../../lib/storage.service', () => ({
  StorageService: class {
    delete = deleteBlob;
    upload = vi.fn().mockResolvedValue(undefined);
    uploadStream = vi.fn().mockResolvedValue(undefined);
    download = vi.fn().mockResolvedValue(undefined);
  },
}));

describe('ExportsController & Recovery', () => {
  const controller = new ExportsController();
  const db = (BaseRepository as any)._db;
  const rand = () => String(Math.floor(Math.random() * 100000000) + 10000000);
  let tenantId: string;
  let userId: string;

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();

    await db
      .insertInto('tenants')
      .values({
        id: tenantId,
        name: 'Exports Test Tenant',
      })
      .execute();

    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `user-${userId}@example.com`,
        password: 'password',
        first_name: 'Test',
        last_name: 'User',
        verified: true,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
  });

  afterEach(async () => {
    vi.useRealTimers();
    // Clean up
    await db.deleteFrom('rate_limits').where('key', '=', `queueExport:${tenantId}`).execute();
    await db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('data_exports').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('should queue and delete exports correctly', async () => {
    const auth = { tenant_id: tenantId, user_id: userId, name: 'Test User' } as any;

    // Queue export
    const queueRes = await controller.queueExport(
      {
        entity: 'persons',
        options: {},
      },
      auth,
    );

    expect(queueRes.id).toBeDefined();

    // Check data_exports has been created
    const record = await controller.getById(queueRes.id, auth);
    expect(record).toBeDefined();
    expect(record.status).toBe('pending');

    // Check background job has been queued
    const job = await db.selectFrom('background_jobs').selectAll().where('tenant_id', '=', tenantId).executeTakeFirst();
    expect(job).toBeDefined();

    // Delete export
    const delRes = await controller.deleteExport(queueRes.id, auth);
    expect(delRes.success).toBe(true);

    // Verify record is deleted
    await expect(controller.getById(queueRes.id, auth)).rejects.toThrow();

    // Verify background job is deleted
    const jobAfterDelete = await db
      .selectFrom('background_jobs')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .executeTakeFirst();
    expect(jobAfterDelete).toBeUndefined();
  });

  it('refuses, and queues nothing, when the export cannot apply a filter', async () => {
    const auth = { tenant_id: tenantId, user_id: userId, name: 'Test User' } as any;
    const options = { filterModel: { seat_status: { op: 'contains', value: 'Elm' } } };

    await expect(controller.queueExport({ entity: 'persons', options }, auth)).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: expect.stringContaining('seat_status'),
    });

    for (const table of ['data_exports', 'background_jobs']) {
      expect(await db.selectFrom(table).select('id').where('tenant_id', '=', tenantId).execute()).toEqual([]);
    }
  });

  it('refuses a fourth export while three are waiting, and allows it when one has finished', async () => {
    const auth = { tenant_id: tenantId, user_id: userId, name: 'Test User' } as any;
    const queue = () => controller.queueExport({ entity: 'persons', options: {} }, auth);
    const { id } = await queue();
    await queue();
    await queue();

    await expect(queue()).rejects.toMatchObject({
      code: 'TOO_MANY_REQUESTS',
      message: expect.stringContaining('3 exports in progress'),
    });

    await db.updateTable('data_exports').set({ status: 'completed' }).where('id', '=', id).execute();
    expect((await queue()).status).toBe('pending');
  });

  it('refuses the 31st export of an hour, however fast the others finished', async () => {
    const auth = { tenant_id: tenantId, user_id: userId, name: 'Test User' } as any;
    const queue = () => controller.queueExport({ entity: 'persons', options: {} }, auth);
    // The hours are those of the clock, so the 31 exports must not lie on both sides of one. It is the
    // current hour, because counters of more than a day ago are deleted while the test runs.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date().setMinutes(30) });
    for (let i = 0; i < 30; i++) {
      await queue();
      await db.updateTable('data_exports').set({ status: 'completed' }).where('tenant_id', '=', tenantId).execute();
    }

    await expect(queue()).rejects.toThrow(/a lot of exports in the last hour/);
    const stored = await db.selectFrom('data_exports').select('id').where('tenant_id', '=', tenantId).execute();
    expect(stored).toHaveLength(30);
  });

  it('deletes the stored file with the export, and leaves the file of an export it may not delete', async () => {
    const owner = { tenant_id: tenantId, user_id: userId, role: 'user', name: 'Test User' } as any;
    const storage_key = `exports/${tenantId}/people.csv`;
    const { id } = await controller.queueExport({ entity: 'persons', options: {} }, owner);
    await db.updateTable('data_exports').set({ status: 'completed', storage_key }).where('id', '=', id).execute();
    deleteBlob.mockReset().mockResolvedValue(undefined);

    await expect(controller.deleteExport(id, { ...owner, user_id: '1' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(deleteBlob).not.toHaveBeenCalled();

    await controller.deleteExport(id, owner);
    expect(deleteBlob.mock.calls).toEqual([[storage_key]]);
  });

  // D4:13. The row and its job were stored one after the other, so a failure between them left an export
  // that stays "pending" and takes one of the few places in the queue.
  it('stores no export when its job cannot be queued', async () => {
    const auth = { tenant_id: tenantId, user_id: userId, name: 'Test User' } as any;
    const refuse = `refuse_export_job_${tenantId}`;
    const failing = vi.spyOn(ExportsRepo.prototype, 'enqueueExportCsvJob').mockRejectedValueOnce(new Error(refuse));
    await expect(controller.queueExport({ entity: 'persons', options: {} }, auth)).rejects.toThrow(refuse);
    failing.mockRestore();

    const exportsOf = () => db.selectFrom('data_exports').select('id').where('tenant_id', '=', tenantId).execute();
    expect(await exportsOf()).toEqual([]);

    const { id } = await controller.queueExport({ entity: 'persons', options: {} }, auth);
    const jobs = await db.selectFrom('background_jobs').select('payload').where('tenant_id', '=', tenantId).execute();
    expect((await exportsOf()).map((row: { id: unknown }) => String(row.id))).toEqual([id]);
    expect(jobs.map((job: any) => job.payload.export_id)).toEqual([id]);
  });

  // F4:GRID-2. Without these the job cannot tell a selection from an export of everything.
  it('passes the ticked rows on to the job', async () => {
    const auth = { tenant_id: tenantId, user_id: userId, name: 'Test User' } as any;
    await controller.queueExport({ entity: 'persons', options: {}, selectedIds: ['7', '3'] }, auth);
    const job = await db.selectFrom('background_jobs').select('payload').where('tenant_id', '=', tenantId).execute();
    expect(job[0].payload.selected_ids).toEqual(['7', '3']);
  });

  it('still refuses a member who ticks rows of the workspace user list', async () => {
    const auth = { tenant_id: tenantId, user_id: userId, name: 'Test User', role: 'user' } as any;
    await expect(
      controller.queueExport({ entity: 'users', options: {}, selectedIds: [userId] }, auth),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  describe('who may export the workspace user list and activity log', () => {
    // Entity `users` reads `authusers` — every colleague's address, role, verification and
    // deactivation state. Every other route to that roster (invite, list users, change a role) is
    // already admin/owner-only, and no data grid in the Angular app sets exportEntity: 'users',
    // so nothing shipped asks for it.
    // `authusers` is the real table name behind `users`, so it must not get around the rule.
    it.each(['users', 'authusers', 'user_activity'])('refuses a non-privileged member %s', async (entity) => {
      const auth = { tenant_id: tenantId, user_id: userId, role: 'user' } as any;

      await expect(controller.queueExport({ entity, options: {} }, auth)).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });

      const queued = await db
        .selectFrom('data_exports')
        .select('id')
        .where('tenant_id', '=', tenantId)
        .executeTakeFirst();
      expect(queued, 'a refused export must not leave a data_exports row behind').toBeUndefined();
    });

    it('allows an admin', async () => {
      const auth = { tenant_id: tenantId, user_id: userId, role: 'admin' } as any;

      const res = await controller.queueExport({ entity: 'users', options: {} }, auth);
      expect(res.status).toBe('pending');
    });

    it('still allows a non-privileged member to export ordinary records', async () => {
      const auth = { tenant_id: tenantId, user_id: userId, role: 'user' } as any;

      const res = await controller.queueExport({ entity: 'persons', options: {} }, auth);
      expect(res.status).toBe('pending');
    });
  });

  describe('what the list says about a colleague’s export', () => {
    // The Exports tab lists the whole workspace, but the download route and the delete mutation
    // both go through canAccessExport. The list used to report downloadable purely from whether
    // the file existed, so the page offered a button that answered 403.
    async function completedExportOwnedBy(ownerId: string): Promise<string> {
      const auth = { tenant_id: tenantId, user_id: ownerId, role: 'user' } as any;
      const res = await controller.queueExport({ entity: 'persons', options: {} }, auth);
      await controller.getRepo().updateStatus(res.id, tenantId, 'completed', {
        rowCount: 5,
        storageKey: `exports/${res.id}.csv`,
      });
      return res.id;
    }

    it('withholds the download from a colleague and marks the row as someone else’s', async () => {
      const exportId = await completedExportOwnedBy(userId);
      const colleague = { tenant_id: tenantId, user_id: rand(), role: 'user' } as any;

      const row = (await controller.list(colleague)).find((r) => r.id === exportId);

      expect(row).toBeDefined();
      expect(row?.downloadable, 'the download route would answer 403 for this caller').toBe(false);
      expect(row?.ownedByOther).toBe(true);
    });

    it('offers the download to the member who requested it', async () => {
      const exportId = await completedExportOwnedBy(userId);
      const owner = { tenant_id: tenantId, user_id: userId, role: 'user' } as any;

      const row = (await controller.list(owner)).find((r) => r.id === exportId);

      expect(row?.downloadable).toBe(true);
      expect(row?.ownedByOther).toBe(false);
    });

    it('offers the download to an admin who did not request it', async () => {
      const exportId = await completedExportOwnedBy(userId);
      const admin = { tenant_id: tenantId, user_id: rand(), role: 'admin' } as any;

      const row = (await controller.list(admin)).find((r) => r.id === exportId);

      expect(row?.downloadable).toBe(true);
      expect(row?.ownedByOther).toBe(false);
    });

    it('still reports a stored-file-less export of your own as not downloadable', async () => {
      const auth = { tenant_id: tenantId, user_id: userId, role: 'user' } as any;
      const res = await controller.logInstantExport({ entity: 'persons', fileName: 'p.csv', rowCount: 3 }, auth);

      const row = (await controller.list(auth)).find((r) => r.id === res.id);

      expect(row?.downloadable, 'nothing was stored server-side for an instant export').toBe(false);
      expect(row?.ownedByOther).toBe(false);
    });
  });

  describe('who may delete an export', () => {
    async function queueAsOwnerMember(): Promise<string> {
      const auth = { tenant_id: tenantId, user_id: userId, role: 'user' } as any;
      const res = await controller.queueExport({ entity: 'persons', options: {} }, auth);
      return res.id;
    }

    it('refuses a colleague who did not create it', async () => {
      const exportId = await queueAsOwnerMember();
      const colleague = { tenant_id: tenantId, user_id: rand(), role: 'user' } as any;

      await expect(controller.deleteExport(exportId, colleague)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });

    it('allows an admin who did not create it', async () => {
      const exportId = await queueAsOwnerMember();
      const admin = { tenant_id: tenantId, user_id: rand(), role: 'admin' } as any;

      await expect(controller.deleteExport(exportId, admin)).resolves.toEqual({ success: true });
    });
  });
});
