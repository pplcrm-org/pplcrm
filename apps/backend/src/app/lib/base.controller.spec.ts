import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BaseController } from './base.controller';
import { BaseRepository } from './base.repo';
import { UserActivityRepo } from './user-activity.repo';
import { TransactionalEmailService } from './mail/transactional-mail.service';

class MockRepo extends BaseRepository<'tags'> {
  constructor() {
    super('tags');
  }
}

class TestTagsController extends BaseController<'tags', MockRepo> {
  constructor(repo: MockRepo) {
    super(repo);
  }
}

describe('BaseController', () => {
  let repo: MockRepo;
  let controller: TestTagsController;

  beforeEach(() => {
    repo = new MockRepo();
    controller = new TestTagsController(repo);
    vi.restoreAllMocks();
  });

  // SECURITY-REVIEW.md 3.2 — the inline export must be bounded so a huge tenant can't OOM the backend.
  describe('exportCsv row cap', () => {
    it('bounds the fetch to one past the cap and returns a normal export under it', async () => {
      const getAllSpy = vi.spyOn(repo, 'getAll').mockResolvedValue([
        { id: '1', name: 'A' },
        { id: '2', name: 'B' },
      ] as any);

      const response = await controller.exportCsv({ tenant_id: 'tenant-1' } as any);

      expect(response.rowCount).toBe(2);
      // getAll is asked for at most MAX_INLINE_EXPORT_ROWS + 1 rows so oversized sets are detectable.
      expect(getAllSpy).toHaveBeenCalledWith({
        tenant_id: 'tenant-1',
        options: expect.objectContaining({ limit: 50001 }),
      });
    });

    it('refuses an export that exceeds the cap with PAYLOAD_TOO_LARGE', async () => {
      // One row past the cap — the assert fires before any CSV is built.
      vi.spyOn(repo, 'getAll').mockResolvedValue(Array.from({ length: 50001 }, () => ({})) as any);

      await expect(controller.exportCsv({ tenant_id: 'tenant-1' } as any)).rejects.toMatchObject({
        code: 'PAYLOAD_TOO_LARGE',
      });
    });
  });

  // The file is in the requester's browser when this returns, so an "export ready" email told them nothing.
  it('exportCsv sends no email', async () => {
    vi.spyOn(repo, 'getAll').mockResolvedValue([{ id: '1', name: 'A' }] as any);
    vi.spyOn(UserActivityRepo.prototype, 'log').mockResolvedValue(undefined as any);
    const sendMail = vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined);

    await controller.exportCsv(
      { tenant_id: 'tenant-1' } as any,
      { tenant_id: 'tenant-1', user_id: 'user-1', name: 'Alex' } as any,
    );

    expect(sendMail).not.toHaveBeenCalled();
  });
});
