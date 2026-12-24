/**
 * The title of the question before a record is deleted. It names the record: with J, K or a slow
 * connection, the page behind the question can show another one by then.
 */
export function deleteTitle(noun: string, name: string | null | undefined, missing = 'a name'): string {
  const named = name?.replace(/\s+/g, ' ').trim();
  return named ? `Delete “${named}”?` : `Delete the ${noun} without ${missing}?`;
}
