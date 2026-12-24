/** How a browser should offer a contact detail on a page the public fills in. */
export interface ContactFieldInput {
  /** The browser's autofill value, or null for a question it cannot know the answer to. */
  autocomplete: string | null;
  /** Decides the keyboard a phone shows. */
  type: 'text' | 'email' | 'tel';
}

const CONTACT_FIELD_INPUTS: Readonly<Record<string, ContactFieldInput>> = {
  city: { type: 'text', autocomplete: 'address-level2' },
  country: { type: 'text', autocomplete: 'country' },
  email: { type: 'email', autocomplete: 'email' },
  first_name: { type: 'text', autocomplete: 'given-name' },
  full_name: { type: 'text', autocomplete: 'name' },
  last_name: { type: 'text', autocomplete: 'family-name' },
  mobile: { type: 'tel', autocomplete: 'tel' },
  state: { type: 'text', autocomplete: 'address-level1' },
  street1: { type: 'text', autocomplete: 'address-line1' },
  zip: { type: 'text', autocomplete: 'postal-code' },
};

const OTHER_QUESTION: ContactFieldInput = { type: 'text', autocomplete: null };

/** The input for a form field, by its key. The public form, the event page and the donation page share it. */
export function contactFieldInput(key: string): ContactFieldInput {
  return Object.hasOwn(CONTACT_FIELD_INPUTS, key) ? (CONTACT_FIELD_INPUTS[key] ?? OTHER_QUESTION) : OTHER_QUESTION;
}
