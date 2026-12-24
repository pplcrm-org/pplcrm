/** The parts of a list row that decide whether a form or donation page can add people to it. */
export interface TargetListRow {
  id?: unknown;
  name?: unknown;
  object?: unknown;
  is_dynamic?: unknown;
}

export interface TargetList {
  id: string;
  name: string;
  /**
   * Whether responses can be added to it. The people in a smart list come from its rules, and a
   * household list holds households, so the server refuses both.
   */
  choosable: boolean;
}

/** Every list, for naming the ones a form already has. Offer only those that are `choosable`. */
export function toTargetLists(rows: readonly TargetListRow[]): TargetList[] {
  return rows.map((row) => ({
    id: String(row.id),
    name: String(row.name ?? ''),
    choosable: row.is_dynamic !== true && row.object !== 'households',
  }));
}
