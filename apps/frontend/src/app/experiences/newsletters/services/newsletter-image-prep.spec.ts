import { describe, expect, it, vi } from 'vitest';

import { NEWSLETTER_IMAGE_MAX_BYTES, NEWSLETTER_IMAGE_MAX_WIDTH } from '@common';

import { prepareNewsletterImage, type DecodedImage, type ImageCodec } from './newsletter-image-prep';

/**
 * A fake codec: decoding reports the given pixel size, and encoding returns a blob whose size is
 * `bytesPerPixel × width × height`, so shrinking the width visibly shrinks the output.
 */
function fakeCodec(width: number, height: number, bytesPerPixel: number) {
  const close = vi.fn();
  const encode = vi.fn((_img: DecodedImage, w: number, h: number, type: string) =>
    Promise.resolve(new Blob([new Uint8Array(Math.round(w * h * bytesPerPixel))], { type })),
  );
  const codec: ImageCodec = {
    decode: () => Promise.resolve({ width, height, source: {} as CanvasImageSource, close }),
    encode,
  };
  return { codec, encode, close };
}

const file = (name: string, type: string, size = 10): File => new File([new Uint8Array(size)], name, { type });

describe('prepareNewsletterImage', () => {
  it('refuses WebP, SVG, HEIC and other types with a message naming the file', async () => {
    for (const [name, type] of [
      ['a.webp', 'image/webp'],
      ['b.svg', 'image/svg+xml'],
      ['c.heic', 'image/heic'],
      ['d.pdf', 'application/pdf'],
    ]) {
      const result = await prepareNewsletterImage(file(name, type), fakeCodec(10, 10, 1).codec);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.message).toContain(`“${name}”`);
    }
  });

  it('passes a GIF through unchanged so its animation survives', async () => {
    const { codec, encode } = fakeCodec(10, 10, 1);
    const gif = file('anim.gif', 'image/gif', 5000);
    const result = await prepareNewsletterImage(gif, codec);
    expect(result).toEqual({ ok: true, file: gif });
    expect(encode).not.toHaveBeenCalled();
  });

  it('refuses a GIF over the limit, since it cannot be resized', async () => {
    const result = await prepareNewsletterImage(
      file('big.gif', 'image/gif', NEWSLETTER_IMAGE_MAX_BYTES + 1),
      fakeCodec(1, 1, 1).codec,
    );
    expect(result.ok).toBe(false);
  });

  it('always re-encodes a small JPEG (this removes its EXIF data) and keeps its size', async () => {
    const { codec, encode, close } = fakeCodec(800, 600, 0.5);
    const result = await prepareNewsletterImage(file('IMG_1.JPEG', 'image/jpeg'), codec);
    expect(result.ok).toBe(true);
    expect(encode).toHaveBeenCalledWith(expect.anything(), 800, 600, 'image/jpeg', 0.85);
    if (result.ok) {
      expect(result.file.name).toBe('IMG_1.jpg');
      expect(result.file.type).toBe('image/jpeg');
    }
    expect(close).toHaveBeenCalled();
  });

  it('resizes a wide photo down to the maximum width, keeping its proportions', async () => {
    const { codec, encode } = fakeCodec(4000, 3000, 0.1);
    const result = await prepareNewsletterImage(file('wide.png', 'image/png'), codec);
    expect(result.ok).toBe(true);
    expect(encode).toHaveBeenCalledWith(expect.anything(), NEWSLETTER_IMAGE_MAX_WIDTH, 900, 'image/png', 1);
  });

  it('shrinks further until the file fits under the limit', async () => {
    // 1200×1200 at 1 byte per pixel is 1.37 MB; it has to get narrower to fit.
    const { codec, encode } = fakeCodec(1200, 1200, 1);
    const result = await prepareNewsletterImage(file('square.png', 'image/png'), codec);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.file.size).toBeLessThanOrEqual(NEWSLETTER_IMAGE_MAX_BYTES);
    expect(encode.mock.calls.length).toBeGreaterThan(1);
  });

  it('refuses an image that will not fit even at the smallest useful width', async () => {
    const { codec } = fakeCodec(1200, 1200, 50);
    const result = await prepareNewsletterImage(file('huge.png', 'image/png'), codec);
    expect(result.ok).toBe(false);
  });

  it('refuses a file the browser cannot open as an image', async () => {
    const codec: ImageCodec = {
      decode: () => Promise.reject(new Error('decode failed')),
      encode: vi.fn(),
    };
    const result = await prepareNewsletterImage(file('broken.jpg', 'image/jpeg'), codec);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain('could not be opened');
  });
});
