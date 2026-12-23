import { inflateSync } from 'node:zlib';

import { RECEIPT_REGIMES } from '@common';
import { describe, expect, it } from 'vitest';

import { buildAcknowledgementPdf } from './acknowledgement-pdf';
import { UnprintableTextError } from './pdf-common';
import { buildReceiptPdf } from './receipt-pdf';
import { buildStatementPdf } from './statement-pdf';

/**
 * money2-3: the built-in Helvetica has no letters beyond Western European ones, and pdfkit wrote the
 * others as unrelated symbols. These run the real pdfkit, unlike the content specs beside this file.
 */

const NAME = 'Łukasz Nguyễn Kovačević Ελένη Юлия José';
const common = { orgName: 'Fundația Test', donorAddressLines: ['1 Główna', 'Łódź'], currency: 'CAD' };

const DOCUMENTS: Record<string, (donorName: string) => Promise<Buffer>> = {
  acknowledgement: (donorName) =>
    buildAcknowledgementPdf({
      ...common,
      donorName,
      number: 'A-1',
      giftDate: '2026-03-10',
      issuedAt: new Date('2026-03-10T12:00:00Z'),
      amountCents: 10000,
      method: 'card',
    }),
  statement: (donorName) =>
    buildStatementPdf({
      ...common,
      donorName,
      year: 2026,
      gifts: [{ gift_date: '2026-03-10', amount_cents: 10000, method: 'card' }],
      totalCents: 10000,
      generatedAt: new Date('2027-01-10T12:00:00Z'),
    }),
  'tax receipt': (donorName) =>
    buildReceiptPdf({
      ...common,
      donorName,
      regime: RECEIPT_REGIMES.cra_charity,
      receiptNumber: 'T-1',
      kind: 'per_gift',
      issuedAt: new Date('2026-03-10T12:00:00Z'),
      giftDate: '2026-03-10',
      items: [],
      amountCents: 10000,
      advantageCents: 0,
      eligibleCents: 10000,
      advantageDescription: null,
      issuer: { org_legal_name: 'Fundația Test', signatory_name: 'Łucja Wiśniewska' },
    }),
};

/** The uncompressed text of every compressed stream in the PDF. */
function streamsOf(pdf: Buffer): string[] {
  const streams: string[] = [];
  for (const match of pdf.toString('latin1').matchAll(/stream\n/g)) {
    // `endstream` ends with the same word; its bytes are not a stream and fail to inflate.
    try {
      streams.push(inflateSync(pdf.subarray(match.index + match[0].length)).toString('latin1'));
    } catch {
      continue;
    }
  }
  return streams;
}

/** How often the PDF draws glyph 0, the empty box a font shows for a character it does not have. */
function emptyBoxesIn(pdf: Buffer): number {
  const drawn = streamsOf(pdf).flatMap((text) =>
    [...text.matchAll(/\[([^\]]*)\] TJ/g)].map(([, glyphs]) => glyphs ?? ''),
  );
  expect(drawn.length).toBeGreaterThan(0);
  const codes = drawn.flatMap((glyphs) =>
    [...glyphs.matchAll(/<([0-9a-f]+)>/g)].flatMap(([, hex]) => hex?.match(/.{4}/g)),
  );
  return codes.filter((code) => code === '0000').length;
}

/** Every character the PDF says it contains, read from the ToUnicode tables of its fonts. */
function charactersIn(pdf: Buffer): Set<string> {
  const characters = new Set<string>();
  for (const text of streamsOf(pdf)) {
    if (!text.includes('beginbfrange')) continue;
    for (const [, hex] of text.matchAll(/<([0-9a-f]{4}(?: [0-9a-f]{4})*)>/g)) {
      for (const code of (hex ?? '').split(' ')) characters.add(String.fromCharCode(parseInt(code, 16)));
    }
  }
  return characters;
}

describe.each(Object.entries(DOCUMENTS))('the font of the %s', (_kind, build) => {
  it('is embedded and has every letter of the name', async () => {
    const pdf = await build(NAME);
    const latin = pdf.toString('latin1');
    expect(latin).toMatch(/\/BaseFont \/[A-Z]{6}\+NotoSans/);
    expect(latin).not.toContain('Helvetica');
    const present = charactersIn(pdf);
    expect([...NAME].filter((letter) => !present.has(letter))).toEqual([]);
  });

  it.each(['محمد Ali', '王伟', 'Jane 🎉'])('refuses a name it has no letters for: %s', async (name) => {
    await expect(build(name)).rejects.toBeInstanceOf(UnprintableTextError);
  });
});

it('names the letters it cannot print, once each', async () => {
  await expect(DOCUMENTS['statement']?.('王王 Li')).rejects.toThrow(/"王"/);
});

// The font has no glyph for a tab, and pdfkit draws an empty box where a glyph is missing.
it('accepts line breaks, and draws a pasted tab as a space instead of an empty box', async () => {
  const build = DOCUMENTS['statement'];
  if (!build) throw new Error('No statement builder');
  expect(emptyBoxesIn(await build('Ann\r\nLee\tMay'))).toBe(0);
});
