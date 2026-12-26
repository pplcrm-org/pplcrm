/** A record as a choice in a select: its id and what people call it. */
export interface NamedOption {
  id: string;
  name: string;
}

/** A grid row holds whichever columns were asked for; a select needs only these two. */
export function toNamedOption(row: Record<string, unknown>): NamedOption {
  return { id: String(row['id']), name: typeof row['name'] === 'string' ? row['name'] : '' };
}
