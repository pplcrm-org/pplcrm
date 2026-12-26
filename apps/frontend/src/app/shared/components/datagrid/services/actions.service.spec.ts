import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_DATA_GRID_CONFIG } from '../datagrid.tokens';
import { DataGridActionsService } from './actions.service';

const { downloadCsv } = vi.hoisted(() => ({ downloadCsv: vi.fn() }));
vi.mock('../../../csv-download', () => ({ downloadCsv }));

describe('DataGridActionsService.doExportCsv — displayed rows', () => {
  const alertSvc = { showInfo: vi.fn(), showSuccess: vi.fn(), showError: vi.fn() };
  const dialogs = { choose: vi.fn() };

  const run = (rows: unknown[][], counts = { displayedCount: 1, totalCount: 1 }): Promise<void> =>
    new DataGridActionsService().doExportCsv({
      dialogs: dialogs as never,
      alertSvc: alertSvc as never,
      config: DEFAULT_DATA_GRID_CONFIG,
      getTableForExport: () => ({ columns: ['name', 'tags'], rows }),
      ...counts,
    });

  beforeEach(() => vi.clearAllMocks());

  it('writes the given columns as the header and lists as their names', async () => {
    await run([
      ['Jane', ['Donor', 'Host']],
      [
        '12 Elm St',
        [
          { id: '1', name: 'Ann' },
          { id: '2', name: 'Bo' },
        ],
      ],
    ]);
    expect(downloadCsv).toHaveBeenCalledWith('grid-export.csv', [
      ['name', 'tags'],
      ['Jane', 'Donor, Host'],
      ['12 Elm St', 'Ann, Bo'],
    ]);
  });

  it('downloads nothing when there are no rows', async () => {
    await run([]);
    expect(downloadCsv).not.toHaveBeenCalled();
    expect(alertSvc.showInfo).toHaveBeenCalledWith('No rows to export.');
  });

  it('downloads nothing when the question is dismissed', async () => {
    dialogs.choose.mockResolvedValue(null);
    await run([['Jane', []]], { displayedCount: 1, totalCount: 9 });
    expect(downloadCsv).not.toHaveBeenCalled();
  });

  it('says the export failed when the file cannot be built', async () => {
    downloadCsv.mockImplementationOnce(() => {
      throw new Error('no blob');
    });
    await run([['Jane', []]]);
    expect(alertSvc.showError).toHaveBeenCalledWith('We couldn’t export these records. Try again.');
  });
});
