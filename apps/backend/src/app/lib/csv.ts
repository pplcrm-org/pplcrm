import { escapeCsvCell } from '../../../../../libs/common/src';

// The cell rule (quoting and formula guard) is shared with files built in the browser.
export { escapeCsvCell };

export function rowsToCsv(rows: Array<Record<string, unknown>>, columns: string[]): string {
  if (!columns.length) return '';

  const header = columns.join(',');
  const data = rows.map((row) => columns.map((col) => escapeCsvCell(row[col])).join(','));
  return [header, ...data].join('\n');
}
