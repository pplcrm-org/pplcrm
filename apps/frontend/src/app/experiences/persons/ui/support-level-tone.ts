type SupportTone = 'success' | 'info' | 'warning' | 'error' | 'neutral';

const TONES: Readonly<Record<string, SupportTone>> = {
  strong: 'success',
  leaning: 'info',
  leaning_against: 'warning',
  against: 'error',
  neutral: 'neutral',
  undecided: 'neutral',
};

const DOT_CLASSES: Readonly<Record<SupportTone, string>> = {
  success: 'bg-success',
  info: 'bg-info',
  warning: 'bg-warning',
  error: 'bg-error',
  neutral: 'bg-base-content/40',
};

/** The colour of the dot that stands before a support level. Null when nobody has asked yet. */
export function supportDotClass(level: unknown): string | null {
  const tone = typeof level === 'string' ? TONES[level] : undefined;
  return tone ? DOT_CLASSES[tone] : null;
}
