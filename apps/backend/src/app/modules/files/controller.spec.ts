import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { IAuthKeyPayload } from '@common';
import { FilesController } from './controller';
import { BaseRepository } from '../../lib/base.repo';
import { BadRequestError, PreconditionFailedError } from '../../errors/app-errors';
import { signUploadHandle } from '../../lib/signed-download';

vi.mock('../../lib/storage.service', () => {
  class StorageService {
    public async upload(): Promise<void> {
      return undefined;
    }
    public async uploadStream(): Promise<void> {
      return undefined;
    }
    public async generateWriteSasUrl(): Promise<string> {
      return 'https://mock-storage.example.com/sas-upload-url';
    }
    public async download(): Promise<Buffer> {
      return Buffer.from('');
    }
    public async delete(): Promise<void> {
      return undefined;
    }
    public async getSizeBytes(): Promise<number | null> {
      return 100;
    }
  }
  return { StorageService };
});

import { StorageService } from '../../lib/storage.service';

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

describe('FilesController', () => {
  const controller = new FilesController();
  const db = (BaseRepository as any)._db;
  let tenantId: string;
  let userId: string;
  let auth: IAuthKeyPayload;

  beforeEach(async () => {
    vi.restoreAllMocks();
    tenantId = rand();
    userId = rand();
    auth = { tenant_id: tenantId, user_id: userId, name: 'Test User', session_id: 'test-session' };

    await db.insertInto('tenants').values({ id: tenantId, name: 'Files Test Tenant' }).execute();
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
  });

  /** Mint the handle getUploadUrl would have returned for this key. */
  const handleFor = (key: string): string => signUploadHandle(key, tenantId);

  /** Stub the size storage reports back for the next registerFile call(s). */
  const stubSize = (...sizes: number[]): void => {
    const spy = vi.spyOn(StorageService.prototype, 'getSizeBytes');
    for (const size of sizes) spy.mockResolvedValueOnce(size);
  };

  afterEach(async () => {
    await db.deleteFrom('user_activity').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('files').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('registers a newly uploaded file', async () => {
    const file = await controller.registerFile(
      {
        filename: 'report.pdf',
        mimeType: 'application/pdf',
        uploadHandle: handleFor(`uploads/${tenantId}/report.pdf`),
        sha256Hex: 'abc123',
      },
      auth,
    );

    expect(file).toBeDefined();
    expect(file.filename).toBe('report.pdf');
    expect(file.storage_key).toBe(`uploads/${tenantId}/report.pdf`);
    expect(file.uploaded_by).toBe(userId);
  });

  it('returns the existing record and deletes the duplicate blob when sha256 matches an existing file', async () => {
    const deleteSpy = vi.spyOn(StorageService.prototype, 'delete').mockResolvedValue(undefined);

    const first = await controller.registerFile(
      {
        filename: 'first.pdf',
        uploadHandle: handleFor(`uploads/${tenantId}/first.pdf`),
        sha256Hex: 'duplicate-hash',
      },
      auth,
    );

    const second = await controller.registerFile(
      {
        filename: 'second-copy.pdf',
        uploadHandle: handleFor(`uploads/${tenantId}/second-copy.pdf`),
        sha256Hex: 'duplicate-hash',
      },
      auth,
    );

    expect(second.id).toBe(first.id);
    expect(deleteSpy).toHaveBeenCalledWith(`uploads/${tenantId}/second-copy.pdf`);

    const allFilesForHash = await db
      .selectFrom('files')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('sha256_hex', '=', 'duplicate-hash')
      .execute();
    expect(allFilesForHash).toHaveLength(1);
  });

  it('lists files with the uploader name attached', async () => {
    await controller.registerFile({ filename: 'a.csv', uploadHandle: handleFor(`uploads/${tenantId}/a.csv`) }, auth);
    await controller.registerFile({ filename: 'b.csv', uploadHandle: handleFor(`uploads/${tenantId}/b.csv`) }, auth);

    const result = await controller.getAllFiles(auth, {});
    expect(result.count).toBe(2);
    expect(result.rows.every((r: any) => r.createdBy?.name === 'Test User')).toBe(true);
  });

  it('returns false when deleting a file that does not exist', async () => {
    const deleted = await controller.delete(tenantId, '999999999', userId);
    expect(deleted).toBe(false);
  });

  it('deletes a file from the database and removes its blob from storage', async () => {
    const deleteSpy = vi.spyOn(StorageService.prototype, 'delete').mockResolvedValue(undefined);
    const file = await controller.registerFile(
      { filename: 'to-delete.pdf', uploadHandle: handleFor(`uploads/${tenantId}/to-delete.pdf`) },
      auth,
    );

    const deleted = await controller.delete(tenantId, String(file.id), userId);

    expect(deleted).toBe(true);
    expect(deleteSpy).toHaveBeenCalledWith(`uploads/${tenantId}/to-delete.pdf`);

    const row = await db.selectFrom('files').selectAll().where('id', '=', file.id).executeTakeFirst();
    expect(row).toBeUndefined();
  });

  it('deletes multiple files and reports true if at least one succeeded', async () => {
    vi.spyOn(StorageService.prototype, 'delete').mockResolvedValue(undefined);
    const fileA = await controller.registerFile(
      { filename: 'a.pdf', uploadHandle: handleFor(`uploads/${tenantId}/a.pdf`) },
      auth,
    );
    const fileB = await controller.registerFile(
      { filename: 'b.pdf', uploadHandle: handleFor(`uploads/${tenantId}/b.pdf`) },
      auth,
    );

    const result = await controller.deleteMany(tenantId, [String(fileA.id), String(fileB.id), '999999999'], userId);

    expect(result).toBe(true);
    const remaining = await db.selectFrom('files').selectAll().where('tenant_id', '=', tenantId).execute();
    expect(remaining).toHaveLength(0);
  });

  it('reports false from deleteMany when none of the ids exist', async () => {
    const result = await controller.deleteMany(tenantId, ['111111111', '222222222'], userId);
    expect(result).toBe(false);
  });

  it('links a file to an entity and filters getAllFiles by it', async () => {
    await controller.registerFile(
      {
        filename: 'linked.pdf',
        uploadHandle: handleFor(`uploads/${tenantId}/linked.pdf`),
        entityType: 'newsletter',
        entityId: '123',
      },
      auth,
    );
    await controller.registerFile(
      { filename: 'unlinked.pdf', uploadHandle: handleFor(`uploads/${tenantId}/unlinked.pdf`) },
      auth,
    );

    const scoped = await controller.getAllFiles(auth, { entityType: 'newsletter', entityId: '123' });
    expect(scoped.count).toBe(1);
    expect(scoped.rows[0]?.filename).toBe('linked.pdf');

    const all = await controller.getAllFiles(auth, {});
    expect(all.count).toBe(2);
  });

  // accounts-public-2: the workspace's existing row was returned and the requested record was forgotten,
  // so the second newsletter had no attachment and was sent without it.
  it('attaches a file the workspace already has to every newsletter it is uploaded to', async () => {
    const deleteSpy = vi.spyOn(StorageService.prototype, 'delete').mockResolvedValue(undefined);
    let upload = 0;
    const attach = (entity?: { entityType: string; entityId: string }) =>
      controller.registerFile(
        {
          filename: 'flyer.pdf',
          uploadHandle: handleFor(`uploads/${tenantId}/flyer-${upload++}.pdf`),
          sha256Hex: 'flyer-hash',
          ...entity,
        },
        auth,
      );
    const newsletter = (entityId: string) => ({ entityType: 'newsletter', entityId });
    const attachedTo = async (entityId: string): Promise<string[]> =>
      (await controller.getAllFiles(auth, newsletter(entityId))).rows.map((row) => String(row.id));

    const loose = await attach();
    const first = await attach(newsletter('123'));
    const second = await attach(newsletter('456'));

    expect(new Set([loose.id, first.id, second.id]).size).toBe(3);
    expect(await attachedTo('123')).toEqual([String(first.id)]);
    expect(await attachedTo('456')).toEqual([String(second.id)]);
    // Each row keeps its own stored copy, so removing one attachment cannot remove the other's file.
    expect(second.storage_key).toBe(`uploads/${tenantId}/flyer-2.pdf`);
    expect(deleteSpy).not.toHaveBeenCalled();

    // The same file on the same newsletter is still recognised as a repeat.
    const repeat = await attach(newsletter('456'));
    expect(repeat.id).toBe(second.id);
    expect(await attachedTo('456')).toEqual([String(second.id)]);
    expect(deleteSpy).toHaveBeenCalledExactlyOnceWith(`uploads/${tenantId}/flyer-3.pdf`);
  });

  it('refuses an upload that would exceed the plan storage quota and cleans up the blob', async () => {
    const deleteSpy = vi.spyOn(StorageService.prototype, 'delete').mockResolvedValue(undefined);
    const GB = 1024 * 1024 * 1024;
    stubSize(2 * GB);

    // The default (Free) plan quota is 1 GB — a 2 GB upload blows past it.
    await expect(
      controller.registerFile(
        {
          filename: 'huge.zip',
          uploadHandle: handleFor(`uploads/${tenantId}/huge.zip`),
          sha256Hex: 'huge-hash',
        },
        auth,
      ),
    ).rejects.toThrow(/plan’s storage limit/);

    // The rejected blob is deleted from storage, and nothing is recorded.
    expect(deleteSpy).toHaveBeenCalledWith(`uploads/${tenantId}/huge.zip`);
    const rows = await db.selectFrom('files').selectAll().where('tenant_id', '=', tenantId).execute();
    expect(rows).toHaveLength(0);
  });

  // SECURITY REGRESSION (H2) — the quota used to trust a client-declared `sizeBytes`, and
  // the check was wrapped in `if (sizeBytes > 0)`, so declaring 0 skipped it entirely.
  // Size now comes from the blob itself, which the client cannot influence.
  it('enforces the quota from the blob size in storage, not a client-declared size', async () => {
    const deleteSpy = vi.spyOn(StorageService.prototype, 'delete').mockResolvedValue(undefined);
    const GB = 1024 * 1024 * 1024;
    // Storage reports the truth: 2 GB against a 1 GB Free-plan quota.
    stubSize(2 * GB);

    await expect(
      controller.registerFile(
        // No size is accepted from the caller at all — this is the whole payload.
        { filename: 'sneaky.zip', uploadHandle: handleFor(`uploads/${tenantId}/sneaky.zip`) },
        auth,
      ),
    ).rejects.toThrow(/plan’s storage limit/);

    expect(deleteSpy).toHaveBeenCalledWith(`uploads/${tenantId}/sneaky.zip`);
    const rows = await db.selectFrom('files').selectAll().where('tenant_id', '=', tenantId).execute();
    expect(rows).toHaveLength(0);
  });

  it('records the size storage reports, so usage accounting cannot be understated', async () => {
    stubSize(4096);
    const file = await controller.registerFile(
      { filename: 'real.pdf', uploadHandle: handleFor(`uploads/${tenantId}/real.pdf`) },
      auth,
    );

    expect(Number(file.size_bytes)).toBe(4096);
  });

  describe('a file that is not in storage', () => {
    const register = (name: string) =>
      controller.registerFile({ filename: name, uploadHandle: handleFor(`uploads/${tenantId}/${name}`) }, auth);
    const storedNames = async (): Promise<string[]> =>
      (await db.selectFrom('files').select('filename').where('tenant_id', '=', tenantId).execute()).map(
        (row: { filename: string }) => row.filename,
      );

    it('is refused until it has been uploaded', async () => {
      const size = vi.spyOn(StorageService.prototype, 'getSizeBytes').mockResolvedValueOnce(null);
      const refusal = register('late.pdf');
      await expect(refusal).rejects.toBeInstanceOf(BadRequestError);
      await expect(refusal).rejects.toThrow('We couldn’t find the uploaded file. Upload it again.');
      expect(await storedNames()).toEqual([]);

      size.mockResolvedValueOnce(4096);
      expect(Number((await register('late.pdf')).size_bytes)).toBe(4096);
    });

    it('is not added when storage does not answer', async () => {
      vi.spyOn(StorageService.prototype, 'getSizeBytes').mockRejectedValueOnce(new Error('File storage is down'));
      const refusal = register('unknown.pdf');
      await expect(refusal).rejects.toBeInstanceOf(PreconditionFailedError);
      await expect(refusal).rejects.toThrow(/Try again in a minute/);
      expect(await storedNames()).toEqual([]);
    });

    it('is not the same as an empty file, which is added with its size of 0', async () => {
      stubSize(0);
      expect(String((await register('empty.txt')).size_bytes)).toBe('0');
    });
  });

  it('accepts files up to the last byte of the storage limit, counting only this workspace', async () => {
    const deleteSpy = vi.spyOn(StorageService.prototype, 'delete').mockResolvedValue(undefined);
    const GB = 1024 * 1024 * 1024;
    const otherTenantId = rand();
    await db.insertInto('tenants').values({ id: otherTenantId, name: 'Other Files Tenant' }).execute();
    await db
      .insertInto('files')
      .values({ tenant_id: otherTenantId, filename: 'theirs.zip', storage_key: 'uploads/theirs', size_bytes: GB })
      .execute();
    try {
      stubSize(GB - 10, 10, 1);
      const register = (name: string) =>
        controller.registerFile({ filename: name, uploadHandle: handleFor(`uploads/${tenantId}/${name}`) }, auth);
      await register('most.zip');
      await register('rest.zip');
      await expect(register('one-byte.zip')).rejects.toThrow(/plan’s storage limit/);
      expect(deleteSpy).toHaveBeenCalledExactlyOnceWith(`uploads/${tenantId}/one-byte.zip`);
    } finally {
      await db.deleteFrom('files').where('tenant_id', '=', otherTenantId).execute();
      await db.deleteFrom('tenants').where('id', '=', otherTenantId).execute();
    }
  });

  // SECURITY REGRESSION (C1) — registerFile used to take `storageKey` straight from the
  // client. Because the download/delete routes scope the DB *row* by tenant but then
  // dereference whatever key that row carries, a forged key was a cross-tenant blob read
  // and delete. The key is now re-derived from a signed, tenant-bound handle.
  describe('upload handle (cross-tenant blob access)', () => {
    it('refuses a handle minted for another tenant', async () => {
      const otherTenantId = rand();
      const foreignHandle = signUploadHandle(`exports/${otherTenantId}/secrets.csv`, otherTenantId);

      await expect(
        controller.registerFile({ filename: 'secrets.csv', uploadHandle: foreignHandle }, auth),
      ).rejects.toThrow(/upload handle/i);

      const rows = await db.selectFrom('files').selectAll().where('tenant_id', '=', tenantId).execute();
      expect(rows).toHaveLength(0);
    });

    it('refuses a forged handle that was never signed', async () => {
      await expect(
        controller.registerFile({ filename: 'secrets.csv', uploadHandle: `exports/${rand()}/secrets.csv` }, auth),
      ).rejects.toThrow(/upload handle/i);
    });

    it('stores the key from the handle, ignoring any filename the client sends', async () => {
      const key = `uploads/${tenantId}/abc_real.pdf`;
      const file = await controller.registerFile(
        { filename: '../../../etc/passwd', uploadHandle: handleFor(key) },
        auth,
      );

      expect(file.storage_key).toBe(key);
      // Traversal is reduced to a single safe path component before it is stored.
      expect(file.filename).toBe('passwd');
    });
  });

  it('summarizes storage usage with quota and largest files, labeling entity-linked files', async () => {
    const campaignRow = await db
      .insertInto('campaigns')
      .values({
        tenant_id: tenantId,
        admin_id: userId,
        name: 'Office',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const newsletter = await db
      .insertInto('newsletters')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignRow.id,
        name: 'Spring gala follow-up',
        subject: 'Spring gala follow-up',
        status: 'draft',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();

    stubSize(5000, 10);
    await controller.registerFile(
      {
        filename: 'gala-photos.zip',
        uploadHandle: handleFor(`uploads/${tenantId}/gala-photos.zip`),
        entityType: 'newsletter',
        entityId: String(newsletter.id),
      },
      auth,
    );
    await controller.registerFile(
      { filename: 'small.txt', uploadHandle: handleFor(`uploads/${tenantId}/small.txt`) },
      auth,
    );

    await db
      .insertInto('files')
      .values({ tenant_id: tenantId, filename: 'no-size.txt', storage_key: `uploads/${tenantId}/no-size.txt` })
      .execute();

    const summary = await controller.getUsageSummary(auth);
    expect(summary.usedBytes).toBe(5010);
    expect(summary.quotaBytes).toBeGreaterThan(0);
    // A file with no recorded size comes last, not first.
    expect(summary.largestFiles.map((f) => f.filename)).toEqual(['gala-photos.zip', 'small.txt', 'no-size.txt']);
    expect(summary.largestFiles[0]?.attachedToLabel).toBe('"Spring gala follow-up" newsletter');

    await db.deleteFrom('newsletters').where('id', '=', newsletter.id).execute();
    await db.deleteFrom('campaigns').where('id', '=', campaignRow.id).execute();
  });
});
