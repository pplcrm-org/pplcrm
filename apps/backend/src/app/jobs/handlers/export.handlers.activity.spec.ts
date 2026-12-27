import type { Readable } from 'stream';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { StorageService } from '../../lib/storage.service';
import { handleExportCsv } from './export.handlers';

/**
 * The file an administrator downloads from the Activity page: who did what in the workspace. It must hold the
 * rows of the page's filters, and no row of another workspace.
 */
const db = BaseRepository.dbInstance;
// Untyped like the sibling specs: the fixtures set only the columns that the tests are about.
const fixtures: any = db;
const rand = (): string => String(Math.floor(Math.random() * 900_000_000) + 100_000_000);

describe('the background export of the activity log', () => {
  const tenantId = rand();
  const otherTenantId = rand();
  const dana = rand();
  const lee = rand();
  const stranger = rand();
  const tenantIds = [tenantId, otherTenantId];
  let uploaded = '';

  beforeAll(async () => {
    vi.spyOn(StorageService.prototype, 'uploadStream').mockImplementation(
      async (_key: string, stream: Readable): Promise<void> => {
        for await (const chunk of stream) uploaded += String(chunk);
      },
    );
    // The file of an export without rows is deleted again.
    vi.spyOn(StorageService.prototype, 'delete').mockResolvedValue(undefined);
    vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined);

    await fixtures
      .insertInto('tenants')
      .values(tenantIds.map((id) => ({ id, name: 'Activity export' })))
      .execute();
    const user = (id: string, tenant_id: string, first_name: string) => ({
      id,
      tenant_id,
      first_name,
      last_name: 'Staff',
      email: `activity-${id}@example.com`,
      password: 'x',
      role: 'admin',
      verified: true,
      createdby_id: id,
      updatedby_id: id,
    });
    await fixtures
      .insertInto('authusers')
      .values([user(dana, tenantId, 'Dana'), user(lee, tenantId, 'Lee'), user(stranger, otherTenantId, 'Dana')])
      .execute();
    const did = (user_id: string, activity: string, entity: string, entity_id: string) => ({
      tenant_id: user_id === stranger ? otherTenantId : tenantId,
      user_id,
      activity,
      entity,
      entity_id,
      createdby_id: user_id,
      updatedby_id: user_id,
    });
    await fixtures
      .insertInto('user_activity')
      .values([
        did(dana, 'create', 'persons', '1'),
        did(dana, 'delete', 'tasks', '2'),
        did(lee, 'create', 'tasks', '3'),
        did(stranger, 'create', 'persons', '4'),
      ])
      .execute();
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    for (const table of ['background_jobs', 'data_exports', 'user_activity', 'authusers'] as const) {
      await db.deleteFrom(table).where('tenant_id', 'in', tenantIds).execute();
    }
    await db.deleteFrom('tenants').where('id', 'in', tenantIds).execute();
  });

  it.each([
    ['nothing', {}, ['1', '2', '3']],
    ['a user', { userId: dana }, ['1', '2']],
    ['a kind of record', { entity: 'tasks' }, ['2', '3']],
    ['an activity', { activity: 'create' }, ['1', '3']],
    ['a name', { searchStr: 'dana' }, ['1', '2']],
    ['two of them', { userId: dana, activity: 'create' }, ['1']],
  ])('filtered by %s, holds exactly those rows of the own workspace', async (_filter, options, expected) => {
    const { id } = await fixtures
      .insertInto('data_exports')
      .values({
        tenant_id: tenantId,
        user_id: dana,
        entity: 'user_activity',
        file_name: 'activity.csv',
        status: 'pending',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    uploaded = '';

    await handleExportCsv(
      {
        type: 'export_csv',
        export_id: String(id),
        tenant_id: tenantId,
        user_id: dana,
        entity: 'user_activity',
        table: 'user_activity',
        options,
        columns: ['entity_id'],
        file_name: 'activity.csv',
      },
      db,
    );

    expect(uploaded.split('\n').slice(1).filter(Boolean).sort()).toEqual(expected);
  });
});
