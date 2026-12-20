import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { StorageService } from '../../../lib/storage.service';
import { ImportsRepo } from '../repositories/imports.repo';
import importsDownloadRoute from './imports-download.route';
import { trackRequestScope } from '../../../lib/request-scope';

vi.mock('../../../lib/rest-auth', () => ({
  authenticateRest: vi.fn(async () => ({ ok: true, auth: { tenant_id: '1', user_id: '2', role: 'owner' } })),
}));

const BYTE_ORDER_MARK = [0xef, 0xbb, 0xbf];

describe('imports download route', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    app = Fastify();
    trackRequestScope(app);
    await app.register(importsDownloadRoute, { prefix: '/api/imports' });
    vi.spyOn(ImportsRepo.prototype, 'getOneWithStats').mockResolvedValue({
      id: '7',
      createdby_id: '2',
      file_name: 'contacts.csv',
      source_file_key: 'imports/source/1/a.csv',
      skip_reasons: [{ row: 3, email: 'zoë@example.com', reason: 'Duplicate email' }],
    } as never);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await app.close();
  });

  it('marks the skipped-rows file as UTF-8, so Excel shows accented letters', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/imports/download/7/skipped' });

    expect(res.statusCode).toBe(200);
    expect([...res.rawPayload.subarray(0, 3)]).toEqual(BYTE_ORDER_MARK);
    expect(res.rawPayload.subarray(3).toString('utf8')).toBe('row,email,reason\n3,zoë@example.com,Duplicate email');
  });

  it('does not show database wording kept by an older import', async () => {
    const row = 'Row 3 was not imported: its batch failed and was rolled back';
    vi.mocked(ImportsRepo.prototype.getOneWithStats).mockResolvedValue({
      id: '7',
      createdby_id: '2',
      file_name: 'contacts.csv',
      skip_reasons: [{ row: 3, reason: `${row} (violates unique constraint "uq_persons_email")` }],
    } as never);
    const res = await app.inject({ method: 'GET', url: '/api/imports/download/7/skipped' });
    expect(res.payload).toContain(row);
    expect(res.payload).not.toContain('uq_persons_email');
  });

  it('returns the original upload byte for byte', async () => {
    const original = Buffer.from('name\nZoë\n', 'utf8');
    vi.spyOn(StorageService.prototype, 'download').mockResolvedValue(original as never);

    const res = await app.inject({ method: 'GET', url: '/api/imports/download/7/source' });

    expect(res.rawPayload.equals(original)).toBe(true);
  });
});
