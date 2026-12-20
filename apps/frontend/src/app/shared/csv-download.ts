import { csvFromCells, withByteOrderMark } from '../../../../../libs/common/src';
import { saveBlob } from '../services/api/http-download';

/**
 * Build a CSV file in the browser and download it. The first row is the header. Every CSV built in
 * the frontend goes through here, so every cell gets the shared quoting and formula guard.
 */
export function downloadCsv(filename: string, rows: ReadonlyArray<readonly unknown[]>): void {
  saveCsvText(filename, csvFromCells(rows));
}

/** Download CSV text the server built. Text that already has the byte-order mark does not get a second one. */
export function saveCsvText(filename: string, csv: string): void {
  saveBlob(new Blob([withByteOrderMark(csv)], { type: 'text/csv;charset=utf-8' }), filename);
}
