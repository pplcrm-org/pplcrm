import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { IAuthKeyPayload } from '@common';
import { BaseRepository } from '../../lib/base.repo';
import { OUTSIDE_SERVICE_MAX_ATTEMPTS, isOutsideServiceFailure } from '../../lib/jobs/job-errors';
import { queueUnusedUploadCleanup } from '../../lib/jobs/unused-upload-queue';
import { verifyUploadHandle } from '../../lib/signed-download';
import { StorageService } from '../../lib/storage.service';
import { runAcrossTenants, runWithTenant } from '../../lib/tenant-context';
import { hashToken } from '../../lib/token-hash';
import { FilesRouter } from '../../modules/files/trpc.router';
import { ImportsController } from '../../modules/imports/controller';
import { executeJob } from '../job-handlers';

/**
 * P4:DATA-3. The browser writes a file straight to storage, and only a later request stores its key in
 * the database. When that request never came (a closed tab, a failed import), nothing knew the file, so
 * it was kept for ever, even after its workspace was deleted.
 */

const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);
const HOUR_MS = 60 * 60 * 1000;

describe('files uploaded and then never used', () => {
  let tenantId: string;
  let userId: string;
  let auth: IAuthKeyPayload;
  let deleteFile: ReturnType<typeof vi.spyOn>;
  const keys: string[] = [];

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    auth = { tenant_id: tenantId, user_id: userId, name: 'Test User', session_id: `session-${userId}` };
    vi.spyOn(StorageService.prototype, 'generateWriteSasUrl').mockResolvedValue('https://storage.example.com/sas');
    deleteFile = vi.spyOn(StorageService.prototype, 'delete').mockResolvedValue(undefined);
    await db.insertInto('tenants').values({ id: tenantId, name: 'Unused Uploads Tenant' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `unused-${userId}@example.com`,
        password: 'password',
        first_name: 'Un',
        last_name: 'Used',
        role: 'owner',
        verified: true,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await db
      .insertInto('sessions')
      .values({ tenant_id: tenantId, user_id: userId, session_id: hashToken(auth.session_id), ip_address: '127.0.0.1' })
      .execute();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const key of keys.splice(0)) {
      await db
        .deleteFrom('background_jobs')
        .where(sql`payload->>'storage_key'`, '=', key)
        .execute();
    }
    await deleteWorkspace();
  });

  async function deleteWorkspace(): Promise<void> {
    for (const table of ['data_imports', 'files', 'sessions', 'authusers']) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  }

  /** Asks for an upload address the way a signed-in request does: limited to its own workspace. */
  async function askForImportAddress(): Promise<string> {
    const { uploadHandle } = await runWithTenant(tenantId, () =>
      new ImportsController().getUploadUrl(auth, { filename: 'contacts.csv', mimeType: 'text/csv' }),
    );
    const key = verifyUploadHandle(uploadHandle, tenantId);
    keys.push(key);
    return key;
  }

  async function askForFileAddress(): Promise<string> {
    const { uploadHandle } = await FilesRouter.createCaller({ auth } as any).getUploadUrl({ filename: 'photo.png' });
    const key = verifyUploadHandle(uploadHandle, tenantId);
    keys.push(key);
    return key;
  }

  const jobsFor = (key: string): Promise<any[]> =>
    db
      .selectFrom('background_jobs')
      .selectAll()
      .where(sql`payload->>'storage_key'`, '=', key)
      .execute();

  /** Runs the clean-up stored for `key`, with the access the worker gives a job without a workspace. */
  async function runCleanup(key: string): Promise<void> {
    const [job] = await jobsFor(key);
    expect(job, 'no clean-up was stored for this upload').toBeDefined();
    await runAcrossTenants(() => executeJob(job.payload, db, String(job.id)));
  }

  const addImport = (key: string, status: string): Promise<unknown> =>
    db
      .insertInto('data_imports')
      .values({
        tenant_id: tenantId,
        createdby_id: userId,
        updatedby_id: userId,
        file_name: 'contacts.csv',
        source: 'persons',
        status,
        source_file_key: key,
        processed_at: new Date(),
      })
      .execute();

  it('stores the clean-up before the address is given out, for a day later', async () => {
    const key = await askForImportAddress();
    const jobs = await jobsFor(key);
    expect(jobs).toHaveLength(1);
    // Without a workspace: a job that names one is deleted together with it.
    expect(jobs[0]).toMatchObject({ tenant_id: null, status: 'pending', max_attempts: OUTSIDE_SERVICE_MAX_ATTEMPTS });
    const hoursAhead = (new Date(jobs[0].run_at).getTime() - Date.now()) / HOUR_MS;
    expect(hoursAhead).toBeGreaterThan(23.9);
    expect(hoursAhead).toBeLessThanOrEqual(24);
  });

  it('deletes a contact file that no import names', async () => {
    const key = await askForImportAddress();
    await runCleanup(key);
    expect(deleteFile.mock.calls).toEqual([[key]]);
  });

  it.each(['pending', 'processing', 'completed', 'failed'])(
    'keeps the file of an import that is %s',
    async (status) => {
      const key = await askForImportAddress();
      await addImport(key, status);
      await runCleanup(key);
      expect(deleteFile).not.toHaveBeenCalled();
    },
  );

  it('deletes the file when the workspace was deleted in the meantime', async () => {
    const key = await askForImportAddress();
    await deleteWorkspace();
    await runCleanup(key);
    expect(deleteFile.mock.calls).toEqual([[key]]);
  });

  it('deletes any other uploaded file that was never registered', async () => {
    const key = await askForFileAddress();
    await runCleanup(key);
    expect(deleteFile.mock.calls).toEqual([[key]]);
  });

  it('keeps a registered file', async () => {
    const key = await askForFileAddress();
    await db
      .insertInto('files')
      .values({
        tenant_id: tenantId,
        filename: 'photo.png',
        mime_type: 'image/png',
        size_bytes: 10,
        storage_key: key,
        uploaded_by: userId,
      })
      .execute();
    await runCleanup(key);
    expect(deleteFile).not.toHaveBeenCalled();
  });

  it('deletes a receipt PDF that no receipt uses, and keeps the PDF of another receipt', async () => {
    const unused = `receipts/${tenantId}/unused.pdf`;
    const used = `receipts/${tenantId}/used.pdf`;
    keys.push(unused, used);
    await db
      .insertInto('files')
      .values({
        tenant_id: tenantId,
        filename: 'receipt.pdf',
        mime_type: 'application/pdf',
        size_bytes: 10,
        storage_key: used,
        uploaded_by: userId,
      })
      .execute();
    for (const key of [unused, used]) {
      await runWithTenant(tenantId, () => queueUnusedUploadCleanup(tenantId, key));
      await runCleanup(key);
    }
    expect(deleteFile.mock.calls).toEqual([[unused]]);
  });

  it('tries again when the storage service refuses', async () => {
    const key = await askForImportAddress();
    deleteFile.mockRejectedValue(new Error('storage unavailable'));
    const failure = await runCleanup(key).catch((err: unknown) => err);
    expect(isOutsideServiceFailure(failure)).toBe(true);
  });

  it('never deletes a key outside the uploads of the workspace it names', async () => {
    for (const storage_key of [
      `imports/source/${rand()}/a.csv`,
      `receipts/${rand()}/a.pdf`,
      `exports/${tenantId}/a.csv`,
    ]) {
      await executeJob({ type: 'delete-unused-upload', upload_tenant_id: tenantId, storage_key }, db);
    }
    expect(deleteFile).not.toHaveBeenCalled();
  });
});
