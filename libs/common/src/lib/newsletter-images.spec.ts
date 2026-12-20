import { describe, expect, it } from 'vitest';

import {
  NEWSLETTER_IMAGE_MAX_BYTES,
  detectNewsletterImageType,
  extractNewsletterImagePublicIds,
  formatImageSize,
  hasImageMetadata,
  isNewsletterImageType,
  newsletterImageSizeRefusal,
  newsletterImageTypeRefusal,
  newsletterImageUrl,
} from './newsletter-images';

const ID = 'AbCdEfGhIjKlMnOpQr_-12';

function bytes(...values: number[]): Uint8Array {
  return new Uint8Array(values);
}

function asciiBytes(text: string): number[] {
  return [...text].map((c) => c.charCodeAt(0));
}

/** A JPEG header: SOI, one APPn segment with the given label, then start-of-scan. */
function jpegWith(marker: number, label: string): Uint8Array {
  const payload = asciiBytes(label);
  const length = payload.length + 2;
  return bytes(0xff, 0xd8, 0xff, marker, length >> 8, length & 0xff, ...payload, 0xff, 0xda, 0x00, 0x02);
}

/** A PNG header: signature, then one chunk with the given name and an empty body, then IDAT. */
function pngWith(chunk: string): Uint8Array {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const empty = (name: string): number[] => [0, 0, 0, 0, ...asciiBytes(name), 0, 0, 0, 0];
  return bytes(...sig, ...empty(chunk), ...empty('IDAT'));
}

describe('newsletter image helpers', () => {
  it('builds the permanent public address on the API host, with the extension of the type', () => {
    expect(newsletterImageUrl('https://api.pplcrm.com/', ID, 'image/png')).toBe(
      `https://api.pplcrm.com/api/newsletter-images/${ID}.png`,
    );
    expect(newsletterImageUrl('https://api.pplcrm.com', ID, 'image/jpeg')).toMatch(/\.jpg$/);
    expect(newsletterImageUrl('https://api.pplcrm.com', ID, 'image/gif')).toMatch(/\.gif$/);
  });

  it('finds each uploaded image address in HTML once, and ignores other images', () => {
    const html =
      `<img src="https://api.pplcrm.com/api/newsletter-images/${ID}.png">` +
      `<img src="https://api.pplcrm.com/api/newsletter-images/${ID}.png">` +
      '<img src="https://example.com/photo.png">';
    expect(extractNewsletterImagePublicIds(html)).toEqual([ID]);
    expect(extractNewsletterImagePublicIds(null)).toEqual([]);
  });

  it('accepts only JPEG, PNG and GIF as types', () => {
    expect(isNewsletterImageType('image/png')).toBe(true);
    expect(isNewsletterImageType('image/webp')).toBe(false);
    expect(isNewsletterImageType('image/svg+xml')).toBe(false);
    expect(isNewsletterImageType(undefined)).toBe(false);
  });

  it('detects the type from the first bytes, not from a name or declared type', () => {
    expect(detectNewsletterImageType(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe('image/jpeg');
    expect(detectNewsletterImageType(pngWith('IHDR'))).toBe('image/png');
    expect(detectNewsletterImageType(bytes(...asciiBytes('GIF89a')))).toBe('image/gif');
    expect(detectNewsletterImageType(bytes(...asciiBytes('GIF87a')))).toBe('image/gif');
    // WebP ("RIFF....WEBP"), SVG text and an empty file are all refused.
    expect(detectNewsletterImageType(bytes(...asciiBytes('RIFF\0\0\0\0WEBP')))).toBeNull();
    expect(detectNewsletterImageType(bytes(...asciiBytes('<svg xmlns=')))).toBeNull();
    expect(detectNewsletterImageType(bytes())).toBeNull();
  });

  it('finds EXIF and XMP in a JPEG header and passes a clean one', () => {
    expect(hasImageMetadata(jpegWith(0xe1, 'Exif\0\0MM'))).toBe(true);
    expect(hasImageMetadata(jpegWith(0xe1, 'http://ns.adobe.com/xap/1.0/\0'))).toBe(true);
    // JFIF (APP0) is not metadata about the camera or place.
    expect(hasImageMetadata(jpegWith(0xe0, 'JFIF\0'))).toBe(false);
  });

  it('finds EXIF and text chunks in a PNG header and passes a clean one', () => {
    expect(hasImageMetadata(pngWith('eXIf'))).toBe(true);
    expect(hasImageMetadata(pngWith('tEXt'))).toBe(true);
    expect(hasImageMetadata(pngWith('iTXt'))).toBe(true);
    expect(hasImageMetadata(pngWith('sRGB'))).toBe(false);
  });

  it('never reports metadata for a GIF', () => {
    expect(hasImageMetadata(bytes(...asciiBytes('GIF89a')))).toBe(false);
  });

  it('writes refusal messages that name the file, the reason and what to do', () => {
    expect(newsletterImageTypeRefusal('photo.webp')).toContain('“photo.webp”');
    expect(newsletterImageTypeRefusal('photo.webp')).toContain('JPEG, PNG or GIF');
    const size = newsletterImageSizeRefusal('big.gif', 3 * 1024 * 1024);
    expect(size).toContain('3.0 MB');
    expect(size).toContain(formatImageSize(NEWSLETTER_IMAGE_MAX_BYTES));
    expect(formatImageSize(500)).toBe('1 KB');
  });
});
