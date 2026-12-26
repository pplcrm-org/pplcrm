import type { SettingsService } from '@experiences/settings/services/settings-service';
import { countOf, formatNumber } from '@uxcommon/number-text';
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
    countOf(counts.openTotal, 'open task'),
    `${formatNumber(counts.overdue)} overdue`,
    `${formatNumber(counts.slaBreaches)} past the ${Math.round(targetHours)}h target`,
    `${formatNumber(counts.assignedToMe)} assigned to you`,
  ];
  return parts.join(' · ');
}
