import type { SettingsService } from '@experiences/settings/services/settings-service';
import type { TaskSummaryCounts } from './tasks-service';

const DEFAULT_TARGET_HOURS = 24;

/** The workspace's target for finishing a task, in working hours. */
export function taskTargetHours(settings: Pick<SettingsService, 'getValue'>): number {
  return Number(settings.getValue('sla.tasks_hours', DEFAULT_TARGET_HOURS));
}

/**
 * "12 open tasks · 3 overdue · 2 past the 24h target · 4 assigned to you". Two different things can be late:
 * the due date a person set, and the response target that runs from when the task was created.
 */
export function taskCountSentence(counts: TaskSummaryCounts, targetHours: number): string {
  const parts = [
    `${counts.openTotal} open ${counts.openTotal === 1 ? 'task' : 'tasks'}`,
    `${counts.overdue} overdue`,
    `${counts.slaBreaches} past the ${Math.round(targetHours)}h target`,
    `${counts.assignedToMe} assigned to you`,
  ];
  return parts.join(' · ');
}
