import { ADDRESS_MAX_LENGTH } from '@common';

import { BadRequestError } from '../errors/app-errors';
import { appendNote } from './append-note';
import { fitPersonName, fitPhone, fitText, readAnswer } from './public-submission';

const REQUIRED_SUFFIX = ':required';

const ADDRESS_PARTS = ['street1', 'city', 'state', 'zip', 'country'] as const;

/** The fields the page can show, with its labels (FIELD_LABELS in apps/frontend/.../events/ui/public-event.ts). */
const FIELD_LABELS: Readonly<Record<string, string>> = {
  first_name: 'First name',
  last_name: 'Last name',
  mobile: 'Mobile / phone',
  street1: 'Street address',
  city: 'City',
  state: 'State / province',
  zip: 'Zip / postal code',
  country: 'Country',
  notes: 'Notes / message',
};

/** What a visitor answered on a public event page or volunteer page. */
export interface PublicEventAnswers {
  firstName: string | null;
  lastName: string | null;
  mobile: string | null;
  notes: string | null;
  /** The address parts they gave, by field. Null when there are none, or the event asks for none. */
  address: Readonly<Record<string, string>> | null;
}

/**
 * The answers to the fields an event asks for (`mobile` or `mobile:required`; none stored means the
 * usual name, email, mobile and notes, all optional). Throws `BadRequestError` when a required one is
 * missing: the page checks this too, but only in the browser. A stored field that the page cannot show
 * is never required, because no visitor could fill it in.
 */
export function readPublicEventAnswers(
  submitted: Readonly<Record<string, string>>,
  eventFields: readonly string[] | null,
): PublicEventAnswers {
  const fields = eventFields ?? [];
  for (const field of fields) {
    if (!field.endsWith(REQUIRED_SUFFIX)) continue;
    const key = field.slice(0, -REQUIRED_SUFFIX.length);
    const label = FIELD_LABELS[key];
    if (label && !readAnswer(submitted, key)) throw new BadRequestError(`${label} is required.`);
  }

  const asked = new Set(fields.map((field) => field.replace(REQUIRED_SUFFIX, '')));
  const address: Record<string, string> = {};
  for (const part of ADDRESS_PARTS) {
    const value = asked.has(part) ? fitText(readAnswer(submitted, part), ADDRESS_MAX_LENGTH[part]) : null;
    if (value) address[part] = value;
  }

  return {
    firstName: fitPersonName(readAnswer(submitted, 'first_name')),
    lastName: fitPersonName(readAnswer(submitted, 'last_name')),
    mobile: fitPhone(readAnswer(submitted, 'mobile')),
    notes: readAnswer(submitted, 'notes') || null,
    address: Object.keys(address).length > 0 ? address : null,
  };
}

/**
 * The notes of the registration or shift of a contact who was there already. The address they gave is
 * added here, because it does not change their record and staff would otherwise never see it.
 */
export function notesWithAddress({ address, notes }: PublicEventAnswers): string | null {
  if (!address) return notes;
  const parts = ADDRESS_PARTS.map((part) => address[part]).filter(Boolean);
  return appendNote(notes, `Address given: ${parts.join(', ')}`);
}
