/**
 * A task's due date is a calendar date, not a moment. The date picker saves "2025-03-09", which is
 * stored as midnight UTC on that date (the importer stores noon UTC), so the stored value is read in
 * UTC: that is the day the person picked. Reading it in the browser's zone shows the day before for
 * every user west of UTC. Any time of day in the stored value is ignored, not displayed.
 * Must agree with TASK_DUE_DATE_ZONE in the backend's notifications.handlers.ts (due-today email).
 *
 * "Today" is the opposite: the user's own calendar date, read in the browser's time zone.
 */
export const TASK_DUE_DATE_ZONE = 'UTC';

const DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DATE_KEY_LENGTH = 10;
const MS_PER_DAY = 86_400_000;

/** A stored due date as it reaches the browser: a Date from tRPC, or text from a form. */
export type DueDateValue = string | Date | null | undefined;

/** The calendar date (YYYY-MM-DD) a stored due date stands for; '' when there is none or it is unreadable. */
export function dueDateKey(value: DueDateValue): string {
  if (value == null || value === '') return '';
  if (typeof value === 'string' && DATE_KEY_PATTERN.test(value)) return value;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, DATE_KEY_LENGTH);
}

/** The date as the API stores it: midnight UTC on that calendar date. */
export function dateKeyToUtcDate(key: string): Date {
  return new Date(`${key}T00:00:00.000Z`);
}

/** The calendar date (YYYY-MM-DD) it is for the user right now, in their browser's time zone. */
export function localDateKey(now: Date = new Date()): string {
  const year = String(now.getFullYear()).padStart(4, '0');
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function addDaysToDateKey(key: string, days: number): string {
  return dueDateKey(new Date(dateKeyToUtcDate(key).getTime() + days * MS_PER_DAY));
}

/** Whole calendar days from one date key to another; negative when `to` is earlier. */
export function daysBetweenDateKeys(from: string, to: string): number {
  return Math.round((dateKeyToUtcDate(to).getTime() - dateKeyToUtcDate(from).getTime()) / MS_PER_DAY);
}

/** "Mar 9, 2025" for a stored due date, the same in every browser time zone; '' when there is none. */
export function formatDueDate(
  value: DueDateValue,
  options: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'short', day: 'numeric' },
): string {
  const key = dueDateKey(value);
  if (!key) return '';
  return dateKeyToUtcDate(key).toLocaleDateString(undefined, { ...options, timeZone: TASK_DUE_DATE_ZONE });
}
