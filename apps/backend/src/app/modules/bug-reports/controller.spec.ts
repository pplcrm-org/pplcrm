import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { BugReportsController } from './controller';
import { BaseRepository } from '../../lib/base.repo';
import { hashToken } from '../../lib/token-hash';
import { trpcRouter } from '../trpc';

async function createTestSeed(db: any) {
  const rand = () => String(Math.floor(Math.random() * 100000000) + 1000000);
  const tenantId = rand();
  const userId = rand();

  await db
    .insertInto('tenants')
    .values({
      id: tenantId,
      name: 'Test Tenant Bug Reports',
    })
    .execute();

  await db
    .insertInto('authusers')
    .values({
      id: userId,
      tenant_id: tenantId,
      email: `test-${userId}@example.com`,
      password: 'password',
      first_name: 'Test',
      last_name: 'User',
      verified: true,
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();

  return { tenantId, userId };
}

async function cleanTenant(db: any, tenantId: string) {
  await db.deleteFrom('bug_reports').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('files').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('sessions').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
}

async function insertFile(db: any, tenantId: string, overrides: Record<string, unknown> = {}) {
  const row = await db
    .insertInto('files')
    .values({
      tenant_id: tenantId,
      filename: 'screenshot.png',
      mime_type: 'image/png',
      size_bytes: 1234,
      storage_key: `test/${tenantId}/screenshot.png`,
      ...overrides,
    })
    .returningAll()
    .executeTakeFirst();
  return row;
}

describe('BugReportsController Integration', () => {
  const controller = new BugReportsController();
  const db = (BaseRepository as any)._db;
  let tenantId: string;
  let userId: string;
  let auth: any;

  beforeEach(async () => {
    const seed = await createTestSeed(db);
    tenantId = seed.tenantId;
    userId = seed.userId;
    auth = { tenant_id: tenantId, user_id: userId };
  });

  afterEach(async () => {
    await cleanTenant(db, tenantId);
  });

  it('stores the report and enqueues exactly one send-bug-report-email job', async () => {
    const { id } = await controller.report(auth, {
      description: 'The save button does nothing',
      page_url: '/people/42',
      user_agent: 'TestBrowser/1.0',
      viewport: '1512x982',
    });

    const report = await db
      .selectFrom('bug_reports')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('id', '=', id)
      .executeTakeFirst();
    expect(report).toBeTruthy();
    expect(report.description).toBe('The save button does nothing');
    expect(report.page_url).toBe('/people/42');
    expect(String(report.created_by)).toBe(userId);
    expect(report.screenshot_file_id).toBeNull();

    const jobs = await db.selectFrom('background_jobs').selectAll().where('tenant_id', '=', tenantId).execute();
    expect(jobs).toHaveLength(1);
    const payload = typeof jobs[0].payload === 'string' ? JSON.parse(jobs[0].payload) : jobs[0].payload;
    expect(payload.type).toBe('send-bug-report-email');
    expect(String(payload.bugReportId)).toBe(String(id));
    expect(String(payload.tenant_id)).toBe(tenantId);
  });

  // The avatar menu offers "Report a bug" to everyone, but Viewers may otherwise change nothing.
  it('accepts a report from a Viewer, who still cannot store a file', async () => {
    const token = `viewer-report-${userId}`;
    await db.updateTable('authusers').set({ role: 'viewer' }).where('id', '=', userId).execute();
    await db
      .insertInto('sessions')
      .values({
        id: userId,
        session_id: hashToken(token),
        user_id: userId,
        tenant_id: tenantId,
        ip_address: '127.0.0.1',
        status: 'active',
        expires_at: new Date(Date.now() + 60_000),
      })
      .execute();
    const caller = trpcRouter.createCaller({ auth: { ...auth, session_id: token } } as any);

    const { id } = await caller.bugReports.report({ description: 'The map stays empty' });

    const report = await db
      .selectFrom('bug_reports')
      .select(['created_by', 'description'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    expect(report).toEqual({ created_by: userId, description: 'The map stays empty' });
    await expect(caller.files.registerFile({ filename: 'shot.png', uploadHandle: 'x' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });

    // Nor claim a stored one: a file named by a report gets an owner and can no longer be deleted.
    const file = await insertFile(db, tenantId);
    await expect(
      caller.bugReports.report({ description: 'The map stays empty', screenshot_file_id: String(file.id) }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const reports = await db.selectFrom('bug_reports').select('id').where('tenant_id', '=', tenantId).execute();
    expect(reports).toHaveLength(1);
  });

  it('links the screenshot file to the report inside the transaction', async () => {
    const file = await insertFile(db, tenantId);

    const { id } = await controller.report(auth, {
      description: 'Broken layout, see screenshot',
      screenshot_file_id: String(file.id),
    });

    const linked = await db
      .selectFrom('files')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('id', '=', file.id)
      .executeTakeFirst();
    expect(linked.entity_type).toBe('bug_report');
    expect(String(linked.entity_id)).toBe(String(id));
  });

  // An upload with the same contents as a stored file is answered with the stored file.
  it.each(['newsletter', 'team', 'bug_report'])(
    'leaves an image that already belongs to a %s with its owner, and still links it to the report',
    async (entity_type) => {
      const file = await insertFile(db, tenantId, { entity_type, entity_id: '77' });

      const { id } = await controller.report(auth, {
        description: 'The flyer looks wrong in the preview',
        screenshot_file_id: String(file.id),
      });

      const row = await db
        .selectFrom('files')
        .select(['entity_type', 'entity_id'])
        .where('tenant_id', '=', tenantId)
        .where('id', '=', file.id)
        .executeTakeFirstOrThrow();
      expect({ ...row, entity_id: String(row.entity_id) }).toEqual({ entity_type, entity_id: '77' });
      const report = await db
        .selectFrom('bug_reports')
        .select('screenshot_file_id')
        .where('tenant_id', '=', tenantId)
        .where('id', '=', id)
        .executeTakeFirstOrThrow();
      expect(String(report.screenshot_file_id)).toBe(String(file.id));
    },
  );

  it('rejects a screenshot file that belongs to another tenant (cross-tenant probe)', async () => {
    const other = await createTestSeed(db);
    const foreignFile = await insertFile(db, other.tenantId);

    try {
      await expect(
        controller.report(auth, {
          description: 'Sneaky report',
          screenshot_file_id: String(foreignFile.id),
        }),
      ).rejects.toThrow('We couldn’t find the screenshot');

      const reports = await db.selectFrom('bug_reports').selectAll().where('tenant_id', '=', tenantId).execute();
      expect(reports).toHaveLength(0);
    } finally {
      await cleanTenant(db, other.tenantId);
    }
  });

  it('rejects a non-image file as a screenshot', async () => {
    const file = await insertFile(db, tenantId, { filename: 'notes.pdf', mime_type: 'application/pdf' });

    await expect(
      controller.report(auth, {
        description: 'PDF attached',
        screenshot_file_id: String(file.id),
      }),
    ).rejects.toThrow('The screenshot must be an image');
  });

  it('rate-limits the sixth report inside an hour', async () => {
    for (let i = 0; i < 5; i++) {
      await controller.report(auth, { description: `Report ${i}` });
    }

    await expect(controller.report(auth, { description: 'One too many' })).rejects.toThrow('Too many requests');

    const reports = await db.selectFrom('bug_reports').selectAll().where('tenant_id', '=', tenantId).execute();
    expect(reports).toHaveLength(5);
  });
});
