import { vi, describe, it, expect, beforeEach } from 'vitest';
import { FilesRouter } from './trpc.router';
import { FilesController } from './controller';
import { BaseRepository } from '../../lib/base.repo';
import { signUploadHandle, verifyUploadHandle } from '../../lib/signed-download';

function mockAuthDb() {
  const mockQB: any = {
    select: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    executeTakeFirst: vi.fn().mockResolvedValue({ role: 'owner', verified: true }),
  };
  vi.spyOn(BaseRepository, 'dbInstance', 'get').mockReturnValue({
    selectFrom: vi.fn().mockReturnValue(mockQB),
    // An upload address is given out together with a stored clean-up job.
    insertInto: vi.fn(() => ({ values: vi.fn(() => ({ execute: vi.fn().mockResolvedValue([]) })) })),
  } as any);
}

const AUTH = { tenant_id: '10', user_id: '20', session_id: 's1' };

describe('FilesRouter', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockAuthDb();
  });

  it('generates a unique storage key scoped to the tenant and returns the upload URL', async () => {
    const spy = vi
      .spyOn(FilesController.prototype, 'generateUploadSasUrl')
      .mockResolvedValue('https://mock-storage.example.com/sas-url');

    const caller = FilesRouter.createCaller({ auth: AUTH } as any);
    const result = await caller.getUploadUrl({ filename: 'report.pdf', mimeType: 'application/pdf' });

    expect(result.uploadUrl).toBe('https://mock-storage.example.com/sas-url');
    // The SAS is minted for a tenant-prefixed key...
    const signedKey = spy.mock.calls[0]?.[0] as string;
    expect(signedKey).toMatch(new RegExp(`^uploads/${AUTH.tenant_id}/.+_report\\.pdf$`));
    // ...but the key itself is never handed to the client — only a signed handle is.
    expect(result).not.toHaveProperty('storageKey');
    expect(verifyUploadHandle(result.uploadHandle, AUTH.tenant_id)).toBe(signedKey);
  });

  // SECURITY REGRESSION (C1) — a filename is interpolated into the storage key, so path
  // traversal in it would escape the tenant prefix that scopes the key.
  it('strips path traversal from the filename before it reaches the storage key', async () => {
    const spy = vi
      .spyOn(FilesController.prototype, 'generateUploadSasUrl')
      .mockResolvedValue('https://mock-storage.example.com/sas-url');

    const caller = FilesRouter.createCaller({ auth: AUTH } as any);
    await caller.getUploadUrl({ filename: '../../../../etc/passwd', mimeType: null });

    const signedKey = spy.mock.calls[0]?.[0] as string;
    expect(signedKey).toMatch(new RegExp(`^uploads/${AUTH.tenant_id}/[^/]+$`));
    expect(signedKey).not.toContain('..');
  });

  it('rejects registerFile when the upload handle is missing', async () => {
    const caller = FilesRouter.createCaller({ auth: AUTH } as any);
    const spy = vi.spyOn(FilesController.prototype, 'registerFile').mockResolvedValue({} as any);
    await expect(caller.registerFile({ filename: 'report.pdf' } as any)).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    expect(spy).not.toHaveBeenCalled();
  });

  // SECURITY REGRESSION (C1/H2) — the schema must not carry a client-chosen blob key or
  // a self-reported size; both were the exploit surface. Unknown keys are stripped by Zod,
  // so assert on what actually reaches the controller.
  it('ignores a client-supplied storageKey or sizeBytes on registerFile', async () => {
    const spy = vi.spyOn(FilesController.prototype, 'registerFile').mockResolvedValue({ id: '1' } as any);

    const caller = FilesRouter.createCaller({ auth: AUTH } as any);
    await caller.registerFile({
      filename: 'report.pdf',
      uploadHandle: signUploadHandle('uploads/10/xyz_report.pdf', '10'),
      storageKey: 'exports/99/victim.csv',
      sizeBytes: 0,
    } as any);

    const forwarded = spy.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(forwarded).not.toHaveProperty('storageKey');
    expect(forwarded).not.toHaveProperty('sizeBytes');
  });

  it('rejects deleteMany with an empty array of ids', async () => {
    const caller = FilesRouter.createCaller({ auth: AUTH } as any);
    const spy = vi.spyOn(FilesController.prototype, 'deleteMany').mockResolvedValue(true as any);
    await expect(caller.deleteMany([])).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(spy).not.toHaveBeenCalled();
  });
});
