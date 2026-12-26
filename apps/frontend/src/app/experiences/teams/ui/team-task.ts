/** What the team pages show of one of the team's tasks. */
export interface TeamTask {
  id: string;
  name: string;
  priority: string | null;
  status: string | null;
  due_at: Date | string | null;
}

/** A task grid row holds whichever columns were asked for, so each field is read by its own type. */
export function toTeamTask(row: Record<string, unknown>): TeamTask {
  const text = (value: unknown) => (typeof value === 'string' ? value : null);
  const due = row['due_at'];
  return {
    id: String(row['id']),
    name: text(row['name']) ?? '',
    priority: text(row['priority']),
    status: text(row['status']),
    due_at: due instanceof Date ? due : text(due),
  };
}
