import { ADDRESS_COUNTRIES } from '@common';

import type { PublicQuestion } from '../../../shared/components/public-page/public-field';

/** Which public page: an event RSVP (/e/:slug) or a volunteer signup (/v/:slug). */
export type PublicEventKind = 'event' | 'volunteer';

const FIELD_LABELS: Record<string, string> = {
  first_name: 'First name',
  last_name: 'Last name',
  mobile: 'Phone number',
  street1: 'Street address',
  city: 'City',
  state: 'State / province',
  zip: 'Zip / postal code',
  country: 'Country',
  notes: 'Message',
};

const COUNTRY_OPTIONS = ADDRESS_COUNTRIES.map(({ code, name }) => ({ value: code, label: name }));

/**
 * The signup form's questions, from the event's legacy string[] config ("mobile:required").
 * Email is always present and required — it is the identity key server-side.
 */
export function publicSignupQuestions(raw: readonly unknown[]): PublicQuestion[] {
  const enabled = new Map<string, boolean>();
  for (const entry of raw) {
    if (typeof entry !== 'string') continue;
    const required = entry.endsWith(':required');
    const key = required ? entry.slice(0, -':required'.length) : entry;
    if (key && key !== 'email') enabled.set(key, required);
  }

  const fields: PublicQuestion[] = [];
  const push = (key: string): void => {
    if (!enabled.has(key)) return;
    const type = key === 'notes' ? 'area' : key === 'country' ? 'select' : 'text';
    const options = key === 'country' ? COUNTRY_OPTIONS : undefined;
    fields.push({ key, label: FIELD_LABELS[key] ?? key, required: enabled.get(key) === true, type, options });
  };

  push('first_name');
  push('last_name');
  fields.push({ key: 'email', label: 'Email address', required: true, type: 'text' });
  for (const key of ['mobile', 'street1', 'city', 'state', 'zip', 'country', 'notes']) {
    push(key);
  }
  return fields;
}
