/**
 * What a save of an edit form sends: the values that differ from those the form was filled with. A field
 * nobody touched is left out, so what somebody else stored there since the form was opened stays.
 *
 * @param stored what the server is known to hold: the values as loaded, or as last saved. Null sends everything.
 * @param current the values now, built by the same function as `stored`, so that an unchanged field is equal.
 * @param together fields that mean something only as a set, like the parts of an address: when one of
 * them changed, all of them are sent.
 */
export function changedValues<T extends object>(
  stored: Partial<T> | null,
  current: T,
  together: readonly (readonly (keyof T)[])[] = [],
): Partial<T> {
  const changed: Partial<T> = { ...current };
  if (stored === null) return changed;
  // As JSON, so that dates and lists are compared by what they contain.
  const differs = (key: keyof T): boolean => JSON.stringify(stored[key]) !== JSON.stringify(current[key]);
  for (const key in current) {
    const group = together.find((keys) => keys.includes(key)) ?? [key];
    if (!group.some(differs)) delete changed[key];
  }
  return changed;
}
