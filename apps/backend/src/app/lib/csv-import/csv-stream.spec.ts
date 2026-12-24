import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';

import { applyColumnMapping, detectDelimiter, isSameRecord, openCsvStream } from './csv-stream';

async function collect(text: string | Buffer, delimiter?: ',' | '\t' | ';'): Promise<string[][]> {
  const buffer = Buffer.isBuffer(text) ? text : Buffer.from(text, 'utf8');
  const { records } = await openCsvStream(Readable.from([buffer]), delimiter);
  const out: string[][] = [];
  for await (const record of records) out.push(record);
  return out;
}

describe('detectDelimiter', () => {
  it('detects a comma file', () => {
    expect(detectDelimiter('a,b,c\n1,2,3\n')).toBe(',');
  });

  it('detects a tab file', () => {
    expect(detectDelimiter('a\tb\tc\n1\t2\t3\n')).toBe('\t');
  });

  it('detects a semicolon file', () => {
    expect(detectDelimiter('a;b;c\n1;2;3\n')).toBe(';');
  });

  it('prefers the comma on a tie — same priority order as the browser worker', () => {
    // Zero of every candidate: the worker's candidate order makes comma the answer.
    expect(detectDelimiter('one\ntwo\n')).toBe(',');
  });

  it('ignores "Page N of M" print-artifact lines when scoring', () => {
    // The page line contains no delimiters at all; a semicolon body should still win over
    // the comma even though the page line eats one of the five sample slots.
    expect(detectDelimiter('Page 1 of 3\na;b;c\n1;2;3\n')).toBe(';');
  });

  it('is not confused by a leading BOM', () => {
    expect(detectDelimiter('﻿a;b\n1;2\n')).toBe(';');
  });
});

describe('openCsvStream', () => {
  it('parses quoted fields containing commas and newlines', async () => {
    const records = await collect('name,notes\n"Doe, Jane","line one\nline two"\n');
    expect(records).toEqual([
      ['name', 'notes'],
      ['Doe, Jane', 'line one\nline two'],
    ]);
  });

  it('strips a UTF-8 BOM so the first header cell is clean', async () => {
    const records = await collect(Buffer.from('﻿first,second\na,b\n', 'utf8'));
    expect(records[0]).toEqual(['first', 'second']);
  });

  it('reads a file in the Windows encoding that Excel writes for its plain CSV choice', async () => {
    const text = 'first;last\nJos\u00e9;B\u00e9langer\nAnn;Lee\n';
    expect(await collect(Buffer.from(text, 'latin1'))).toEqual([
      ['first', 'last'],
      ['Jos\u00e9', 'B\u00e9langer'],
      ['Ann', 'Lee'],
    ]);
  });

  it('tolerates CRLF line endings', async () => {
    const records = await collect('a,b\r\n1,2\r\n');
    expect(records).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  it('drops blank lines, all-blank records and "Page N of M" artifacts', async () => {
    const records = await collect('a,b\n\n , \nPage 1 of 2\n1,2\n');
    expect(records).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  it('trims every cell, like the browser worker does', async () => {
    const records = await collect('a, b \n 1 ,2\n');
    expect(records).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  it('tolerates ragged rows (missing and extra columns)', async () => {
    const records = await collect('a,b,c\n1,2\n1,2,3,4\n');
    expect(records).toEqual([
      ['a', 'b', 'c'],
      ['1', '2'],
      ['1', '2', '3', '4'],
    ]);
  });

  it('detects the delimiter from the stream head and reports it', async () => {
    const { delimiter, records } = await openCsvStream(Readable.from([Buffer.from('a;b\n1;2\n', 'utf8')]));
    expect(delimiter).toBe(';');
    const out: string[][] = [];
    for await (const record of records) out.push(record);
    expect(out).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  it('uses a caller-supplied delimiter instead of detecting', async () => {
    // One semicolon-less line would auto-detect comma; the explicit tab must win.
    const records = await collect('a\tb,c\n1\t2,3\n', '\t');
    expect(records).toEqual([
      ['a', 'b,c'],
      ['1', '2,3'],
    ]);
  });

  it('streams files larger than the 64 KiB sniff buffer intact', async () => {
    const rows = Array.from({ length: 5000 }, (_, i) => `name${i},${'x'.repeat(30)}`);
    const text = `name,notes\n${rows.join('\n')}\n`;
    // Feed as many small chunks to exercise the buffered-head + pump path.
    const buffer = Buffer.from(text, 'utf8');
    const chunks: Buffer[] = [];
    for (let i = 0; i < buffer.length; i += 8192) chunks.push(buffer.subarray(i, i + 8192));
    const { records } = await openCsvStream(Readable.from(chunks));
    let count = 0;
    let last: string[] = [];
    for await (const record of records) {
      count += 1;
      last = record;
    }
    expect(count).toBe(5001); // header + 5000 data rows
    expect(last[0]).toBe('name4999');
  });
});

// P4:DATA-2
describe('openCsvStream when the reader stops before the end of the file', () => {
  const HEADER = 'first,last\n';
  const PIECE_BYTES = 64 * 1024;
  const GIVE_UP_AFTER_MS = 5_000;
  const NEXT_PIECE_AFTER_MS = 1_000;

  const rows = (from: number, count: number): string =>
    Array.from({ length: count }, (_, i) => `First${from + i},Last${from + i}\n`).join('');

  /** The file in pieces, each a moment after it is asked for, as a download delivers it. */
  function download(rowCount: number): Readable {
    const file = Buffer.from(HEADER + rows(0, rowCount));
    let at = 0;
    return new Readable({
      read() {
        setImmediate(() => {
          this.push(at >= file.length ? null : file.subarray(at, at + PIECE_BYTES));
          at += PIECE_BYTES;
        });
      },
    });
  }

  async function read(source: Readable, stopAfter: number): Promise<'finished' | 'still waiting'> {
    const { records } = await openCsvStream(source);
    let count = 0;
    let timer: NodeJS.Timeout | undefined;
    const reading = (async () => {
      for await (const _record of records) if (++count >= stopAfter) break;
      return 'finished' as const;
    })();
    const givingUp = new Promise<'still waiting'>((resolve) => {
      timer = setTimeout(() => resolve('still waiting'), GIVE_UP_AFTER_MS);
    });
    return Promise.race([reading, givingUp]).finally(() => clearTimeout(timer));
  }

  it('control: reading to the end ends the download', async () => {
    const source = download(20_000);
    expect(await read(source, Number.POSITIVE_INFINITY)).toBe('finished');
    expect(source.readableEnded).toBe(true);
  });

  it('closes the download', async () => {
    const source = download(100_000);
    expect(await read(source, 20_000)).toBe('finished');
    expect(source.destroyed).toBe(true);
  });

  it('finishes when the next piece of the file arrives only after the reader stopped', async () => {
    let asked = 0;
    const source = new Readable({
      read() {
        asked += 1;
        if (asked === 1) this.push(Buffer.from(HEADER + rows(0, 6_000)));
        else if (asked === 2) setTimeout(() => this.push(Buffer.from(rows(6_000, 50_000))), NEXT_PIECE_AFTER_MS);
        else this.push(null);
      },
    });
    expect(await read(source, 5_999)).toBe('finished');
    expect(source.destroyed).toBe(true);
  });

  it('finishes and closes the download when the next piece never arrives', async () => {
    let asked = 0;
    const source = new Readable({
      read() {
        asked += 1;
        if (asked === 1) this.push(Buffer.from(HEADER + rows(0, 6_000)));
      },
    });
    expect(await read(source, 5_999)).toBe('finished');
    expect(source.destroyed).toBe(true);
  });

  it('passes on a download that fails half-way, and does not wait', async () => {
    let asked = 0;
    const source = new Readable({
      read() {
        asked += 1;
        if (asked === 1) this.push(Buffer.from(HEADER + rows(0, 6_000)));
        else setImmediate(() => this.destroy(new Error('read ECONNRESET')));
      },
    });
    await expect(read(source, Number.POSITIVE_INFINITY)).rejects.toThrow('read ECONNRESET');
  });

  it('closes the download when the file cannot be parsed', async () => {
    const broken = Readable.from([Buffer.from(HEADER), Buffer.from('"never closed'), Buffer.alloc(PIECE_BYTES, 'x')]);
    await expect(read(broken, Number.POSITIVE_INFINITY)).rejects.toThrow(/Quote/);
    expect(broken.destroyed).toBe(true);
  });
});

describe('applyColumnMapping', () => {
  it('keeps only mapped columns, keyed by field', () => {
    const mapped = applyColumnMapping(['Jane', 'Doe', 'jane@example.com', 'ignored'], {
      '0': 'first_name',
      '2': 'email',
    });
    expect(mapped).toEqual({ first_name: 'Jane', email: 'jane@example.com' });
  });

  it('drops blank cells instead of writing empty fields', () => {
    expect(applyColumnMapping(['', '  ', 'x'], { '0': 'a', '1': 'b', '2': 'c' })).toEqual({ c: 'x' });
  });

  it('lets the earlier column win when two columns map to the same field', () => {
    expect(applyColumnMapping(['first', 'second'], { '0': 'email', '1': 'email' })).toEqual({ email: 'first' });
  });

  it('reads columns by position, so duplicate header names cannot collide', () => {
    // Two "Phone" columns in the file: index keys address each independently.
    expect(applyColumnMapping(['555-1', '555-2'], { '0': 'mobile', '1': 'home_phone' })).toEqual({
      mobile: '555-1',
      home_phone: '555-2',
    });
  });

  // C2:ADMIN-3
  it('takes off the apostrophe that an export puts before text that starts like a formula', () => {
    const record = ["'+1 416 555 0100", "'t Hooft", "'-"];
    expect(applyColumnMapping(record, { '0': 'phone', '1': 'last_name', '2': 'notes' })).toEqual({
      phone: '+1 416 555 0100',
      last_name: "'t Hooft",
      notes: '-',
    });
  });

  it('ignores indexes beyond the record length', () => {
    expect(applyColumnMapping(['only'], { '0': 'a', '5': 'b' })).toEqual({ a: 'only' });
  });
});

describe('isSameRecord', () => {
  it('matches only cell-for-cell identical records', () => {
    expect(isSameRecord(['a', 'b'], ['a', 'b'])).toBe(true);
    expect(isSameRecord(['a', 'b'], ['a', 'c'])).toBe(false);
    expect(isSameRecord(['a'], ['a', ''])).toBe(false);
  });
});
