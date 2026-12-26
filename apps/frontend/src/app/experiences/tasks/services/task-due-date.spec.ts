import { afterEach, describe, expect, it, vi } from 'vitest';
import { workspaceDates } from '../../../testing/date-format';
import { pretendTimeZone } from '../../../testing/pretend-time-zone';
import {
  addDaysToDateKey,
  dateKeyToUtcDate,
  daysBetweenDateKeys,
  dueDateKey,
  dueLabel,
  formatDueDate,
  isTaskOverdue,
  localDateKey,
} from './task-due-date';

afterEach(() => vi.restoreAllMocks());

describe('isTaskOverdue', () => {
  const today = localDateKey();
  const yesterday = addDaysToDateKey(today, -1);

  it.each([
    ['an open task due yesterday', yesterday, 'todo', true],
    ['a waiting task due yesterday', yesterday, 'waiting', true],
    ['a task due today', today, 'todo', false],
    ['a task without a due date', null, 'todo', false],
    ['a finished task due yesterday', yesterday, 'done', false],
    ['an archived task due yesterday', yesterday, 'archived', false],
  ])('%s', (_label, due_at, status, expected) => {
    expect(isTaskOverdue({ due_at, status })).toBe(expected);
  });
});

describe.each(['America/Vancouver', 'Asia/Tokyo'])('task due dates in %s', (timeZone) => {
  it.each([
    ['a Date at midnight UTC', new Date('2025-03-09T00:00:00.000Z')],
    ['an ISO string at midnight UTC', '2025-03-09T00:00:00.000Z'],
    ['date-only text', '2025-03-09'],
    ['an imported noon-UTC value', new Date('2025-03-09T12:00:00.000Z')],
    ['a value late in the UTC day', new Date('2025-03-09T23:59:59.000Z')],
  ])('reads %s as March 9', (_label, value) => {
    pretendTimeZone(timeZone);
    expect(dueDateKey(value)).toBe('2025-03-09');
    expect(formatDueDate(value, workspaceDates())).toBe('Mar 9, 2025');
  });

  it('stores a picked date as midnight UTC and reads the same date back', () => {
    pretendTimeZone(timeZone);
    expect(dateKeyToUtcDate('2025-03-09').toISOString()).toBe('2025-03-09T00:00:00.000Z');
    expect(dueDateKey(dateKeyToUtcDate('2025-03-09'))).toBe('2025-03-09');
  });
});

describe('localDateKey', () => {
  it("is the user's calendar date, which differs between zones at one moment", () => {
    const moment = new Date('2025-03-09T05:00:00.000Z');
    pretendTimeZone('America/Vancouver');
    expect(localDateKey(moment)).toBe('2025-03-08');
    vi.restoreAllMocks();
    pretendTimeZone('Asia/Tokyo');
    expect(localDateKey(moment)).toBe('2025-03-09');
  });
});

describe('calendar arithmetic', () => {
  it('crosses month and year ends and the spring clock change by whole days', () => {
    expect(addDaysToDateKey('2024-12-31', 1)).toBe('2025-01-01');
    expect(addDaysToDateKey('2024-02-28', 1)).toBe('2024-02-29');
    expect(addDaysToDateKey('2025-03-08', 7)).toBe('2025-03-15');
    expect(daysBetweenDateKeys('2025-03-08', '2025-03-10')).toBe(2);
    expect(daysBetweenDateKeys('2025-01-01', '2024-12-31')).toBe(-1);
  });
});

it.each([null, undefined, '', 'not a date'])('treats %j as no due date', (value) => {
  expect(dueDateKey(value)).toBe('');
  expect(formatDueDate(value, workspaceDates())).toBe('');
});

it.each([
  ['MMMM d, yyyy', 'Mar 9, 2025', 'Due Mar 9'],
  ['MM/dd/yyyy', '03/09/2025', 'Due Mar 9'],
  ['dd/MM/yyyy', '09/03/2025', 'Due 9 Mar'],
])('writes a due date in the order of %s', (pattern, date, label) => {
  vi.useFakeTimers({ now: new Date('2025-01-15T12:00:00Z') });
  try {
    expect(formatDueDate('2025-03-09', workspaceDates(pattern))).toBe(date);
    expect(dueLabel('2025-03-09', workspaceDates(pattern))).toBe(label);
    expect(dueLabel('2025-01-16', workspaceDates(pattern))).toBe('Due tomorrow');
  } finally {
    vi.useRealTimers();
  }
});
