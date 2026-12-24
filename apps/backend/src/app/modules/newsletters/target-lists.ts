import { shortNames } from '../../lib/newsletter-audience';

/** The ids of the lists a newsletter goes to and of the lists it leaves out. */
export interface TargetListIds {
  include: string[];
  exclude: string[];
}

/** Tolerates every legacy payload shape: {include, exclude}, bare array, JSON string, CSV string. */
export function readTargetListIds(value: unknown): TargetListIds {
  let parsed: unknown = value;
  if (typeof parsed === 'string') {
    const raw = parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return {
        include: raw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        exclude: [],
      };
    }
  }
  if (Array.isArray(parsed)) {
    return { include: parsed.map((v) => String(v)), exclude: [] };
  }
  if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    const toIds = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => String(x)) : []);
    return { include: toIds(obj['include']), exclude: toIds(obj['exclude']) };
  }
  return { include: [], exclude: [] };
}

// A message on screen shows only three lines, so what to do comes early in each refusal below, and only
// the first name is given.

function lostExclusions(names: string[], listCount: number): string {
  if (names.length > 0) return shortNames(names, new Set(names).size + listCount);
  return listCount === 1 ? 'a deleted list' : `${listCount} deleted lists`;
}

/** Why a newsletter is not sent when a tag, an issue or a list that it excludes no longer exists. */
export function lostExclusionsMessage(names: string[], listCount: number): string {
  return (
    'This newsletter was not sent. Open it, and choose again who to exclude. It excludes something that no longer ' +
    `exists: ${lostExclusions(names, listCount)}. Remove that, because the people you meant to leave out would ` +
    'receive the newsletter.'
  );
}

/** The same, for a newsletter that is not duplicated. It may have been sent, so it cannot be changed. */
export function duplicateLostExclusionsMessage(names: string[], listCount: number): string {
  return (
    'This newsletter cannot be duplicated. Create a new one, and choose who to exclude. This one excludes ' +
    `something that no longer exists: ${lostExclusions(names, listCount)}. The people you left out would receive ` +
    'the copy.'
  );
}

/** Why a newsletter that excludes these lists of households is not duplicated. */
export function duplicateExcludesHouseholdsMessage(names: string[]): string {
  return (
    'This newsletter cannot be duplicated. Create a new one, and exclude a list of people. This one excludes ' +
    `${shortNames(names)}, ${names.length === 1 ? 'a list' : 'lists'} of households, which leaves nobody out.`
  );
}

/** Why a newsletter that uses these lists of households is refused. */
export function notPeopleListsMessage(names: string[]): string {
  const one = new Set(names).size === 1;
  return (
    `${shortNames(names)} ${one ? 'is a list' : 'are lists'} of households. Remove ${one ? 'it' : 'them'} from the ` +
    'audience first. A newsletter can only include or exclude lists of people.'
  );
}

/** Why a newsletter is not saved with a list of another campaign. No name: the reader may not open that campaign. */
export const OTHER_CAMPAIGN_LIST_MESSAGE =
  'The audience has a list of another campaign. Remove it, and choose a list of the campaign that this newsletter ' +
  'belongs to.';

/** Why a newsletter that includes these smart lists is refused: they may hold more people than meant. */
export function unfinishedListsMessage(names: string[]): string {
  const one = new Set(names).size === 1;
  return (
    `${shortNames(names)} ${one ? 'has' : 'have'} a rule without a value. ` +
    (one
      ? 'Make a new list with complete rules, and choose it instead.'
      : 'Make new lists with complete rules, and choose them instead.') +
    ' Otherwise the newsletter could go to more people than you meant.'
  );
}
