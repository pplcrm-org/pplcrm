import type { ChipTone } from './feature-types';

const CHIP: Record<ChipTone, string> = {
  good: 'bg-mint text-night',
  warn: 'bg-warning/25 text-base-content',
  info: 'bg-mist text-night',
  plain: 'bg-base-200 text-base-content/75',
};

export function chipClass(tone: ChipTone): string {
  return 'inline-block whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-semibold ' + CHIP[tone];
}
