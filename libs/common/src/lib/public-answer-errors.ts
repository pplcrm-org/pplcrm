import { emailSchema } from './schemas/core.schema';

/**
 * What is wrong with the answers typed into a form the public fills in, by field key. Empty when
 * they can be sent. The public form page, the event page and the sign-up sheet on a volunteer's
 * tablet all use it, so a person is told the same thing wherever they type.
 */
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
