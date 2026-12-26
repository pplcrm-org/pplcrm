import type { ZodError } from 'zod';

/**
 * Zod's own texts ("Invalid input: expected string, received undefined", "Too small: expected …") and
 * ours for ids that no person types ("Invalid ID format"). They describe the program, not what to
 * correct. The one text of this form that does help is the one for an email address.
 */
const NOT_WRITTEN_FOR_PEOPLE = /^(Invalid (?!email address$)|Too (big|small): |Unrecognized key)/;

/**
 * What to tell a person whose input was refused: the first message that one of our schemas gives for
 * it. Undefined when there is none, so that the client uses its general sentence.
 */
export function validationMessageFor(error: ZodError): string | undefined {
  return error.issues.find((issue) => issue.message && !NOT_WRITTEN_FOR_PEOPLE.test(issue.message))?.message;
}
