import { createHash } from 'node:crypto';
import { TRPCError } from '@trpc/server';
import type { z } from 'zod';
import { emailSchema, FormSubmissionPayloadObj, PERSON_NAME_MAX_LENGTH, PHONE_MAX_LENGTH } from '@common';

import { ForbiddenError } from '../errors/app-errors';
import { checkDurableRateLimit, consumeRateLimit } from './durable-rate-limiter';

/** The answers of a public submission, as `parsePublicSubmission` returns them. */
export type SubmissionAnswers = z.infer<typeof FormSubmissionPayloadObj>;

const HOUR_MS = 60 * 60 * 1000;

// Registrations and sign-ups one internet address may send to one workspace. Higher than the web form
// limit (30) because everyone at a venue can share one address.
const SIGNUPS_PER_ADDRESS_PER_HOUR = 60;

/** "Thank you for your submission" emails one person can be sent in a day by one workspace's forms. */
export const FORM_THANK_YOU_EMAILS_PER_DAY = 3;

/** "Confirm your subscription" emails one person can be sent in a day by one workspace's forms. */
const CONFIRMATION_LINKS_PER_DAY = 3;

/** A public form, donation page or event registration that takes nothing more, because its campaign is archived. */
export class PublicPageClosedError extends ForbiddenError {
  constructor(
    /** The heading of the page that tells a visitor so. */
    public readonly heading: string,
    public readonly detail: string,
  ) {
    super(`${heading}. ${detail}`);
  }
}

/**
 * The answers of an anonymous submission: at most 60 short texts. The routes declare the body as
 * `Record<string, string>`, which nothing checks when the server runs.
 */
export function parsePublicSubmission(body: unknown): SubmissionAnswers {
  const parsed = FormSubmissionPayloadObj.safeParse(body ?? {});
  if (parsed.success) return parsed.data;
  throw new TRPCError({
    code: 'BAD_REQUEST',
    message: parsed.error.issues[0]?.message ?? 'That submission could not be accepted.',
  });
}

/**
 * Every spelling a public page accepts for one answer, the field's own key first unless another
 * spelling wins. The only such table: the filter that drops unknown keys, the check of required
 * fields and the reading of an answer all use it, so an accepted spelling can never fail as missing.
 */
export const ANSWER_KEY_ALIASES: Readonly<Record<string, readonly string[]>> = {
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

/** One answer, trimmed: the first accepted spelling that is not blank. '' when there is none. */
export function readAnswer(answers: Readonly<Record<string, string>>, key: string): string {
  for (const spelling of ANSWER_KEY_ALIASES[key] ?? [key]) {
    const value = (answers[spelling] ?? '').trim();
    if (value) return value;
  }
  return '';
}

/**
 * The phone number of a submission, cut to the length a person record allows. Staff save that record
 * whole, so a longer number would block every later edit of the person. The number comes first and a
 * remark after it, so the end is what can be spared. For forms, event and volunteer sign-ups.
 */
export function fitPhone(value: string | null | undefined): string | null {
  return fitText(value, PHONE_MAX_LENGTH);
}

/** A first or last name of a submission, cut to the length a person record allows, for the same reason. */
export function fitPersonName(value: string | null | undefined): string | null {
  return fitText(value, PERSON_NAME_MAX_LENGTH);
}

/** The first half of a character that is two long, such as an emoji, left at the end by a cut. */
const HALF_CHARACTER_AT_END = /[\uD800-\uDBFF]$/;

/**
 * The trimmed text, at most `maxLength` characters of it. Null when it is blank. Never ends in half an
 * emoji: the database refuses such a text in a job, and the submission would be lost.
 */
export function fitText(value: string | null | undefined, maxLength: number): string | null {
  return (value ?? '').trim().slice(0, maxLength).replace(HALF_CHARACTER_AT_END, '').trim() || null;
}

/** The email address of a submission, which decides whose record it belongs to. */
export function requireSubmissionEmail(answers: SubmissionAnswers): string {
  const email = answers['email']?.trim();
  if (!email) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Email address is required.' });
  if (!emailSchema.safeParse(email).success) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Enter a valid email address.' });
  }
  return email;
}

/** Counted in the database, so a restart does not reset it. */
export async function checkSignupLimit(
  kind: 'event-rsvp' | 'volunteer-signup',
  tenantId: string,
  clientIp: string,
): Promise<void> {
  await checkDurableRateLimit(
    `${kind}:${tenantId}:${clientIp}`,
    SIGNUPS_PER_ADDRESS_PER_HOUR,
    HOUR_MS,
    'Too many registrations came from this internet connection. Please try again in an hour.',
  );
}

/**
 * Whether this submission may send a thank-you email. Anyone can type someone else's address into a
 * form, so without this a script could fill that person's inbox. The submission itself is still saved.
 */
export async function mayThankSubmitter(tenantId: string, email: string): Promise<boolean> {
  return countEmailToAddress('form-thank-you', tenantId, email, FORM_THANK_YOU_EMAILS_PER_DAY);
}

/**
 * Whether this submission may send the double opt-in link, for the same reason. Counted separately, so
 * that thank-you emails cannot use up the link someone needs to confirm.
 */
export async function maySendConfirmationLink(tenantId: string, email: string): Promise<boolean> {
  return countEmailToAddress('form-confirm-link', tenantId, email, CONFIRMATION_LINKS_PER_DAY);
}

/** Counts one email to this address against the workspace's daily limit, and says whether it is within it. */
async function countEmailToAddress(kind: string, tenantId: string, email: string, perDay: number): Promise<boolean> {
  const address = createHash('sha256').update(email.toLowerCase()).digest('hex');
  const { allowed } = await consumeRateLimit(`${kind}:${tenantId}:${address}`, perDay, 24 * HOUR_MS);
  return allowed;
}
