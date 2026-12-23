import { createHash } from 'node:crypto';
import { TRPCError } from '@trpc/server';
import type { z } from 'zod';
import { emailSchema, FormSubmissionPayloadObj } from '@common';

import { checkDurableRateLimit, consumeRateLimit } from './durable-rate-limiter';

type SubmissionAnswers = z.infer<typeof FormSubmissionPayloadObj>;

const HOUR_MS = 60 * 60 * 1000;

// Registrations and sign-ups one internet address may send to one workspace. Higher than the web form
// limit (30) because everyone at a venue can share one address.
const SIGNUPS_PER_ADDRESS_PER_HOUR = 60;

/** "Thank you for your submission" emails one person can be sent in a day by one workspace's forms. */
export const FORM_THANK_YOU_EMAILS_PER_DAY = 3;

/** "Confirm your subscription" emails one person can be sent in a day by one workspace's forms. */
const CONFIRMATION_LINKS_PER_DAY = 3;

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
