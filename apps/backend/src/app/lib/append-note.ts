/** Add `next` under `current`, unless it is empty or says what is already there. */
export function appendNote(current: string | null, next: string | null): string | null {
  const added = next?.trim();
  if (!added) return current;
  if (!current?.trim()) return added;
  return current.includes(added) ? current : `${current}\n\n${added}`;
}
