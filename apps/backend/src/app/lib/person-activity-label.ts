/**
 * A person's name as the `entity_label` of an activity-log entry. Empty for a person with no name:
 * the feed then shows the record's number.
 */
export function personActivityLabel(person: { first_name?: string | null; last_name?: string | null } | undefined): {
  entity_label?: string;
} {
  const label = [person?.first_name, person?.last_name]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(' ');
  return label ? { entity_label: label } : {};
}
