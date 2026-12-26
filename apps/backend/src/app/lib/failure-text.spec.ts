import { describe, expect, it } from 'vitest';

import { BadRequestError, InternalError } from '../errors/app-errors';
import {
  EXPORT_FAILED_MESSAGE,
  IMPORT_FAILED_MESSAGE,
  IMPORT_ROWS_FAILED_MESSAGE,
  IMPORT_STOPPED_MESSAGE,
  IMPORT_UNREADABLE_MESSAGE,
  exportFailureText,
  importFailureText,
  importRowsFailureText,
  importSkipReasonText,
  refusalText,
  requestFailureText,
} from './failure-text';
import { STATEMENT_TIMEOUT_MESSAGE } from './statement-timeout';

const RAW = 'duplicate key value violates unique constraint "uq_persons_email"; DETAIL: Key (email)=(a@example.com)';

describe('failure text', () => {
  it('keeps the messages we wrote for imports, alone or joined', () => {
    for (const text of [
      IMPORT_UNREADABLE_MESSAGE,
      IMPORT_STOPPED_MESSAGE,
      `${IMPORT_ROWS_FAILED_MESSAGE}; ${STATEMENT_TIMEOUT_MESSAGE}`,
      'This file has 5,001 data rows; imports on the Free plan are limited to 5,000 rows per file. The Grassroots plan raises this to 100,000 rows per file — or split the file and import the parts separately.',
      'This file has 100,001 data rows; imports are limited to 100,000 rows per file. Split the file and import the parts separately.',
    ])
      expect(importFailureText(text)).toBe(text);
  });

  it('replaces database wording, also when it is joined to a known message', () => {
    expect(importFailureText(RAW)).toBe(IMPORT_FAILED_MESSAGE);
    expect(importFailureText(`${IMPORT_ROWS_FAILED_MESSAGE}; ${RAW}`)).toBe(IMPORT_FAILED_MESSAGE);
    expect(importRowsFailureText(new Error(RAW))).toBe(IMPORT_ROWS_FAILED_MESSAGE);
    expect(importRowsFailureText({ code: '57014' })).toBe(STATEMENT_TIMEOUT_MESSAGE);
  });

  it('cleans a stored reason for a rolled-back row and leaves other reasons alone', () => {
    const row = 'Row 7 was not imported: its batch failed and was rolled back';
    expect(importSkipReasonText(`${row} (${RAW})`)).toBe(`${row} (${IMPORT_ROWS_FAILED_MESSAGE})`);
    expect(importSkipReasonText('Row 7 has an invalid email')).toBe('Row 7 has an invalid email');
  });

  it('keeps only known export messages', () => {
    const filters = 'This export cannot apply these filters: Ward. Nothing was exported. Remove them and try again.';
    expect(exportFailureText(filters)).toBe(filters);
    expect(exportFailureText(`Export failed after all retries. Last error: ${RAW}`)).toBe(EXPORT_FAILED_MESSAGE);
  });

  it('gives the reason of a refusal and never the text of a fault', () => {
    expect(refusalText(new BadRequestError('Pick a tag.'), 'Try again.')).toBe('Pick a tag.');
    expect(refusalText(new InternalError('SendGrid refused the request'), 'Try again.')).toBe('Try again.');
    expect(refusalText(new Error(RAW), 'Try again.')).toBe('Try again.');
  });

  it('answers a request with our own refusal, never with another error', () => {
    expect(requestFailureText(new BadRequestError('Pick a tag.'), 'Try again.')).toBe('Pick a tag.');
    expect(requestFailureText(new Error(RAW), 'Try again.')).toBe('Try again.');
    expect(requestFailureText(Object.assign(new Error(RAW), { code: '23505' }), 'Try again.')).toBe('Try again.');
  });
});
