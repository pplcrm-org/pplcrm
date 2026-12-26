import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { StatusBadge, type PcStatusSize, type PcStatusType } from '@uxcommon/components/status-badge/status-badge';
import { SentenceLabelPipe } from '@uxcommon/pipes/sentence-label.pipe';

/** The priority of a task that has none stored. The task page's own menu shows the same one. */
const DEFAULT_PRIORITY = 'medium';

const PRIORITY_TYPES: Readonly<Record<string, PcStatusType>> = {
  urgent: 'error',
  high: 'warning',
  medium: 'info',
};

/** The one badge for a task's priority: its label and its color. */
@Component({
  selector: 'pc-task-priority-badge',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SentenceLabelPipe, StatusBadge],
  template: `<pc-status-badge [type]="type()" [size]="size()">{{ level() | sentenceLabel }}</pc-status-badge>`,
  host: { class: 'inline-flex shrink-0' },
})
export class TaskPriorityBadge {
  public readonly priority = input.required<string | null | undefined>();
  public readonly size = input<PcStatusSize>('xs');

  protected readonly level = computed(() => (this.priority() || DEFAULT_PRIORITY).toLowerCase());
  protected readonly type = computed<PcStatusType>(() => PRIORITY_TYPES[this.level()] ?? 'ghost');
}
