import {
  NEWSLETTER_IMAGE_MAX_BYTES,
  NEWSLETTER_IMAGE_MAX_WIDTH,
  isNewsletterImageType,
  newsletterImageSizeRefusal,
  newsletterImageTypeRefusal,
  type NewsletterImageType,
} from '@common';

/**
 * Gets a picked file ready to become a newsletter image, before anything is uploaded.
 *
 * - Only JPEG, PNG and GIF are accepted (mail clients do not reliably show other formats).
 * - JPEG and PNG are always re-encoded through a canvas. That removes EXIF, XMP and text metadata
 *   (phone photos carry GPS coordinates, and the image will be publicly readable by address),
 *   applies the camera's rotation so the picture is the right way up, and shrinks anything wider
 *   than NEWSLETTER_IMAGE_MAX_WIDTH. If the result is still over NEWSLETTER_IMAGE_MAX_BYTES it is
 *   shrunk further until it fits.
 * - GIFs are passed through unchanged: re-encoding would drop their animation. A GIF over the
 *   limit is refused. The GIF format has no EXIF block.
 */

export type PreparedImage = { ok: true; file: File } | { ok: false; message: string };

/** The browser operations used, injectable so specs can run without a real canvas. */
export interface ImageCodec {
  /** Decode with the file's rotation applied; returns the pixel size and a draw function. */
  decode(file: File): Promise<DecodedImage>;
  /** Draw at the given size and encode; resolves null when the browser cannot encode. */
  encode(
    image: DecodedImage,
    width: number,
    height: number,
    type: NewsletterImageType,
    quality: number,
  ): Promise<Blob | null>;
}

export interface DecodedImage {
  readonly width: number;
  readonly height: number;
  /** The decoded bitmap; opaque to this module. */
  readonly source: CanvasImageSource;
  close(): void;
}

const JPEG_QUALITY_STEPS = [0.85, 0.72] as const;
/** Each further shrink keeps this share of the width. */
const SHRINK_FACTOR = 0.8;
/** Narrower than this is too small to be worth sending; refuse instead. */
const MIN_WIDTH = 320;

const EXTENSION_FOR: Record<NewsletterImageType, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
};

export const browserImageCodec: ImageCodec = {
  async decode(file: File): Promise<DecodedImage> {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    return { width: bitmap.width, height: bitmap.height, source: bitmap, close: () => bitmap.close() };
  },
  encode(image, width, height, type, quality): Promise<Blob | null> {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) return Promise.resolve(null);
    if (type === 'image/jpeg') {
      // JPEG has no transparency: paint white first so transparent edges do not turn black.
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, width, height);
    }
    context.drawImage(image.source, 0, 0, width, height);
    return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
  },
};

/** The type of a picked file, from what the browser reports. The server checks the bytes again. */
function pickedType(file: File): NewsletterImageType | null {
  const type = file.type.toLowerCase();
  if (type === 'image/jpg' || type === 'image/pjpeg') return 'image/jpeg';
  return isNewsletterImageType(type) ? type : null;
}

/** `photo.jpeg` → `photo.jpg`, so the stored name matches what was encoded. */
function renamed(name: string, type: NewsletterImageType): string {
  const base = name.replace(/\.[^.]*$/, '') || 'image';
  return `${base}.${EXTENSION_FOR[type]}`;
}

export async function prepareNewsletterImage(
  file: File,
  codec: ImageCodec = browserImageCodec,
): Promise<PreparedImage> {
  const type = pickedType(file);
  if (!type) return { ok: false, message: newsletterImageTypeRefusal(file.name) };

  if (type === 'image/gif') {
    return file.size > NEWSLETTER_IMAGE_MAX_BYTES
      ? { ok: false, message: newsletterImageSizeRefusal(file.name, file.size) }
      : { ok: true, file };
  }

  let image: DecodedImage;
  try {
    image = await codec.decode(file);
  } catch {
    return {
      ok: false,
      message: `“${file.name}” could not be opened as an image. Try saving it again as JPEG or PNG.`,
    };
  }

  try {
    let width = Math.min(image.width, NEWSLETTER_IMAGE_MAX_WIDTH);
    let smallest: Blob | null = null;
    // Try the full allowed width first, then narrower, stopping at MIN_WIDTH.
    for (;;) {
      const height = Math.max(1, Math.round((image.height * width) / image.width));
      const qualities = type === 'image/jpeg' ? JPEG_QUALITY_STEPS : [1];
      for (const quality of qualities) {
        const blob = await codec.encode(image, width, height, type, quality);
        if (!blob) {
          return { ok: false, message: `“${file.name}” could not be prepared in this browser. Try another browser.` };
        }
        if (blob.size <= NEWSLETTER_IMAGE_MAX_BYTES) {
          return { ok: true, file: new File([blob], renamed(file.name, type), { type }) };
        }
        smallest = blob;
      }
      if (width <= MIN_WIDTH) break;
      width = Math.max(MIN_WIDTH, Math.round(width * SHRINK_FACTOR));
    }
    return { ok: false, message: newsletterImageSizeRefusal(file.name, smallest?.size ?? file.size) };
  } finally {
    image.close();
  }
}
