import { formatNumber } from '@uxcommon/number-text';

/** People coming, with the number of places when there is a limit: "12 of 50", or "12". */
export function placesTaken(taken: unknown, capacity: unknown): string {
  const count = formatNumber(Number(taken ?? 0));
  return capacity == null ? count : `${count} of ${formatNumber(Number(capacity))}`;
}
