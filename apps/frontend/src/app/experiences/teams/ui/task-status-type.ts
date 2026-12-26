import type { PcStatusType } from '@uxcommon/components/status-badge/status-badge';

const TYPES: Readonly<Record<string, PcStatusType>> = {
  done: 'success',
  in_progress: 'info',
  waiting: 'error',
  archived: 'neutral',
};

/** The look of a task's status on the team pages. */
export function taskStatusType(status: string | null | undefined): PcStatusType {
  return TYPES[String(status ?? '').toLowerCase()] ?? 'ghost';
}
