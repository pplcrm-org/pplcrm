import { afterEach, describe, expect, it, vi } from 'vitest';

import { downloadCsv, saveCsvText } from './csv-download';

/** jsdom's Blob has no arrayBuffer(), so read it the older way. */
function readBytes(blob: Blob | undefined): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (): void => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = (): void => reject(new Error('Could not read the blob'));
    reader.readAsArrayBuffer(blob ?? new Blob());
  });
}

describe('downloadCsv', () => {
  afterEach(() => vi.restoreAllMocks());

  it('saves guarded, quoted UTF-8 text under the given name', async () => {
    let saved: Blob | undefined;
    let name = '';
    URL.createObjectURL = vi.fn((blob: Blob) => {
      saved = blob;
      return 'blob:test';
    }) as typeof URL.createObjectURL;
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement): void {
      name = this.download;
    });

    downloadCsv('people.csv', [
      ['Name', 'Phone'],
      ['=1+1', '+1 416 555 0100'],
      ['Zoë "Z", Jr', -5],
    ]);

    expect(name).toBe('people.csv');
    const bytes = await readBytes(saved);
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(new TextDecoder('utf-8').decode(bytes)).toBe('Name,Phone\n\'=1+1,\'+1 416 555 0100\n"Zoë ""Z"", Jr",-5');
  });

  it.each(['Name\nZoë', '\uFEFFName\nZoë'])('saves server-written text with exactly one mark', async (csv) => {
    let saved: Blob | undefined;
    URL.createObjectURL = vi.fn((blob: Blob) => {
      saved = blob;
      return 'blob:test';
    }) as typeof URL.createObjectURL;
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

    saveCsvText('people.csv', csv);

    const bytes = await readBytes(saved);
    expect([...bytes.slice(0, 4)]).toEqual([0xef, 0xbb, 0xbf, 'N'.charCodeAt(0)]);
  });
});
