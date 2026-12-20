import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';

import { openCsvStream } from './csv-import/csv-stream';
import { CsvTransformStream } from './csv-stream';

const BYTE_ORDER_MARK = [0xef, 0xbb, 0xbf];

async function exported(rows: Record<string, unknown>[], columns: string[]): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of Readable.from(rows).pipe(new CsvTransformStream(columns))) {
    chunks.push(Buffer.from(String(chunk), 'utf8'));
  }
  return Buffer.concat(chunks);
}

describe('CsvTransformStream', () => {
  it('starts the file with one byte-order mark, however many rows follow', async () => {
    const file = await exported([{ name: 'Zoë' }, { name: 'Théo' }], ['name']);
    expect([...file.subarray(0, 3)]).toEqual(BYTE_ORDER_MARK);
    expect(file.indexOf(Buffer.from(BYTE_ORDER_MARK), 3)).toBe(-1);
  });

  it('writes a file our own import reads back unchanged, first header included', async () => {
    const file = await exported([{ first_name: 'Zoë', city: 'Montréal, QC' }], ['first_name', 'city']);

    const { records } = await openCsvStream(Readable.from([file]));
    const read: string[][] = [];
    for await (const record of records) read.push(record);

    expect(read).toEqual([
      ['first_name', 'city'],
      ['Zoë', 'Montréal, QC'],
    ]);
  });
});
