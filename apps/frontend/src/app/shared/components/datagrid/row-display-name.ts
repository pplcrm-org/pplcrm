import { isRecord } from './is-record';

/** What to call a row in a sentence, e.g. in the merge dialog. */
export function rowDisplayName(row: unknown): string {
  if (!isRecord(row)) return 'Unnamed Record';
  if (row['first_name'] !== undefined || row['last_name'] !== undefined) {
    const parts = [row['first_name'], row['last_name']].filter(Boolean);
    return parts.length ? parts.join(' ') : 'Unnamed Person';
  }
  if (row['street1'] !== undefined || row['street_num'] !== undefined) {
    const parts = [row['street_num'], row['street1'], row['apt'], row['city']].filter(Boolean);
    return parts.length ? parts.join(' ') : 'Unnamed Household';
  }
  if (row['name']) return String(row['name']);
  if (row['display_name']) return String(row['display_name']);
  if (row['id']) return `Record #${String(row['id'])}`;
  return 'Unnamed Record';
}
