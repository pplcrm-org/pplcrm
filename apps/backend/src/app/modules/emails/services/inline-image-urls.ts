import { signedEmailInlineUrl } from '../../../lib/signed-download';

/**
 * An image of a sanitized body that names an attachment by its Content-ID. The sender chooses both, and
 * the sanitizer always writes attributes in double quotes. A single quote is therefore part of the value:
 * read as its end, the rest of the value would become attributes of the element.
 */
const CID_IMAGE = /(\ssrc=")cid:([^"]*)"/gi;

/** A Content-ID as it is compared: as written in HTML, and without regard to upper and lower case. */
function cidKey(cid: string): string {
  return cid.replace(/&/g, '&amp;').toLowerCase();
}

/** Whether a Content-ID is one that the body shows as an image. The body is read once. */
export function shownContentIds(html: string): (cid: string) => boolean {
  const shown = new Set(Array.from(html.matchAll(CID_IMAGE), (match) => (match[2] ?? '').toLowerCase()));
  return (cid) => shown.has(cidKey(cid));
}

/** Point the images of a sanitized body that belong to this email's own attachments at our download address. */
export function linkInlineImages(html: string, opts: { apiUrl: string; emailId: string; cids: string[] }): string {
  const known = new Map(opts.cids.map((cid) => [cidKey(cid), cid.replace(/&/g, '&amp;')]));
  return html.replace(CID_IMAGE, (match, attribute: string, written: string) => {
    const cid = known.get(written.toLowerCase());
    return cid === undefined ? match : `${attribute}${opts.apiUrl}/api/emails/${opts.emailId}/attachments/cid/${cid}"`;
  });
}

/**
 * Give every inline image in a stored body a short-lived signed address.
 *
 * The ingester stores `src="<api>/api/emails/<id>/attachments/cid/<cid>"` without a token, and a
 * browser loading an `<img>` cannot send the app's Authorization header, so that address alone is
 * refused. Signing happens on every read because a stored token would expire. Only addresses of this
 * email are touched; the host is replaced, so a body stored under an older API host still works.
 *
 * Expects sanitized HTML: the sanitizer always writes attributes in double quotes.
 */
export function signInlineImageUrls(html: string, opts: { apiUrl: string; emailId: string; tenantId: string }): string {
  const { apiUrl, emailId, tenantId } = opts;
  if (!/^\d+$/.test(emailId)) return html;
  const stored = new RegExp(`(\\ssrc=")https?://[^/"]+/api/emails/${emailId}/attachments/cid/([^"]+)"`, 'gi');
  return html.replace(stored, (_match, attribute: string, rawCid: string) => {
    const cid = rawCid.replace(/&amp;/g, '&');
    return `${attribute}${apiUrl}${signedEmailInlineUrl(emailId, cid, tenantId)}"`;
  });
}
