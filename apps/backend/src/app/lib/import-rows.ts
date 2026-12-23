/**
 * Shared row-shape helpers for the streamed CSV import pipeline: the flat row
 * object the per-entity processors consume, and chunking of a lazy row source.
 *
 * (This file was `ndjson.ts` until 2026-08-05, when the readers for the legacy
 * pre-mapped payload blobs were deleted with the rest of the legacy import
 * path; only these format-agnostic helpers remained, so the file was renamed.)
 */

/** One import row: a flat object of string cell values keyed by column name. */
export type StoredImportRow = Record<string, string>;

/** Rows per downstream processing chunk — matches the historical slice size in every processImportRows. */
export const IMPORT_CHUNK_SIZE = 100;

/**
 * Narrow one parsed row value to the flat row shape. Non-object values mean a
 * corrupt row and throw; non-string cell values are dropped, which is how the
 * downstream sanitizers treat them anyway.
 */
export function toStoredImportRow(value: unknown): StoredImportRow {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Import payload row is not a JSON object');
  }
  const row: StoredImportRow = {};
  for (const [key, cell] of Object.entries(value)) {
    if (typeof cell === 'string') row[key] = cell;
  }
  return row;
}

/** Which data row of the uploaded file each streamed row came from. Not a key on the row: those are its columns. */
const fileRowNumbers = new WeakMap<StoredImportRow, number>();

/** Record the 1-based data row of the uploaded file that `row` came from. */
export function rememberFileRow(row: StoredImportRow, fileRow: number): void {
  fileRowNumbers.set(row, fileRow);
}

/**
 * The 1-based data row of the uploaded file `row` came from, for messages that name a row. It is
 * larger than the row's position in the stream when invalid rows were left out before it.
 * `position` is the answer for rows from a source that records no file row.
 */
export function fileRowOf(row: StoredImportRow, position: number): number {
  return fileRowNumbers.get(row) ?? position;
}

/**
 * Batch any (a)sync row source into arrays of at most `size`, yielding each
 * batch as soon as it fills so the source is never fully materialized.
 */
export async function* chunkRows<T>(
  source: Iterable<T> | AsyncIterable<T>,
  size: number,
): AsyncGenerator<T[], void, undefined> {
  let chunk: T[] = [];
  for await (const item of source) {
    chunk.push(item);
    if (chunk.length >= size) {
      yield chunk;
      chunk = [];
    }
  }
  if (chunk.length > 0) yield chunk;
}
