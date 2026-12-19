import { signedEmailInlineUrl } from '../../../lib/signed-download';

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
