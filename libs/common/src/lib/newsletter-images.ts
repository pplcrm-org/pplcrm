/**
 * Images uploaded into a newsletter or automation email. Shared by the editor (which checks and
 * resizes a file before upload) and the backend (which checks it again and serves it publicly).
 *
 * The public address, `<API_URL>/api/newsletter-images/<publicId>.<ext>`, is written into sent
 * emails and can never change afterwards. Do not rename NEWSLETTER_IMAGE_ROUTE_PREFIX or the
 * extensions below.
 */

/** The only types accepted. Mail clients do not reliably show SVG, WebP, AVIF or HEIC. */
export const NEWSLETTER_IMAGE_EXTENSIONS = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
} as const;

export type NewsletterImageType = keyof typeof NEWSLETTER_IMAGE_EXTENSIONS;
export type NewsletterImageExtension = (typeof NEWSLETTER_IMAGE_EXTENSIONS)[NewsletterImageType];

export const NEWSLETTER_IMAGE_TYPES = Object.keys(NEWSLETTER_IMAGE_EXTENSIONS) as NewsletterImageType[];

/** Largest stored image. The editor resizes larger JPEG and PNG files to fit; GIFs are refused. */
export const NEWSLETTER_IMAGE_MAX_BYTES = 1024 * 1024;

/**
 * Width the editor resizes wider JPEG and PNG images down to: twice the 600px email body, so the
 * image stays sharp on high-density phone screens.
 */
export const NEWSLETTER_IMAGE_MAX_WIDTH = 1200;

/** Path prefix of the public route, mounted on the API host. Permanent: see the file comment. */
export const NEWSLETTER_IMAGE_ROUTE_PREFIX = '/api/newsletter-images';

/** 22 base64url characters: 16 random bytes. */
export const NEWSLETTER_IMAGE_PUBLIC_ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;

const ADDRESS_PATTERN = /\/api\/newsletter-images\/([A-Za-z0-9_-]{22})\.(?:jpg|png|gif)/g;

/** True for one of the three accepted types. */
export function isNewsletterImageType(value: string | null | undefined): value is NewsletterImageType {
  return value != null && Object.prototype.hasOwnProperty.call(NEWSLETTER_IMAGE_EXTENSIONS, value);
}

/** The public address of an image. `apiBaseUrl` is the backend's own origin (env API_URL). */
export function newsletterImageUrl(apiBaseUrl: string, publicId: string, contentType: NewsletterImageType): string {
  const base = apiBaseUrl.replace(/\/+$/, '');
  return `${base}${NEWSLETTER_IMAGE_ROUTE_PREFIX}/${publicId}.${NEWSLETTER_IMAGE_EXTENSIONS[contentType]}`;
}

/** Every distinct image public id whose address appears in the given HTML. */
export function extractNewsletterImagePublicIds(html: string | null | undefined): string[] {
  if (!html) return [];
  const ids = new Set<string>();
  for (const match of html.matchAll(ADDRESS_PATTERN)) {
    if (match[1]) ids.add(match[1]);
  }
  return [...ids];
}

/**
 * The image type named by a file's first bytes, or null when they are none of the three.
 * Needs at least the first 8 bytes.
 */
export function detectNewsletterImageType(head: Uint8Array): NewsletterImageType | null {
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg';
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (head.length >= png.length && png.every((byte, i) => head[i] === byte)) return 'image/png';
  // "GIF87a" or "GIF89a"
  if (
    head.length >= 6 &&
    head[0] === 0x47 &&
    head[1] === 0x49 &&
    head[2] === 0x46 &&
    head[3] === 0x38 &&
    (head[4] === 0x37 || head[4] === 0x39) &&
    head[5] === 0x61
  ) {
    return 'image/gif';
  }
  return null;
}

/** "1.4 MB" / "640 KB" for a user-facing message. */
export function formatImageSize(bytes: number): string {
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.max(1, Math.round(kb))} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

/** Message for a file that is not JPEG, PNG or GIF. */
export function newsletterImageTypeRefusal(filename: string): string {
  return (
    `“${filename}” can’t be used. Newsletter images must be JPEG, PNG or GIF, because many email ` +
    'programs don’t show other formats. Save it as JPEG or PNG and try again.'
  );
}

/** Message for a file still over the size limit (a GIF, or an image that would not shrink enough). */
export function newsletterImageSizeRefusal(filename: string, bytes: number): string {
  return (
    `“${filename}” is ${formatImageSize(bytes)}. Newsletter images can be at most ` +
    `${formatImageSize(NEWSLETTER_IMAGE_MAX_BYTES)} so they load quickly on phones. ` +
    'Make it smaller and try again.'
  );
}

/** Bytes the server reads from the start of an upload to check its type and metadata. */
export const NEWSLETTER_IMAGE_HEAD_BYTES = 64 * 1024;

const JPEG_SOS = 0xda;
const JPEG_APP1 = 0xe1;
const PNG_SIGNATURE_LENGTH = 8;
const PNG_METADATA_CHUNKS = new Set(['eXIf', 'tEXt', 'iTXt', 'zTXt']);

/** The byte at `index`, or 0 past the end (a truncated header then reads as "no marker"). */
function byteAt(bytes: Uint8Array, index: number): number {
  return bytes[index] ?? 0;
}

function ascii(bytes: Uint8Array, start: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(start, start + length));
}

/**
 * Whether the start of a JPEG or PNG carries EXIF, XMP or text metadata (camera details, GPS
 * location, editing history). The editor re-encodes every JPEG and PNG before upload, which drops
 * all of it, so a hit here means the file did not come through the editor.
 *
 * Reads only the header segments (JPEG: up to the start-of-scan marker; PNG: up to the first IDAT
 * chunk), where the formats place metadata. GIFs return false.
 */
export function hasImageMetadata(head: Uint8Array): boolean {
  const type = detectNewsletterImageType(head);
  if (type === 'image/jpeg') {
    let offset = 2;
    while (offset + 4 <= head.length && byteAt(head, offset) === 0xff) {
      const marker = byteAt(head, offset + 1);
      if (marker === JPEG_SOS) return false;
      const length = (byteAt(head, offset + 2) << 8) | byteAt(head, offset + 3);
      if (marker === JPEG_APP1) {
        const label = ascii(head, offset + 4, 29);
        if (label.startsWith('Exif') || label.startsWith('http://ns.adobe.com/xap')) return true;
      }
      offset += 2 + length;
    }
    return false;
  }
  if (type === 'image/png') {
    let offset = PNG_SIGNATURE_LENGTH;
    while (offset + 8 <= head.length) {
      const length =
        byteAt(head, offset) * 0x1000000 +
        (byteAt(head, offset + 1) << 16) +
        (byteAt(head, offset + 2) << 8) +
        byteAt(head, offset + 3);
      const name = ascii(head, offset + 4, 4);
      if (name === 'IDAT' || name === 'IEND') return false;
      if (PNG_METADATA_CHUNKS.has(name)) return true;
      offset += 12 + length;
    }
    return false;
  }
  return false;
}
