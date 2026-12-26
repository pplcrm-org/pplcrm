/** The addresses and numbers of a person that a merge may move to another field of the kept record. */
export const MERGED_CONTACT_FIELDS = ['email', 'email2', 'mobile', 'home_phone'] as const;
export type MergedContactField = (typeof MERGED_CONTACT_FIELDS)[number];

type ContactValues = { readonly [K in MergedContactField]?: string | null };

export interface ContactMergePlan {
  /** Values of the removed record that the kept record gets, and in which field. */
  moved: { from: MergedContactField; to: MergedContactField; value: string }[];
  /** Values of the removed record for which the kept record has no free field. They are deleted. */
  lost: { from: MergedContactField; value: string }[];
}

export function isMergedContactField(field: string): field is MergedContactField {
  return MERGED_CONTACT_FIELDS.some((contact) => contact === field);
}

export function sameEmail(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** Compares the digits alone, so "555-0100" and "5550100" are one number. */
export function samePhone(a: string, b: string): boolean {
  return a.replace(/\D/g, '') === b.replace(/\D/g, '');
}

/**
 * What a merge of two people does with their emails and phone numbers. The server merges by it and the
 * Duplicates page announces it, so the two cannot differ.
 *
 * A filled field of the kept record never changes. A first email goes to the first email field, or to the
 * free secondary one; a mobile number goes to the mobile field, or to the free home phone field. A second
 * email or a home phone fills only its own field: a second email may be somebody else's first email, and
 * two people cannot have the same first email.
 */
export function planContactMerge(kept: ContactValues, removed: ContactValues): ContactMergePlan {
  const result: Record<MergedContactField, string> = { email: '', email2: '', mobile: '', home_phone: '' };
  for (const field of MERGED_CONTACT_FIELDS) result[field] = (kept[field] ?? '').trim();
  const plan: ContactMergePlan = { moved: [], lost: [] };

  const place = (
    from: MergedContactField,
    fields: { first: MergedContactField; second: MergedContactField },
    same: (a: string, b: string) => boolean,
  ): void => {
    const value = (removed[from] ?? '').trim();
    if (!value) return;
    // The first field is filled even when the second one has the same value: letters and calls use the first.
    const fillsFirst = from === fields.first && !result[fields.first];
    if (!fillsFirst && [result[fields.first], result[fields.second]].some((has) => has && same(has, value))) return;
    const to = fillsFirst ? fields.first : fields.second;
    if (result[to]) {
      plan.lost.push({ from, value });
      return;
    }
    result[to] = value;
    plan.moved.push({ from, to, value });
  };

  const emails = { first: 'email', second: 'email2' } as const;
  place('email', emails, sameEmail);
  place('email2', emails, sameEmail);
  const phones = { first: 'mobile', second: 'home_phone' } as const;
  // The removed record's own home phone comes before its mobile number, which would only stand in for one.
  place('home_phone', phones, samePhone);
  place('mobile', phones, samePhone);
  return plan;
}
