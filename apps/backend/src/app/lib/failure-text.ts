import { isAppErrorLike } from '../errors/to-trpc-errors';
import { STATEMENT_TIMEOUT_MESSAGE, errorMessageOf, isStatementTimeout } from './statement-timeout';

/**
 * What a person reads when an import, an export or a request failed on our side.
 *
 * A database error names tables, columns and sometimes the values being saved, so its text goes to
 * the server log only. For imports and exports the text is also kept on the row and shown later, so
 * the same allowlist is applied when it is written and when it is read: rows written before this
 * existed still hold database wording.
 */

export const IMPORT_FAILED_MESSAGE =
  'The import could not be finished because of a problem on our side. Please try again.';
export const IMPORT_ROWS_FAILED_MESSAGE =
  'Some rows could not be saved because of a problem on our side. Import only those rows again.';
export const IMPORT_STOPPED_MESSAGE =
  'The import stopped unexpectedly and could not be finished. Please try importing again.';
export const IMPORT_UNREADABLE_MESSAGE =
  'This file could not be read as a CSV. Re-export it as CSV (UTF-8) and try again.';
export const EXPORT_FAILED_MESSAGE =
  'This export could not be finished because of a problem on our side. Please try again.';
export const EXPORT_TIMED_OUT_MESSAGE = 'Export processing timed out';

/** Between the distinct messages of one import. The over-limit message contains it too. */
const IMPORT_MESSAGE_JOINER = '; ';

const IMPORT_MESSAGES: ReadonlySet<string> = new Set([
  IMPORT_FAILED_MESSAGE,
  IMPORT_ROWS_FAILED_MESSAGE,
  IMPORT_STOPPED_MESSAGE,
  IMPORT_UNREADABLE_MESSAGE,
  STATEMENT_TIMEOUT_MESSAGE,
]);
/** `overCapMessage` in import.handlers.ts. */
const IMPORT_OVER_LIMIT = /^This file has [\d,]+ data rows; imports [^\n]* limited to [\d,]+ rows per file\. [^\n]*$/;
/** `exportFilterProblem` in export-filters.ts. */
const EXPORT_FILTER_PROBLEM = /^This export cannot apply these filters: [^\n]* Remove them and try again\.$/;
const ROLLED_BACK_REASON = /^(Row \d+ was not imported: its batch failed and was rolled back) \(([\s\S]*)\)$/;

function isImportMessage(text: string): boolean {
  return (
    IMPORT_OVER_LIMIT.test(text) || text.split(IMPORT_MESSAGE_JOINER).every((message) => IMPORT_MESSAGES.has(message))
  );
}

/** The failure text of an import, or of some of its rows when `fallback` says so. */
export function importFailureText(text: string, fallback = IMPORT_FAILED_MESSAGE): string {
  return isImportMessage(text) ? text : fallback;
}

/** Why a batch of rows was not saved. */
export function importRowsFailureText(err: unknown): string {
  return importFailureText(errorMessageOf(err), IMPORT_ROWS_FAILED_MESSAGE);
}

/** A stored reason for one skipped row. Only the rolled-back kind can quote an error. */
export function importSkipReasonText(reason: string): string {
  return reason.replace(
    ROLLED_BACK_REASON,
    (_all, row: string, message: string) => `${row} (${importFailureText(message, IMPORT_ROWS_FAILED_MESSAGE)})`,
  );
}

export function exportFailureText(text: string): string {
  const known = text === STATEMENT_TIMEOUT_MESSAGE || text === EXPORT_TIMED_OUT_MESSAGE;
  return known || EXPORT_FILTER_PROBLEM.test(text) ? text : EXPORT_FAILED_MESSAGE;
}

/** For a request: the text we wrote for this refusal, or `fallback`. The caller logs the error. */
export function requestFailureText(err: unknown, fallback: string): string {
  if (isStatementTimeout(err)) return STATEMENT_TIMEOUT_MESSAGE;
  return isAppErrorLike(err) && err.message ? err.message : fallback;
}
