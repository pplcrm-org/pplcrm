/** What is wrong with the answers on a public page, by field key. Shared with the volunteer tablet's sign-up sheet. */
export { answerErrors } from '@common';

/** Starts the id of every control on a public page, so that a field called e.g. "root" is not that id. */
const ID_PREFIX = 'answer-';

export const answerId = (key: string): string => `${ID_PREFIX}${key}`;
export const answerErrorId = (key: string): string => `${ID_PREFIX}${key}-error`;
export const answerHelpId = (key: string): string => `${ID_PREFIX}${key}-help`;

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
