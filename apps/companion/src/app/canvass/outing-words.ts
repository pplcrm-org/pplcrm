import type { TurfMode } from '@common/companion';

/** The words for one kind of outing, so a volunteer with a delivery is never told to walk a turf. */
export interface OutingWords {
  /** What was assigned: "this turf", "this outing". */
  area: string;
  /** The page that lists the doors: "Back to the walk list". */
  list: string;
  /** The button that opens the list from the first page. */
  start: string;
  /** Leaves the shift running: "Keep walking". */
  keepGoing: string;
  /** "whenever you want to walk again". */
  again: string;
}

/** `mode` is null while nothing is loaded, because the phone does not know yet what was assigned. */
export function outingWords(mode: TurfMode | null, travel: 'walk' | 'drive'): OutingWords {
  if (mode === 'delivery') {
    return {
      area: 'outing',
      list: 'delivery list',
      start: 'Start delivering',
      keepGoing: 'Keep delivering',
      again: 'deliver again',
    };
  }
  if (mode == null || travel === 'drive') {
    return {
      area: mode == null ? 'assignment' : 'outing',
      list: 'list',
      start: 'Start',
      keepGoing: 'Keep going',
      again: 'help again',
    };
  }
  return {
    area: 'turf',
    list: 'walk list',
    start: 'Start walking',
    keepGoing: 'Keep walking',
    again: 'walk again',
  };
}
