import { describe, expect, it } from 'vitest';

import { paidAmountQuery, readPaidAmount } from './paid-amount-link';

const form = { tenantSlug: 'riverton', formSlug: 'give' };

function linkFor(cents: number): {
  tenantSlug: string;
  formSlug: string;
  paid: string | undefined;
  sig: string | undefined;
} {
  const query = new URLSearchParams(paidAmountQuery({ ...form, cents }));
  return { ...form, paid: query.get('paid') ?? undefined, sig: query.get('sig') ?? undefined };
}

describe('the amount in the address of the donation thank-you page', () => {
  it('is read back from the link we made', () => {
    expect(readPaidAmount(linkFor(5000))).toBe(5000);
  });

  it('is ignored when the amount, the form or the organization was changed', () => {
    const link = linkFor(5000);
    expect(readPaidAmount({ ...link, paid: '900000' })).toBeNull();
    expect(readPaidAmount({ ...link, formSlug: 'other' })).toBeNull();
    expect(readPaidAmount({ ...link, tenantSlug: 'someone-else' })).toBeNull();
  });

  it('is ignored when it is missing or not signed', () => {
    expect(readPaidAmount({ ...form, paid: undefined, sig: undefined })).toBeNull();
    expect(readPaidAmount({ ...form, paid: '5000', sig: undefined })).toBeNull();
    expect(readPaidAmount({ ...form, paid: '5000', sig: 'x' })).toBeNull();
  });
});
