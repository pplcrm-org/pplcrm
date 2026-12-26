import { describe, expect, it } from 'vitest';
import { computeTaskSla, type TaskSlaInputs } from './task-sla';

const everyHour: TaskSlaInputs = {
  createdAt: new Date('2025-03-10T00:00:00.000Z'),
  status: 'todo',
  tasksHours: 24,
  workingDays: '0,1,2,3,4,5,6',
  workingHoursStart: '00:00',
  workingHoursEnd: '23:59',
  timeZone: 'UTC',
};

describe('computeTaskSla', () => {
  it('says how much of the target is left, without the word "due"', () => {
    const pill = computeTaskSla(everyHour, new Date('2025-03-10T04:00:00.000Z'));
    expect(pill).toEqual({ text: '20h left of the 24h target', tone: 'neutral' });
  });

  it('warns when the target is near', () => {
    const pill = computeTaskSla(everyHour, new Date('2025-03-10T20:00:00.000Z'));
    expect(pill).toEqual({ text: '4h left of the 24h target', tone: 'warning' });
  });

  it('says how far past the target a task is', () => {
    const pill = computeTaskSla(everyHour, new Date('2025-03-11T03:00:00.000Z'));
    expect(pill?.tone).toBe('error');
    expect(pill?.text).toMatch(/^3h past the 24h target$/);
  });

  it.each(['done', 'archived'])('says nothing about a task that is %s', (status) => {
    expect(computeTaskSla({ ...everyHour, status }, new Date('2025-03-20T00:00:00.000Z'))).toBeNull();
  });
});
