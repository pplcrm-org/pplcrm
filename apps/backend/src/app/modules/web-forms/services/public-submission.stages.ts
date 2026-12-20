import type { WorkspaceCurrency } from '../../../../../../../libs/common/src';
import {
  isWithinOnlineDonationLimits,
  onlineDonationAmountMessage,
  parseDonationAmountCents,
} from '../../../../../../../libs/common/src';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import type { Selectable } from 'kysely';
import { parsePublicSubmission } from '../../../lib/public-submission';
import { BadRequestError } from '../../../errors/app-errors';
import { splitTurnstileToken } from '../turnstile';

/**
 * The stages of a public form submission that read and compute but do no I/O: no query, no write,
 * no rate-limit counter, no log line. `PublicSubmissionService.submitFormPublic` calls them in
 * order, between the stages that do touch the database. Several throw; each says which error.
 */

/** The answers of one public submission: text values by field key. */
export type SubmissionPayload = Record<string, string>;

/** The submitter's contact details as the person record stores them. */
export interface SubmissionContact {
  firstName: string | null;
  lastName: string | null;
  mobile: string | null;
  notes: string | null;
}

/** The address a submission carries. Every part is trimmed, and '' when it was not sent. */
export interface SubmissionAddress {
  street1: string;
  city: string;
  state: string;
  zip: string;
  country: string;
  /** True when at least one part is not empty. */
  hasAddress: boolean;
}

/** Bot trap. Never a real answer, never stored, never counted as a configured field. */
export const HONEYPOT_FIELD = '_hp';

/**
 * Alternative payload spellings accepted for one configured field key. This mirrors the alias
 * handling in `getPayloadValue` — a form that configures `first_name` also accepts `firstName`
 * from an older embed. A key that no configured field claims is dropped before anything reads it.
 */
const PAYLOAD_KEY_ALIASES: Record<string, readonly string[]> = {
  amount: ['amount', 'donation_amount'],
  country: ['country', 'residency_country'],
  first_name: ['first_name', 'firstName'],
  full_name: ['full_name', 'name'],
  last_name: ['last_name', 'lastName'],
  mobile: ['mobile', 'phone'],
  monthly_amount: ['monthly_amount', 'amount', 'donation_amount'],
  name: ['full_name', 'name'],
  notes: ['notes', 'message'],
  state: ['state', 'province', 'residency_province'],
  street1: ['street1', 'street_address'],
  zip: ['zip', 'postal_code'],
};

/**
 * Fields the server-rendered donation page always renders regardless of the form's stored
 * `fields`, so they must be accepted even though they are not in that list. Kept in step with
 * `DONATION_REQUIRED_FIELDS` in routes/web-forms-public.route.ts.
 */
const DONATION_ALWAYS_FIELDS = [
  'first_name',
  'last_name',
  'street1',
  'city',
  'state',
  'zip',
  'country',
  'amount',
  'monthly_amount',
] as const;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function isDonationType(formType: unknown): boolean {
  return formType === 'donation' || formType === 'recurring_donation';
}

/**
 * Takes the bot-check token out of the raw body and bounds what is left (number of answers, key
 * length, answer length). Throws the BAD_REQUEST of `parsePublicSubmission` for a malformed or
 * oversized body.
 */
export function shapeSubmissionBody(rawBody: unknown): {
  turnstileToken: string;
  submittedValues: ReturnType<typeof parsePublicSubmission>;
} {
  const { token: turnstileToken, answers } = splitTurnstileToken(rawBody ?? {});
  const submittedValues = parsePublicSubmission(answers);
  return { turnstileToken, submittedValues };
}

/**
 * The form's stored `fields` as an array. Supports both the legacy string[] shape
 * ("mobile:required") used by donation/older forms and the new-model FormField[] objects
 * ({ key, on, required, label }). A stored string that is not JSON makes `JSON.parse` throw.
 */
export function parseConfiguredFields(fields: Selectable<Models['web_forms']>['fields']): unknown[] {
  const rawFields: unknown = fields
    ? Array.isArray(fields)
      ? fields
      : JSON.parse(String(fields))
    : ['first_name', 'last_name', 'email', 'mobile', 'notes'];
  const fieldArray: unknown[] = Array.isArray(rawFields) ? rawFields : [];
  return fieldArray;
}

/**
 * Every payload key this form will read. Built from the form's own configured field list plus
 * the alias spellings of each, so a submission cannot reach a field the form does not render —
 * which is what previously let a signup form with no address inputs carry a full address.
 */
export function allowedPayloadKeys(formType: unknown, fieldArray: readonly unknown[]): Set<string> {
  // Email is the identity key on every form and the honeypot is always accepted (and always
  // discarded), so both are allowed regardless of what the field list says.
  const allowed = new Set<string>(['email', HONEYPOT_FIELD]);

  const allow = (key: string): void => {
    const trimmed = key.trim();
    if (!trimmed) return;
    allowed.add(trimmed);
    for (const alias of PAYLOAD_KEY_ALIASES[trimmed] ?? []) allowed.add(alias);
  };

  for (const raw of fieldArray) {
    // Legacy string[] shape used by donation and older forms ("mobile:required").
    if (typeof raw === 'string') allow(raw.replace(/:required$/, ''));
    // New FormField[] shape. Keys of fields switched off are still accepted: `on` controls what
    // the page renders, and rejecting a stale embed's answer would be a silent data loss.
    else if (isRecord(raw) && typeof raw['key'] === 'string') allow(raw['key']);
  }

  if (isDonationType(formType)) {
    for (const key of DONATION_ALWAYS_FIELDS) allow(key);
  }
  return allowed;
}

/**
 * The submitted answers with every key the form does not define dropped. Silently, not with an
 * error: a stale embed carrying an extra hidden input is not an attack, and an error here would
 * tell a probe which keys a form accepts.
 */
export function keepConfiguredAnswers(
  submittedValues: Readonly<Record<string, string>>,
  formType: unknown,
  fieldArray: readonly unknown[],
): SubmissionPayload {
  const allowedKeys = allowedPayloadKeys(formType, fieldArray);
  const payload: Record<string, string> = {};
  for (const [key, value] of Object.entries(submittedValues)) {
    if (allowedKeys.has(key)) payload[key] = value;
  }
  return payload;
}

/** One answer by its configured key, trimmed, accepting the alias spellings of that key. '' when absent. */
export function getPayloadValue(payload: Readonly<SubmissionPayload>, key: string): string {
  let value: string;
  if (key === 'first_name') value = payload['first_name'] || payload['firstName'] || '';
  else if (key === 'last_name') value = payload['last_name'] || payload['lastName'] || '';
  else if (key === 'full_name' || key === 'name') value = payload['full_name'] || payload['name'] || '';
  else if (key === 'street1') value = payload['street1'] || payload['street_address'] || '';
  else if (key === 'zip') value = payload['zip'] || payload['postal_code'] || '';
  else if (key === 'country') value = payload['country'] || payload['residency_country'] || '';
  else if (key === 'state') value = payload['state'] || payload['province'] || payload['residency_province'] || '';
  else value = payload[key] || '';
  return String(value).trim();
}

/**
 * Checks the fields a standard form marks as required. Does nothing for a donation form, whose
 * fixed fields `parseDonationDonorFields` checks. Throws `BadRequestError` ("<label> is required.")
 * for the first required field with no answer, in the order the form lists its fields.
 */
export function assertRequiredFieldsPresent(
  formType: string,
  fieldArray: readonly unknown[],
  payload: Readonly<SubmissionPayload>,
): void {
  // Validate user-configured required fields for standard forms
  if (formType !== 'donation' && formType !== 'recurring_donation') {
    const fieldLabels: Record<string, string> = {
      first_name: 'First Name',
      last_name: 'Last Name',
      full_name: 'Full name',
      mobile: 'Mobile / Phone',
      notes: 'Notes / Message',
      street1: 'Street Address',
      city: 'City',
      state: 'State / Province',
      zip: 'Zip / Postal Code',
      country: 'Country',
    };

    const requiredFields: { name: string; label: string }[] = [];
    for (const raw of fieldArray) {
      if (typeof raw === 'string') {
        if (raw.endsWith(':required')) {
          const name = raw.replace(':required', '');
          requiredFields.push({ name, label: fieldLabels[name] ?? name });
        }
      } else if (raw && typeof raw === 'object') {
        const obj = raw as { key?: string; on?: boolean; required?: boolean; label?: string };
        // Email is validated separately above; skip it here.
        if (obj.key && obj.key !== 'email' && obj.on && obj.required) {
          requiredFields.push({ name: obj.key, label: obj.label ?? fieldLabels[obj.key] ?? obj.key });
        }
      }
    }

    for (const field of requiredFields) {
      if (!getPayloadValue(payload, field.name)) {
        throw new BadRequestError(`${field.label} is required.`);
      }
    }
  }
}

/**
 * Checks the donor's name and address on a donation form and returns the country and state the
 * eligibility check and the checkout need. Throws `BadRequestError` when the name is incomplete,
 * and then when any part of the address is missing.
 */
export function parseDonationDonorFields(payload: Readonly<SubmissionPayload>): { country: string; state: string } {
  const firstName = (payload['first_name'] || payload['firstName'] || '').trim();
  const lastName = (payload['last_name'] || payload['lastName'] || '').trim();
  if (!firstName || !lastName) {
    throw new BadRequestError('First name and last name are required for donations.');
  }

  const street1 = (payload['street1'] || payload['street_address'] || '').trim();
  const city = (payload['city'] || '').trim();
  const zip = (payload['zip'] || payload['postal_code'] || '').trim();
  const country = (payload['country'] || payload['residency_country'] || '').trim();
  const state = (payload['state'] || payload['province'] || payload['residency_province'] || '').trim();

  if (!street1 || !city || !zip || !country || !state) {
    throw new BadRequestError(
      'Street address, city, state/province, zip/postal code, and country of residence are required for donations.',
    );
  }
  return { country, state };
}

/**
 * The donation amount in cents. A monthly form reads `monthly_amount` first. Throws
 * `BadRequestError` with the currency's amount message when the text is not an amount or is
 * outside the online donation limits.
 */
export function parseDonationAmount(
  payload: Readonly<SubmissionPayload>,
  isRecurring: boolean,
  currency: WorkspaceCurrency,
): number {
  const amountText =
    (isRecurring && payload['monthly_amount']) || payload['amount'] || payload['donation_amount'] || '';
  const parsedCents = parseDonationAmountCents(amountText, currency);
  if (parsedCents === null || !isWithinOnlineDonationLimits(parsedCents)) {
    throw new BadRequestError(onlineDonationAmountMessage(currency));
  }
  return parsedCents;
}

/**
 * Gather submission fields. New-model forms collect a single `full_name`; split it on the
 * last space so the person record still gets a first/last name.
 */
export function gatherContactFields(payload: Readonly<SubmissionPayload>): SubmissionContact {
  let firstName = payload['first_name'] || payload['firstName'] || null;
  let lastName = payload['last_name'] || payload['lastName'] || null;
  if (!firstName && !lastName) {
    const fullName = (payload['full_name'] || payload['name'] || '').trim();
    if (fullName) {
      const lastSpace = fullName.lastIndexOf(' ');
      if (lastSpace === -1) {
        firstName = fullName;
      } else {
        firstName = fullName.slice(0, lastSpace).trim();
        lastName = fullName.slice(lastSpace + 1).trim();
      }
    }
  }
  const mobile = payload['mobile'] || payload['phone'] || null;
  const notes = payload['notes'] || payload['message'] || null;
  return { firstName, lastName, mobile, notes };
}

/** The address parts of a submission, each accepting its alias spellings. */
export function readSubmittedAddress(payload: Readonly<SubmissionPayload>): SubmissionAddress {
  const street1 = (payload['street1'] || payload['street_address'] || '').trim();
  const city = (payload['city'] || '').trim();
  const zip = (payload['zip'] || payload['postal_code'] || '').trim();
  const country = (payload['country'] || payload['residency_country'] || '').trim();
  const state = (payload['state'] || payload['province'] || payload['residency_province'] || '').trim();

  const hasAddress = !!(street1 || city || zip || country || state);
  return { street1, city, state, zip, country, hasAddress };
}

/**
 * Whether the submission asks for a yard sign. The field must be switched ON on this form (a
 * stale embed's stray key is not a request), and the checkbox posts 'yes'.
 */
export function isYardSignRequested(fieldArray: readonly unknown[], payload: Readonly<SubmissionPayload>): boolean {
  const yardSignOn = fieldArray.some(
    (f) =>
      typeof f === 'object' &&
      f !== null &&
      (f as Record<string, unknown>)['key'] === 'yard_sign' &&
      (f as Record<string, unknown>)['on'] === true,
  );
  const yardSignChecked = ['yes', 'true', 'on', '1'].includes((payload['yard_sign'] ?? '').trim().toLowerCase());
  return yardSignOn && yardSignChecked;
}
