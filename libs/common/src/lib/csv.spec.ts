import { describe, expect, it } from 'vitest';

import {
  csvFromCells,
  decodeCsvBytes,
  escapeCsvCell,
  withByteOrderMark,
  withoutByteOrderMark,
  withoutFormulaGuard,
} from './csv';

describe('escapeCsvCell', () => {
  it.each([
    ['=1+1', "'=1+1"],
    ['+1 416 555 0100', "'+1 416 555 0100"],
    ['-5', "'-5"],
    ['@SUM(A1:A9)', "'@SUM(A1:A9)"],
    ['\tcmd', "'\tcmd"],
    ['\rcmd', '"\'\rcmd"'],
  ])('puts an apostrophe before text that starts with a formula character: %j', (input, expected) => {
    expect(escapeCsvCell(input)).toBe(expected);
  });

  it('quotes a guarded cell that also holds quotes and commas', () => {
    expect(escapeCsvCell('=HYPERLINK("http://x","y")')).toBe('"\'=HYPERLINK(""http://x"",""y"")"');
  });

  it.each([
    ['Doe, Jane', '"Doe, Jane"'],
    ['say "hi"', '"say ""hi"""'],
    ['one\ntwo', '"one\ntwo"'],
    ['one\r\ntwo', '"one\r\ntwo"'],
    ['Jane Doe', 'Jane Doe'],
    ['a=b', 'a=b'],
  ])('quotes only where CSV needs it: %j', (input, expected) => {
    expect(escapeCsvCell(input)).toBe(expected);
  });

  it('writes numbers, booleans, dates and empty values without a guard', () => {
    expect(escapeCsvCell(-5)).toBe('-5');
    expect(escapeCsvCell(10n)).toBe('10');
    expect(escapeCsvCell(true)).toBe('true');
    expect(escapeCsvCell(new Date('2026-01-02T03:04:05.000Z'))).toBe('2026-01-02T03:04:05.000Z');
    expect(escapeCsvCell(null)).toBe('');
    expect(escapeCsvCell(undefined)).toBe('');
  });

  it('writes objects as JSON', () => {
    expect(escapeCsvCell({ a: 1 })).toBe('"{""a"":1}"');
  });
});

// C2:ADMIN-3: an exported file kept the apostrophe when it was imported again.
describe('withoutFormulaGuard', () => {
  it.each(['=1+1', '+1 416 555 0100', '-5', '@handle', '\tcmd', 'Jane Doe', "'t Hooft", '', "'"])(
    'gives back the text that was exported: %j',
    (text) => {
      expect(withoutFormulaGuard(escapeCsvCell(text))).toBe(text);
    },
  );

  it('takes off one apostrophe only', () => {
    expect(withoutFormulaGuard("''=1")).toBe("''=1");
    expect(withoutFormulaGuard("'+'+1")).toBe("+'+1");
  });
});

describe('csvFromCells', () => {
  it('joins rows with line breaks and escapes every cell, header included', () => {
    expect(csvFromCells([['Name', 'Notes, etc'], ['=cmd', -5], []])).toBe('Name,"Notes, etc"\n\'=cmd,-5\n');
  });
});

describe('withByteOrderMark', () => {
  it('starts the file with the UTF-8 byte-order mark', () => {
    expect([...new TextEncoder().encode(withByteOrderMark('Name\nZoë'))].slice(0, 4)).toEqual([0xef, 0xbb, 0xbf, 0x4e]);
  });

  it('never adds a second mark', () => {
    const once = withByteOrderMark('Name');
    expect(withByteOrderMark(once)).toBe(once);
    expect(withoutByteOrderMark(once)).toBe('Name');
    expect(withoutByteOrderMark('Name')).toBe('Name');
  });
});

describe('decodeCsvBytes', () => {
  const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

  it('reads UTF-8, and keeps the byte-order mark for the caller', () => {
    expect(decodeCsvBytes(utf8('Zo\u00eb \u674e'))).toBe('Zo\u00eb \u674e');
    expect(decodeCsvBytes(utf8('\uFEFFname'))).toBe('\uFEFFname');
  });

  it('reads bytes that are not UTF-8 as Windows-1252', () => {
    // "Jos\u00e9" and the euro sign, as Excel's plain CSV choice writes them.
    expect(decodeCsvBytes(Uint8Array.of(0x4a, 0x6f, 0x73, 0xe9, 0x20, 0x80))).toBe('Jos\u00e9 \u20ac');
  });

  it('reads the first part of a UTF-8 file that ends in the middle of a character', () => {
    const cut = utf8('Zo\u00eb').slice(0, 3);
    expect(decodeCsvBytes(cut, { cutOff: true })).toBe('Zo');
  });
});
