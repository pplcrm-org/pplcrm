import type { WorkspaceCurrency } from '../../../../../../../libs/common/src';
import {
  FORM_NEWS_FIELD,
  isWithinOnlineDonationLimits,
  onlineDonationAmountMessage,
  parseDonationAmountCents,
} from '../../../../../../../libs/common/src';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import type { Selectable } from 'kysely';
import {
  ANSWER_KEY_ALIASES,
  fitPersonName,
  fitPhone,
  parsePublicSubmission,
  readAnswer,
} from '../../../lib/public-submission';
import { BadRequestError } from '../../../errors/app-errors';
import { splitTurnstileToken } from '../../../lib/turnstile';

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

/** Bot trap. Never a real answer, never stored, never counted as a configured field. */
export const HONEYPOT_FIELD = '_hp';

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
 * the other accepted spellings of each (an older embed sends `firstName`), so a submission cannot
 * reach a field the form does not render — which is what previously let a signup form with no
 * address inputs carry a full address.
 */
export function allowedPayloadKeys(formType: unknown, fieldArray: readonly unknown[]): Set<string> {
  // Email is the identity key on every form and the honeypot is always accepted (and always
  // discarded), so both are allowed regardless of what the field list says.
  const allowed = new Set<string>(['email', HONEYPOT_FIELD]);

  const allow = (key: string): void => {
    const trimmed = key.trim();
    if (!trimmed) return;
    allowed.add(trimmed);
    for (const alias of ANSWER_KEY_ALIASES[trimmed] ?? []) allowed.add(alias);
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
      first_name: 'First name',
      last_name: 'Last name',
      full_name: 'Full name',
      mobile: 'Phone number',
      notes: 'Message',
      street1: 'Street address',
      city: 'City',
      state: 'State / province',
      zip: 'Zip / postal code',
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
      if (!readAnswer(payload, field.name)) {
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
  const firstName = readAnswer(payload, 'first_name');
  const lastName = readAnswer(payload, 'last_name');
  if (!firstName || !lastName) {
    throw new BadRequestError('First name and last name are required for donations.');
  }

  const street1 = readAnswer(payload, 'street1');
  const city = readAnswer(payload, 'city');
  const zip = readAnswer(payload, 'zip');
  const country = readAnswer(payload, 'country');
  const state = readAnswer(payload, 'state');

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
  const amountText = readAnswer(payload, isRecurring ? 'monthly_amount' : 'amount');
  const parsedCents = parseDonationAmountCents(amountText, currency);
  if (parsedCents === null || !isWithinOnlineDonationLimits(parsedCents)) {
    throw new BadRequestError(onlineDonationAmountMessage(currency));
  }
  return parsedCents;
}

/**
 * Gather submission fields. New-model forms collect a single `full_name`; split it on the
 * last space so the person record still gets a first/last name. Names and the phone number are cut
 * to what a person record allows; the stored answers keep what the visitor typed.
 */
export function gatherContactFields(payload: Readonly<SubmissionPayload>): SubmissionContact {
  let firstName = readAnswer(payload, 'first_name');
  let lastName = readAnswer(payload, 'last_name');
  if (!firstName && !lastName) {
    const fullName = readAnswer(payload, 'full_name');
    const lastSpace = fullName.lastIndexOf(' ');
    if (lastSpace === -1) {
      firstName = fullName;
    } else {
      firstName = fullName.slice(0, lastSpace);
      lastName = fullName.slice(lastSpace + 1);
    }
  }
  return {
    firstName: fitPersonName(firstName),
    lastName: fitPersonName(lastName),
    mobile: fitPhone(readAnswer(payload, 'mobile')),
    notes: readAnswer(payload, 'notes') || null,
  };
}

/** A field of the form by its key, switched on or not. Undefined when the form does not have it. */
function findField(fieldArray: readonly unknown[], key: string): { on: boolean } | undefined {
  for (const field of fieldArray) {
    if (typeof field === 'object' && field !== null && 'key' in field && field.key === key) {
      return { on: 'on' in field && field.on === true };
    }
  }
  return undefined;
}

/** A single box posts 'yes' from our own pages; a form pasted elsewhere can post the browser's 'on'. */
function isTicked(payload: Readonly<SubmissionPayload>, key: string): boolean {
  return ['yes', 'true', 'on', '1'].includes((payload[key] ?? '').trim().toLowerCase());
}

/**
 * Whether the submission asks for a yard sign. The field must be switched ON on this form (a
 * stale embed's stray key is not a request), and the checkbox posts 'yes'.
 */
export function isYardSignRequested(fieldArray: readonly unknown[], payload: Readonly<SubmissionPayload>): boolean {
  return findField(fieldArray, 'yard_sign')?.on === true && isTicked(payload, 'yard_sign');
}

/**
 * Whether sending the form is consent to the organization's email. It is, unless the form asks with
 * `FORM_NEWS_FIELD`: then only a tick is, and nobody consents while that field is switched off.
 */
export function consentsToEmail(fieldArray: readonly unknown[], payload: Readonly<SubmissionPayload>): boolean {
  const question = findField(fieldArray, FORM_NEWS_FIELD.key);
  return question === undefined || (question.on && isTicked(payload, FORM_NEWS_FIELD.key));
}
