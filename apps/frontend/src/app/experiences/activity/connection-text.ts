import { RELATION_TYPE_LABELS } from '@common';

/**
 * The other person of a connection and how the two are related, e.g. "Ada Ray (Spouse / Partner)", for
 * an activity row about a connection between two people. Nothing for any other row. Such a row is
 * written as `assign` or `unassign`, the same as giving a task to a colleague.
 */
export function connectionText(metadata: Readonly<Record<string, unknown>>): string | undefined {
  const type = metadata['relation_type'];
  if (typeof type !== 'string') return undefined;
  const labels: Readonly<Record<string, string>> = RELATION_TYPE_LABELS;
  return `${metadata['to_person_name'] || 'someone'} (${labels[type] ?? type})`;
}
