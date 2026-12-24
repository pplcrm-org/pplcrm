/** The first characters that make a spreadsheet read a cell as a formula, or hide one from a reader. */
const FORMULA_START = String.raw`[=+\-@\t\r]`;
const STARTS_AS_FORMULA = new RegExp(`^${FORMULA_START}`);
const HAS_FORMULA_GUARD = new RegExp(`^'(?=${FORMULA_START})`);

/**
 * Escape a single value for one CSV cell.
 *
 * 1. Quoting: a value that contains a comma, quote or line break is wrapped in double quotes, with
 *    embedded quotes doubled (RFC 4180).
 * 2. Formula guard: a *string* that starts with `=`, `+`, `-`, `@`, a tab or a carriage return gets a
 *    leading apostrophe, so a spreadsheet shows it as text instead of running it as a formula. Names
 *    and notes can come from public forms, so this applies to every text cell. It therefore also
 *    applies to text such as "+1 416 555 0100" and "-5".
 *
 * Numbers, booleans, bigints and dates are written as they are, so the number -5 stays -5.
 *
 * Files built in the browser and files built on the server both use this function.
 */
export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);

  const str = typeof value === 'object' ? JSON.stringify(value) : String(value);
  const guarded = STARTS_AS_FORMULA.test(str) ? `'${str}` : str;

  return /[",\n\r]/.test(guarded) ? '"' + guarded.replace(/"/g, '""') + '"' : guarded;
}

/**
 * Take off the apostrophe that `escapeCsvCell` puts before text that starts like a formula, so that a
 * file made by an export can be imported again. An apostrophe before any other character is the
 * person's own text ("'t Hooft") and stays.
 */
export function withoutFormulaGuard(text: string): string {
  return text.replace(HAS_FORMULA_GUARD, '');
}

const UTF8_BYTE_ORDER_MARK = '\uFEFF';

/**
 * Put the UTF-8 byte-order mark at the start of a CSV file, once. Excel reads a CSV without it in an
 * older encoding, so accented names come out wrong.
 *
 * Call it where the file is made: when the browser saves it, when the server streams it to storage,
 * or when a route sends it. CSV text that only travels between the server and the app has no mark.
 */
export function withByteOrderMark(csv: string): string {
  return UTF8_BYTE_ORDER_MARK + withoutByteOrderMark(csv);
}

/** Remove a leading byte-order mark, so it does not become part of the first column's name. */
export function withoutByteOrderMark(text: string): string {
  return text.startsWith(UTF8_BYTE_ORDER_MARK) ? text.slice(UTF8_BYTE_ORDER_MARK.length) : text;
}

/**
 * The text of a CSV file, or of one cell of it. Read as UTF-8, and as Windows-1252 when the bytes are
 * not valid UTF-8: Excel's plain "CSV (Comma delimited)" choice writes that. The import page and the
 * import job both use this function, so that what the page shows is what the job stores.
 *
 * Pass `cutOff` for the first part of a file, which can end in the middle of a character.
 */
export function decodeCsvBytes(bytes: Uint8Array, options: { cutOff?: boolean } = {}): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes, {
      stream: options.cutOff ?? false,
    });
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** Build CSV text from rows of cells. Include the header as the first row. */
export function csvFromCells(rows: ReadonlyArray<readonly unknown[]>): string {
  return rows.map((row) => row.map(escapeCsvCell).join(',')).join('\n');
}
