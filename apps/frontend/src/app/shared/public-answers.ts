import { emailSchema } from '@common';

/** Starts the id of every control on a public page, so that a field called e.g. "root" is not that id. */
const ID_PREFIX = 'answer-';

export const answerId = (key: string): string => `${ID_PREFIX}${key}`;
export const answerErrorId = (key: string): string => `${ID_PREFIX}${key}-error`;
export const answerHelpId = (key: string): string => `${ID_PREFIX}${key}-help`;

/** What is wrong with the answers on a public page, by field key. Empty when they can be sent. */
export function answerErrors(
  fields: readonly { key: string; label: string; required?: boolean }[],
  answers: ReadonlyMap<string, string>,
): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const { key, label, required } of fields) {
    const answer = (answers.get(key) ?? '').trim();
    if (!answer) {
      if (required) errors[key] = `${label} is required.`;
    } else if (key === 'email' && !emailSchema.safeParse(answer).success) {
      errors[key] = 'Enter a complete email address, like name@example.com.';
    }
  }
  return errors;
}

/**
 * Puts the cursor in the first field with an error. A screen reader then reads the field together with
 * its error, so call this once the errors are on the page.
 */
export function focusFirstError(
  host: HTMLElement,
  fields: readonly { key: string }[],
  errors: Record<string, string>,
): void {
  const first = fields.find(({ key }) => errors[key]);
  if (!first) return;
  host.querySelector<HTMLElement>(`[data-answer="${CSS.escape(first.key)}"]`)?.focus();
}
