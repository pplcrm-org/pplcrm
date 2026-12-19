import { csvFromCells } from '../../../../../libs/common/src';
import { saveBlob } from '../services/api/http-download';

/** Tells Excel the file is UTF-8. Without it, accented names open garbled. */
const UTF8_BYTE_ORDER_MARK = '\uFEFF';

/**
 * Build a CSV file in the browser and download it. The first row is the header. Every CSV built in
 * the frontend goes through here, so every cell gets the shared quoting and formula guard.
 */
export function downloadCsv(filename: string, rows: ReadonlyArray<readonly unknown[]>): void {
  saveBlob(new Blob([UTF8_BYTE_ORDER_MARK, csvFromCells(rows)], { type: 'text/csv;charset=utf-8' }), filename);
}
