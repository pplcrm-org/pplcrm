import type { BaseDialogOptions, PromptOptions } from '@uxcommon/components/confirm-dialog.service';
import type { PcMapVariant } from '@uxcommon/components/map/map-types';
import type { PcStatusType } from '@uxcommon/components/status-badge/status-badge';

import {
  KNOCK_OUTCOME_LABELS,
  isKnockOutcome,
  type KnockOutcome,
  type TurfMode,
} from '../../../../../../../libs/common/src';
import type { TurfDoor } from '../services/canvassing-service';

/**
 * The one vocabulary for turf status, shared by the turf list, the strip map and the
 * turf detail page so the same turf never reads two different ways.
 *
 * The labels say what is happening in the world ("Needs canvassers", "Knocking now")
 * rather than naming the stored lifecycle ("Draft", "Assigned"): a first-time organizer
 * should be able to read a row and know what to do next without a glossary (design §1).
 * The status is derived from knocks at read time, never stored (see `pplcrm-canvassing`).
 */
export type TurfStatus = 'draft' | 'assigned' | 'in_field' | 'complete' | 'retired';

export const TURF_STATUS_LABEL: Record<TurfStatus, string> = {
  draft: 'Needs canvassers',
  assigned: 'Links sent',
  in_field: 'Knocking now',
  complete: 'Every door knocked',
  retired: 'Retired',
};

/** The sentence behind each label, shown on hover and listed in the guide. */
export const TURF_STATUS_HINT: Record<TurfStatus, string> = {
  draft: 'Not finished, and nobody is assigned to it.',
  assigned: 'Its canvassers have their personal Companion links. No knocks in the last few hours.',
  in_field: 'A knock was logged here in the last few hours.',
  complete: 'Every door in this turf has been tried at least once.',
  retired: 'Closed to new knocks. Everything it collected stays in the field report.',
};

export const TURF_STATUS_TONE: Record<TurfStatus, PcStatusType> = {
  draft: 'ghost',
  assigned: 'info',
  in_field: 'success',
  complete: 'neutral',
  retired: 'ghost',
};

/**
 * What a door is called on the turf page, in its filter, on its map and on the printed walk sheet: the
 * real result of the last visit. A door where somebody talked stays "Talked", whatever came after. The
 * two ways of recording that nobody answered (one for the door, one for a person) read the same.
 */
export type DoorResult = 'conversation' | 'not_yet' | 'visited' | Exclude<KnockOutcome, 'not_home' | 'cleared'>;

export const DOOR_RESULT_LABEL: Record<DoorResult, string> = {
  conversation: KNOCK_OUTCOME_LABELS.conversation,
  no_answer: KNOCK_OUTCOME_LABELS.no_answer,
  refused: KNOCK_OUTCOME_LABELS.refused,
  inaccessible: KNOCK_OUTCOME_LABELS.inaccessible,
  moved: KNOCK_OUTCOME_LABELS.moved,
  deceased: KNOCK_OUTCOME_LABELS.deceased,
  data_error: KNOCK_OUTCOME_LABELS.data_error,
  delivered: KNOCK_OUTCOME_LABELS.delivered,
  undeliverable: KNOCK_OUTCOME_LABELS.undeliverable,
  visited: 'Visited',
  not_yet: 'To walk',
};

/** The order the results are listed in, for the door filter. */
export const DOOR_RESULTS = [
  'conversation',
  'no_answer',
  'refused',
  'inaccessible',
  'moved',
  'deceased',
  'data_error',
  'delivered',
  'undeliverable',
  'visited',
  'not_yet',
] as const satisfies readonly DoorResult[];

export function doorResult(door: Pick<TurfDoor, 'status' | 'last_outcome'>): DoorResult {
  if (door.status !== 'attempted') return door.status;
  const outcome = door.last_outcome;
  if (!outcome || !isKnockOutcome(outcome) || outcome === 'cleared' || outcome === 'conversation') return 'visited';
  return outcome === 'not_home' ? 'no_answer' : outcome;
}

export function doorResultLabel(door: Pick<TurfDoor, 'status' | 'last_outcome'>): string {
  return DOOR_RESULT_LABEL[doorResult(door)];
}

/** Asked before a turf is retired, wherever that is done. There is no way back from it. */
export function retireTurfQuestion(name: string): BaseDialogOptions {
  return {
    title: 'Retire this turf?',
    message:
      `"${name}" stops accepting knocks, and the links of its canvassers stop working. Its totals stay in the ` +
      'field report. This cannot be undone. To knock its doors again, cut new turfs.',
    confirmText: 'Retire turf',
    variant: 'danger',
  };
}

/**
 * Badge tone for the turf's mode chip. Plain canvass turfs carry NO chip at all
 * (the common case must not wear a label); only GOTV and delivery outings are
 * marked, since they change what the volunteer's door screen does.
 */
export const TURF_MODE_TONE: Record<TurfMode, PcStatusType> = {
  canvass: 'ghost',
  gotv: 'warning',
  delivery: 'info',
};

/**
 * The one sentence under a turf name saying where its doors came from.
 * `targetDoors` set with no list = cut from the "Everyone" universe (the whole
 * workspace, no list); neither = the turf was added by hand. A delivery outing
 * also has `targetDoors` and no list, but holds only doors with an approved request.
 */
export function turfUniverseLine(listName: string | null, targetDoors: number | null, mode: TurfMode): string {
  if (mode === 'delivery') return 'Cut from the approved requests';
  if (listName) return `Cut from ${listName}`;
  if (targetDoors != null) return 'Cut from Everyone — the whole workspace';
  return 'Built by hand, not from a list';
}

/** What the wizard, the refresh question and its result call the universe of a turf cut without a list. */
export const EVERYONE = 'Everyone';

/**
 * Whether the doors of a turf can be refreshed: a delivery outing re-reads the approved requests, and a
 * turf cut from a list or from Everyone re-reads that. A turf built by hand has nothing to re-read.
 */
export function canRefreshTurf(turf: {
  list_name: string | null;
  target_doors: number | null;
  mode: TurfMode;
}): boolean {
  return turf.mode === 'delivery' || turf.list_name != null || turf.target_doors != null;
}

/** Pin tint on the turf strip map, matched to the badge tone. */
export const TURF_STATUS_MAP_VARIANT: Record<TurfStatus, PcMapVariant> = {
  draft: 'neutral',
  assigned: 'info',
  in_field: 'success',
  complete: 'primary',
  retired: 'muted',
};

/**
 * "Refresh from list" is the least self-evident action on the page: it silently
 * adds and removes doors. So it explains itself before it runs, in the user's terms,
 * naming the list it is about to re-read (§3 guide, don't error).
 *
 * `mapMissing` is the turf whose named area's map is gone (boundary_name set,
 * boundary_set_id null — deleted map, or a turf that predates boundary maps). Such a
 * turf can lose doors but cannot take new ones, and promising growth here would be false.
 */
export function refreshFromListExplainer(listName: string, mapMissing = false): string {
  if (mapMissing) {
    return (
      `Doors that are still in "${listName}" stay exactly as they are, and doors that have left the list ` +
      'are taken off the turf. No new doors can be added automatically: the boundary map this turf was cut ' +
      'against is no longer available, so there is no way to tell which new addresses belong here. ' +
      'Knocks already logged are kept either way, so nothing is lost from the field report.'
    );
  }
  return (
    `Doors that are still in "${listName}" stay exactly as they are. ` +
    "New addresses in the list that fall inside this turf's own area are added, up to one and a half times the size " +
    'the turf was cut for. If the turf has no area of its own, only addresses near its doors are added. ' +
    'Doors that have left the list are taken off the turf. Knocks already logged are kept either way, so nothing is lost from the field report.'
  );
}

/**
 * The delivery counterpart of {@link refreshFromListExplainer}: a delivery turf re-reads
 * the request pool, not a list. Same promise structure — what stays, what joins, what
 * leaves, what is kept.
 */
export function refreshFromPoolExplainer(mapMissing = false): string {
  if (mapMissing) {
    return (
      'Doors this outing is still carrying requests for stay exactly as they are, and doors whose requests ' +
      'the office declined are taken off. No new doors can be added automatically: the boundary map this ' +
      'turf was cut against is no longer available, so there is no way to tell which new addresses belong ' +
      'here. Deliveries already recorded are kept.'
    );
  }
  return (
    'Newly approved requests whose address falls inside this outing’s own area are added as doors, up to one and a ' +
    'half times the size it was cut for. If the outing has no area of its own, only addresses near its doors are ' +
    'added. A newly approved request at a door the outing is still delivering to goes with it. Doors whose requests the office declined are taken off. Doors already delivered stay as they are, ' +
    'and deliveries already recorded are kept.'
  );
}

/** What a refresh did, as the server answers it. */
interface RefreshResult {
  added: number;
  removed: number;
  boundary_map_missing?: boolean;
  left_out?: number;
  requests_joined?: number;
}

/** The doors a refresh did not take, and what to do about them. Empty when there are none. */
function leftOutSentence(count: number): string {
  if (count <= 0) return '';
  const one = count === 1;
  return (
    ` ${count.toLocaleString('en-US')} more matching ${one ? 'door is' : 'doors are'} in no turf, but ${one ? 'does' : 'do'} ` +
    `not fit this one. Cut turfs again to cover ${one ? 'it' : 'them'}.`
  );
}

/** The toast after a cut: how many turfs, and how many doors were left out because a turf has them. */
export function cutResultMessage(res: { created: number; already_in_turf: number }): string {
  const cut = `Cut ${res.created} ${res.created === 1 ? 'turf' : 'turfs'}.`;
  if (res.already_in_turf === 0) return cut;
  const one = res.already_in_turf === 1;
  return (
    `${cut} ${res.already_in_turf.toLocaleString('en-US')} ${one ? 'door was' : 'doors were'} left out because ` +
    `${one ? 'it is' : 'they are'} already in a turf.`
  );
}

/** Toast after a delivery turf's pool refresh — the pool sibling of {@link refreshResultMessage}. */
export function poolRefreshResultMessage(res: RefreshResult): string {
  const doors = (n: number): string => `${n} ${n === 1 ? 'door' : 'doors'}`;
  const joinedCount = res.requests_joined ?? 0;
  const joined =
    joinedCount > 0
      ? `${joinedCount} waiting ${joinedCount === 1 ? 'request' : 'requests'} joined doors already on this outing`
      : '';
  if (res.boundary_map_missing) {
    const removed = res.removed > 0 ? `${doors(res.removed)} removed.` : 'No doors were removed.';
    return (
      `Refreshed from the request pool: ${removed}${joined ? ` ${joined}.` : ''} This outing keeps its doors but cannot take new ones — ` +
      'the boundary map it was cut against is no longer available. Deliveries already recorded were kept.'
    );
  }
  const leftOut = leftOutSentence(res.left_out ?? 0);
  if (res.added === 0 && res.removed === 0 && !joined) {
    return leftOut
      ? `No doors were added or removed.${leftOut}`
      : 'This outing already matches the request pool. Nothing changed.';
  }
  const parts: string[] = [];
  if (res.added > 0) parts.push(`${doors(res.added)} added`);
  if (res.removed > 0) parts.push(`${doors(res.removed)} removed`);
  if (joined) parts.push(joined);
  return `Refreshed from the request pool: ${parts.join(', ')}. Deliveries already recorded were kept.${leftOut}`;
}

/** Mirrors `nameSchema('Name', 120)` on `UpdateTurfObj` — checked here so an over-long
 *  name is caught in the user's words instead of coming back as a validation error. */
export const TURF_NAME_MAX_LENGTH = 120;

/**
 * Rename a turf.
 *
 * The name is not decoration: it is what canvassers already walking the turf see in the
 * Companion and what the field report files it under, so the prompt says where the new
 * name will turn up rather than only asking for one (§3 guide, don't error). Turfs come
 * out of the cutter numbered ("Turf 7"), and the first thing an organizer wants is to call
 * them what the neighbourhood calls them.
 */
export function renameTurfPrompt(currentName: string): PromptOptions {
  return {
    title: 'Rename turf',
    message:
      `Canvassers already walking this turf see its name in the Companion, and the field report files it ` +
      `under that name — both follow the new one straight away. Nothing else changes: its doors, the knocks ` +
      `already logged and every link that has been handed out all keep working.`,
    defaultValue: currentName,
    inputPlaceholder: 'e.g. North of Elm',
    confirmText: 'Rename turf',
  };
}

/**
 * What the prompt's answer means. `none` covers cancelled, blank and unchanged — three
 * different ways of saying "leave it alone", none of which should fire a request.
 */
export type TurfRenameIntent =
  { kind: 'none' } | { kind: 'invalid'; reason: string } | { kind: 'rename'; name: string };

export function turfRenameIntent(answer: string | null, currentName: string): TurfRenameIntent {
  const next = (answer ?? '').trim();
  if (next.length === 0 || next === currentName.trim()) return { kind: 'none' };
  if (next.length > TURF_NAME_MAX_LENGTH) {
    return {
      kind: 'invalid',
      reason: `A turf name can be at most ${TURF_NAME_MAX_LENGTH} characters. That one is ${next.length}.`,
    };
  }
  return { kind: 'rename', name: next };
}

export function renameResultMessage(from: string, to: string): string {
  return `Renamed "${from}" to "${to}". Canvassers see the new name the next time their Companion refreshes.`;
}

/**
 * What actually changed, in doors rather than row counts.
 *
 * `boundary_map_missing` comes from the refresh response: the turf's named area belongs to a
 * map that no longer exists, so additions were impossible — saying "already matches" there
 * would misreport an exclusion as a match.
 */
export function refreshResultMessage(listName: string, res: RefreshResult): string {
  if (res.boundary_map_missing) {
    const removed =
      res.removed > 0 ? `${res.removed} ${res.removed === 1 ? 'door' : 'doors'} removed.` : 'No doors were removed.';
    return (
      `Refreshed from "${listName}": ${removed} This turf keeps its doors but cannot take new ones — ` +
      'the boundary map it was cut against is no longer available. Knocks already logged were kept.'
    );
  }
  const leftOut = leftOutSentence(res.left_out ?? 0);
  if (res.added === 0 && res.removed === 0) {
    return leftOut
      ? `No doors were added or removed.${leftOut}`
      : `This turf already matches "${listName}". Nothing changed.`;
  }
  const parts: string[] = [];
  if (res.added > 0) parts.push(`${res.added} ${res.added === 1 ? 'door' : 'doors'} added`);
  if (res.removed > 0) parts.push(`${res.removed} ${res.removed === 1 ? 'door' : 'doors'} removed`);
  return `Refreshed from "${listName}": ${parts.join(', ')}. Knocks already logged were kept.${leftOut}`;
}

/**
 * How far one turf has been walked, as the four steps the map shades it by.
 *
 * Four rather than a continuous scale because a shaded polygon is read at a glance, not measured:
 * what an organiser needs off this map is which turfs to send people to next, and "somewhere
 * between 37 and 41 percent" is not that question. The exact numbers are one click away in the
 * table beside the map, and the turf's own label carries its percentage.
 */
export type TurfWalkedBucket = 'not_started' | 'started' | 'over_half' | 'finished';

/** The percentage at or above which a turf enters each step. Stated in the legend the user reads. */
export const TURF_WALKED_STARTED_PCT = 1;
export const TURF_WALKED_OVER_HALF_PCT = 50;
export const TURF_WALKED_FINISHED_PCT = 90;

export const TURF_WALKED_VARIANT: Record<TurfWalkedBucket, PcMapVariant> = {
  not_started: 'muted',
  started: 'warning',
  over_half: 'info',
  finished: 'success',
};

/**
 * The shading legend for the zoomed-out coverage map. Its wording has to say what "walked" counts,
 * because a door that was knocked with nobody home is walked but is not a conversation, and an
 * organiser reading "90% walked" as "90% talked to" would badly overstate the campaign's contact.
 */
export const TURF_WALKED_LEGEND: { bucket: TurfWalkedBucket; label: string; dot: string }[] = [
  { bucket: 'not_started', label: 'Not started', dot: 'bg-base-300' },
  { bucket: 'started', label: `Under ${TURF_WALKED_OVER_HALF_PCT}% knocked`, dot: 'bg-warning' },
  { bucket: 'over_half', label: `${TURF_WALKED_OVER_HALF_PCT}% or more knocked`, dot: 'bg-info' },
  { bucket: 'finished', label: `${TURF_WALKED_FINISHED_PCT}% or more knocked`, dot: 'bg-success' },
];

/** What share of a turf's doors have been knocked at all, answered or not, as a whole percent. */
export function turfWalkedPct(doors: number, notYet: number): number {
  if (doors <= 0) return 0;
  const knocked = Math.max(0, Math.min(doors, doors - notYet));
  return Math.round((knocked / doors) * 100);
}

/** Which of the four shading steps a percentage falls in. */
export function turfWalkedBucket(pct: number): TurfWalkedBucket {
  if (pct >= TURF_WALKED_FINISHED_PCT) return 'finished';
  if (pct >= TURF_WALKED_OVER_HALF_PCT) return 'over_half';
  if (pct >= TURF_WALKED_STARTED_PCT) return 'started';
  return 'not_started';
}
