import { describe, expect, it } from 'vitest';

import { detectDelimiter, parseCsvText } from './csv.worker';

/**
 * The tokenizer must agree with the server's csv-parse: a quoted field may contain the
 * delimiter and line breaks, and still count as ONE row. The old line-based splitter
 * counted a quoted line break as two rows, which is the bug these tests pin.
 */
describe('parseCsvText', () => {
  it('counts a row containing a quoted line break as one row', () => {
    const { headers, rows } = parseCsvText('name,notes\nAmira,"line one\nline two"\nDana,plain\n');

    expect(headers).toEqual(['name', 'notes']);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual(['Amira', 'line one\nline two']);
    expect(rows[1]).toEqual(['Dana', 'plain']);
  });

  it('keeps a quoted delimiter inside the field', () => {
    const { rows } = parseCsvText('name,notes\nAmira,"Hello, world"\n');

    expect(rows).toEqual([['Amira', 'Hello, world']]);
  });

  it('unescapes doubled quotes inside a quoted field', () => {
    const { rows } = parseCsvText('name,notes\nAmira,"She said ""hi"""\n');

    expect(rows).toEqual([['Amira', 'She said "hi"']]);
  });

  it('normalizes CRLF line endings, including inside quoted fields', () => {
    const { rows } = parseCsvText('name,notes\r\nAmira,"one\r\ntwo"\r\nDana,plain\r\n');

    expect(rows).toEqual([
      ['Amira', 'one\ntwo'],
      ['Dana', 'plain'],
    ]);
  });

  it('trims each cell, as the line-based parser did', () => {
    const { rows } = parseCsvText('name,notes\n  Amira  ,  ok  \n');

    expect(rows).toEqual([['Amira', 'ok']]);
  });

  it('skips page-marker lines and repeated header lines from paginated exports', () => {
    const { rows } = parseCsvText('name,notes\nAmira,a\nPage 1 of 2\nname,notes\nDana,b\n');

    expect(rows).toEqual([
      ['Amira', 'a'],
      ['Dana', 'b'],
    ]);
  });

  it('skips blank lines and lines whose cells are all empty', () => {
    const { rows } = parseCsvText('name,notes\n\nAmira,a\n , \n');

    expect(rows).toEqual([['Amira', 'a']]);
  });

  it('parses a final record with no trailing newline', () => {
    const { rows } = parseCsvText('name,notes\nAmira,ok');

    expect(rows).toEqual([['Amira', 'ok']]);
  });

  it('keeps a row with fewer cells than headings', () => {
    const { rows } = parseCsvText('name,notes\nAmira\n');

    expect(rows).toEqual([['Amira']]);
  });

  it('keeps the cells of two columns with the same heading', () => {
    const { headers, rows } = parseCsvText('name,email,email\nAmira,amira@example.com,\n');

    expect(headers).toEqual(['name', 'email', 'email']);
    expect(rows).toEqual([['Amira', 'amira@example.com', '']]);
  });

  it('still parses tab- and semicolon-delimited files', () => {
    expect(parseCsvText('name\tnotes\nAmira\tok\n').rows).toEqual([['Amira', 'ok']]);
    expect(parseCsvText('name;notes\nAmira;ok\n').rows).toEqual([['Amira', 'ok']]);
  });
});

describe('detectDelimiter', () => {
  it('picks the delimiter that dominates the first sample lines', () => {
    expect(detectDelimiter(['a,b,c', '1,2,3'])).toBe(',');
    expect(detectDelimiter(['a\tb\tc', '1\t2\t3'])).toBe('\t');
    expect(detectDelimiter(['a;b;c', '1;2;3'])).toBe(';');
  });

  it('ignores page-marker lines when sampling', () => {
    expect(detectDelimiter(['Page 1 of 2', 'a;b;c', '1;2;3'])).toBe(';');
  });
});
