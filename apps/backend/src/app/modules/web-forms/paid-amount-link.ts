import { createHmac, timingSafeEqual } from 'node:crypto';

import { env } from '../../../env';

/**
 * The amount of a gift in the address of the thank-you page. The page has no session and no answer from
 * Stripe yet, so the address says what was charged. It is signed: otherwise anybody could write a link
 * to an organization's own thank-you page with an amount they made up.
 */

export interface PaidAmount {
  tenantSlug: string;
  formSlug: string;
  cents: number;
}

function signatureOf({ tenantSlug, formSlug, cents }: PaidAmount): string {
  return createHmac('sha256', env.sharedSecret)
    .update(`donation-thanks:${JSON.stringify([tenantSlug, formSlug, cents])}`)
    .digest('base64url');
}

/** The query parameters to add to the thank-you address. */
export function paidAmountQuery(paid: PaidAmount): string {
  return `paid=${paid.cents}&sig=${signatureOf(paid)}`;
}

/** The amount in cents, or null when it is missing or was changed. */
export function readPaidAmount(link: {
  tenantSlug: string;
  formSlug: string;
  paid: string | undefined;
  sig: string | undefined;
}): number | null {
  if (typeof link.paid !== 'string' || typeof link.sig !== 'string' || !/^\d{1,9}$/.test(link.paid)) return null;
  const cents = Number(link.paid);
  const expected = Buffer.from(signatureOf({ tenantSlug: link.tenantSlug, formSlug: link.formSlug, cents }));
  const given = Buffer.from(link.sig);
  return expected.length === given.length && timingSafeEqual(expected, given) ? cents : null;
}
