/** "No signal, 2 results waiting" — the one wording for it, wherever it is shown. */
export function noSignalText(waiting: number): string {
  if (waiting === 0) return 'No signal, no results waiting';
  return `No signal, ${waiting} ${waiting === 1 ? 'result' : 'results'} waiting`;
}
