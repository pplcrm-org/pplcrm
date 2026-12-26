/**
 * One recorded change, e.g. `priority from none to "urgent"`. A change from one record to another holds
 * their names beside their ids, and only the names are shown: `team from none to "Door team"`.
 */
export function changeText(
  field: string,
  change: Readonly<Record<string, unknown>>,
  formatValue: (field: string, value: unknown) => string,
): string {
  const isNamed = 'to_name' in change;
  const label = (isNamed ? field.replace(/_id$/, '') : field).replace(/_/g, ' ');
  const [from, to] = isNamed ? [change['from_name'], change['to_name']] : [change['from'], change['to']];
  return `${label} from ${formatValue(field, from)} to ${formatValue(field, to)}`;
}
