import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { StorageService } from '../../lib/storage.service';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../../lib/test-utils/exclusive-db-lock';
import {
  addRecord,
  type MergeWorkspace,
  removeMergeWorkspace,
  seedMergeWorkspace,
} from '../../lib/test-utils/merge-workspace';
import { performScheduledDeletions } from './deletions.handlers';

useExclusiveDbLock(DB_TEST_LOCKS.SCHEDULED_DELETIONS);

// Untyped on purpose: the fixtures leave out columns with a database default.
const db = BaseRepository.dbInstance as any;

const HOUR_MS = 60 * 60 * 1000;

describe('the daily deletion job removes what is due and nothing else', () => {
  let due: MergeWorkspace;
  let neighbour: MergeWorkspace;
  let deletedFiles: string[];
  let mailedTo: unknown[];

  const at = (hours: number): Date => new Date(Date.now() + hours * HOUR_MS);

  beforeEach(async () => {
    due = await seedMergeWorkspace();
    neighbour = await seedMergeWorkspace();
    deletedFiles = [];
    mailedTo = [];
    vi.spyOn(StorageService.prototype, 'delete').mockImplementation((key) => {
      deletedFiles.push(key);
      return Promise.resolve();
    });
    vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockImplementation((mail) => {
      mailedTo.push(mail.to);
      return Promise.resolve(undefined);
    });
    for (const w of [due, neighbour]) await addRecord(w, 'persons');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db
      .deleteFrom('background_jobs')
      .where('tenant_id', 'is', null)
      .where(sql`payload->>'wiped_tenant_id'`, '=', due.tenantId)
      .execute();
    for (const w of [due, neighbour]) {
      for (const table of ['profiles', 'files']) {
        await db.deleteFrom(table).where('tenant_id', '=', w.tenantId).execute();
      }
      await removeMergeWorkspace(w);
    }
  });

  const TABLES = ['persons', 'households', 'campaigns', 'settings', 'authusers'] as const;

  /** The number of rows a workspace has in each of these tables. */
  async function rowsOf(w: MergeWorkspace): Promise<Record<string, number>> {
    const tenants = await db.selectFrom('tenants').select('id').where('id', '=', w.tenantId).execute();
    const counts: Record<string, number> = { tenants: tenants.length };
    for (const table of TABLES) {
      const rows = await db.selectFrom(table).select('tenant_id').where('tenant_id', '=', w.tenantId).execute();
      counts[table] = rows.length;
    }
    return counts;
  }

  it('deletes a workspace that is due, tells its owner, and keeps one whose date has not come', async () => {
    const schedule = (w: MergeWorkspace, when: Date) =>
      db.updateTable('tenants').set({ deletion_scheduled_at: when }).where('id', '=', w.tenantId).execute();
    await schedule(due, at(-1));
    await schedule(neighbour, at(1));

    await performScheduledDeletions(db);

    const everything = { tenants: 1, persons: 1, households: 1, campaigns: 1, settings: 1, authusers: 1 };
    expect(await rowsOf(neighbour)).toEqual(everything);
    expect(await rowsOf(due)).toEqual(Object.fromEntries(Object.keys(everything).map((table) => [table, 0])));
    expect(mailedTo).toEqual([`merge-${due.userId}@example.com`]);
  });

  it('deletes an account that is due, with its photo, and keeps one whose date has not come', async () => {
    const photoOf = (w: MergeWorkspace): string => `uploads/${w.tenantId}/photo.png`;
    for (const [w, when] of [
      [due, at(-1)],
      [neighbour, at(1)],
    ] as const) {
      const file = await db
        .insertInto('files')
        .values({
          tenant_id: w.tenantId,
          filename: 'photo.png',
          mime_type: 'image/png',
          storage_key: photoOf(w),
          uploaded_by: w.userId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await db
        .insertInto('profiles')
        .values({ id: w.userId, tenant_id: w.tenantId, auth_id: w.userId, avatar_file_id: file.id })
        .execute();
      await db.updateTable('authusers').set({ deletion_scheduled_at: when }).where('id', '=', w.userId).execute();
    }

    await performScheduledDeletions(db);

    const emailOf = async (w: MergeWorkspace): Promise<unknown> => {
      const user = await db.selectFrom('authusers').select('email').where('id', '=', w.userId).executeTakeFirst();
      return user.email;
    };
    expect(await emailOf(due)).toBe(`deleted-${due.userId}@deleted.invalid`);
    expect(await emailOf(neighbour)).toBe(`merge-${neighbour.userId}@example.com`);
    expect(deletedFiles).toEqual([photoOf(due)]);
  });
});
