import { vi, describe, it, expect, beforeEach } from 'vitest';
import { ExportsRouter } from './trpc.router';
import { ExportsController } from './controller';
import { BaseRepository } from '../../lib/base.repo';

function mockAuthDb() {
  const mockQB: any = {
    select: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    executeTakeFirst: vi.fn().mockResolvedValue({ role: 'owner', verified: true }),
  };
  vi.spyOn(BaseRepository, 'dbInstance', 'get').mockReturnValue({
    selectFrom: vi.fn().mockReturnValue(mockQB),
  } as any);
}

const AUTH = { tenant_id: '1', user_id: '1', session_id: 's1' };

function makeExportRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: '1',
    entity: 'persons',
    file_name: 'persons-export.csv',
    status: 'pending' as const,
    row_count: null,
    error: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    downloadable: false,
    ownedByOther: false,
    createdBy: null,
    ...overrides,
  };
}

describe('ExportsRouter', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockAuthDb();
  });

  it('rejects queue for an unsupported entity', async () => {
    const caller = ExportsRouter.createCaller({ auth: AUTH } as any);
    const spy = vi.spyOn(ExportsController.prototype, 'queueExport').mockResolvedValue(makeExportRecord() as any);
    await expect(caller.queue({ entity: 'not-a-real-entity' as any, options: {} })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    expect(spy).not.toHaveBeenCalled();
  });
});
