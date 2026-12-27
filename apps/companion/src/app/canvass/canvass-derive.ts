import type {
  CanvassStance,
  CompanionDoorOutcome,
  CompanionHousehold,
  CompanionOpType,
  CompanionPerson,
  CompanionSurveyPrefill,
  KnockResponse,
  LatLng,
} from '@common/companion';
import {
  KNOCK_RESPONSE_TO_STANCE,
  SUPPORT_LEVEL_TO_STANCE,
  VOTED_STATUSES,
  orderForWalk,
  streetKeyOf,
  streetNumberValue,
} from '@common/companion';

/**
 * Pure derivations over the Companion turf payload (spec §3 "derived, never
 * stored"). No Angular here — every door status, progress number, and Me-tab
 * stat is recomputed from the households array (server payload + the local
 * optimistic ops replayed on top by `applyLocalOps`), so the UI can never
 * disagree with the data it was derived from.
 */

// ---------------------------------------------------------------------------
// Door status
// ---------------------------------------------------------------------------

export type DoorStatus = 'dnc' | `outcome:${CompanionDoorOutcome}` | 'canvassed' | 'visited' | 'not_visited';

/**
 * The one derivation the whole walk list hangs off. Precedence: DNC beats
 * everything (skip the door — it still counts), then an explicit door outcome,
 * then what was recorded at the door.
 *
 * ONE recorded answer resolves the door. Canvassers talk to whoever answers,
 * not to every name on file: a conversation (a surveyed person, or the
 * anonymous household survey) marks the door canvassed, and any other person
 * result — not home, moved, refused, deceased — marks it visited. Both count
 * as attempted, which is also what the backend counts: any knock row makes
 * the door attempted in turf progress. Residents without a result stay open
 * on the door screen for a later pass; they never hold the door hostage.
 */
export function doorStatus(h: CompanionHousehold): DoorStatus {
  if (h.dnc) return 'dnc';
  if (h.door_outcome != null) return `outcome:${h.door_outcome}`;
  const resulted = h.people.filter((p) => p.result != null).length;
  const talked = h.hh_survey != null || h.people.some((p) => p.result === 'canvassed');
  if (talked || (h.people.length > 0 && resulted === h.people.length)) return 'canvassed';
  if (resulted > 0) return 'visited';
  return 'not_visited';
}

/** Every answer at this door is a reminder to vote, so "Canvassed" would say more than what happened. */
export function onlyReminded(h: CompanionHousehold): boolean {
  if (doorStatus(h) !== 'canvassed') return false;
  const answers = [h.hh_survey, ...h.people.map((p) => p.survey)].flatMap((s) => (s ? [s.support] : []));
  return answers.length > 0 && answers.every((support) => support === 'reminded');
}

/** Sentence-case chip label for a derived door status. */
export function doorStatusLabel(status: DoorStatus): string {
  switch (status) {
    case 'dnc':
      return 'Do not contact';
    case 'outcome:no_answer':
      return 'Nobody home';
    case 'outcome:inaccessible':
      return 'Inaccessible';
    case 'outcome:refused':
      return 'Refused';
    case 'outcome:moved':
      return 'Moved out';
    case 'canvassed':
      return 'Canvassed';
    case 'visited':
      return 'Visited';
    case 'not_visited':
      return 'Not visited';
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}

/**
 * A door counts toward progress once ANYTHING was recorded at it: a survey, a
 * person result, a door outcome, or DNC ("DNC doors still count toward your
 * turf" — spec §3.4). The backend counts the same way — any knock row makes
 * the door attempted — so the phone's numbers and the campaign's agree.
 */
export function isAttempted(h: CompanionHousehold): boolean {
  // On a delivery turf the tap IS the visit: a delivered or couldn't-deliver door was
  // tried (the server wrote its knock row), whatever the survey-side fields say.
  if (h.delivery_status === 'delivered' || h.delivery_status === 'undeliverable') return true;
  return doorStatus(h) !== 'not_visited';
}

/** The next open door: lowest walk_order not yet attempted. */
export function nextDoor(households: readonly CompanionHousehold[]): CompanionHousehold | null {
  let next: CompanionHousehold | null = null;
  for (const h of households) {
    if (isAttempted(h)) continue;
    if (next == null || h.walk_order < next.walk_order) next = h;
  }
  return next;
}

// ---------------------------------------------------------------------------
// Street segments
// ---------------------------------------------------------------------------

/** Doors with no street on file all land in one bucket rather than one bucket each. */
export const UNKNOWN_SEGMENT_KEY = '';

export interface CanvassSegment {
  /** Selection key: the normalized street, or `''` for doors with no street on file. */
  key: string;
  /** What to show — the first spelling encountered, not the normalized key. */
  street: string;
  doors: number;
  attempted: number;
  /** Lowest walk order in the segment. Segments sort by this, so the list keeps walk order. */
  minWalkOrder: number;
  /** Mean of the geocoded doors; null when none of them are geocoded. */
  centroid: LatLng | null;
}

/**
 * Group a turf's doors by street.
 *
 * A volunteer standing on Scott Blvd wants Scott Blvd, not all 143 doors in the turf —
 * and a group splitting a turf needs some unit to split by. The street is that unit,
 * derived here rather than stored, like everything else in this file.
 *
 * Streets are keyed case- and whitespace-insensitively (`Alder St` and `alder  st` are one
 * street) but displayed with the first spelling seen, because normalizing what a volunteer
 * reads would be a lie about the data. Segments come back in walk order — the ordering the
 * turf was cut in, and the only one that means anything on foot.
 */
export function deriveSegments(households: readonly CompanionHousehold[]): CanvassSegment[] {
  interface Acc extends CanvassSegment {
    latSum: number;
    lngSum: number;
    geocoded: number;
  }
  const byKey = new Map<string, Acc>();

  for (const h of households) {
    const key = segmentKeyOf(h);
    const existing = byKey.get(key);
    const acc: Acc = existing ?? {
      key,
      street: h.street?.trim() || 'No street on file',
      doors: 0,
      attempted: 0,
      minWalkOrder: h.walk_order,
      centroid: null,
      latSum: 0,
      lngSum: 0,
      geocoded: 0,
    };
    acc.doors += 1;
    if (isAttempted(h)) acc.attempted += 1;
    if (h.walk_order < acc.minWalkOrder) acc.minWalkOrder = h.walk_order;
    if (h.lat != null && h.lng != null) {
      acc.latSum += h.lat;
      acc.lngSum += h.lng;
      acc.geocoded += 1;
    }
    byKey.set(key, acc);
  }

  return [...byKey.values()]
    .map(({ latSum, lngSum, geocoded, ...segment }): CanvassSegment => ({
      ...segment,
      centroid: geocoded > 0 ? { lat: latSum / geocoded, lng: lngSum / geocoded } : null,
    }))
    .sort((a, b) => a.minWalkOrder - b.minWalkOrder);
}

/**
 * The street to walk after this one: the next in walk order that still has doors left, starting over
 * from the first street after the last. Null when every other street is done.
 */
export function nextOpenSegment(segments: readonly CanvassSegment[], currentKey: string | null): CanvassSegment | null {
  const at = Math.max(
    segments.findIndex((s) => s.key === currentKey),
    0,
  );
  const others = [...segments.slice(at), ...segments.slice(0, at)].filter((s) => s.key !== currentKey);
  return others.find((s) => s.attempted < s.doors) ?? null;
}

/**
 * The segment a door belongs to. Exported so filtering and grouping can never disagree.
 * Delegates to the shared `streetKeyOf` so the walking order (also derived from it, in
 * libs/common) and the street scope can never split on spelling.
 */
export function segmentKeyOf(h: CompanionHousehold): string {
  return streetKeyOf(h.street) || UNKNOWN_SEGMENT_KEY;
}

// ---------------------------------------------------------------------------
// Street sides — the odd-numbered side and the even-numbered side
// ---------------------------------------------------------------------------

/** Which house-number parity side of the street a door stands on. */
export type StreetSide = 'odd' | 'even';

/** The walk list's side narrowing: one parity side, or no narrowing at all. */
export type SideFilter = StreetSide | 'both';

/** A door's side, or null when its house number has no leading digits to read one from. */
export function doorSide(h: CompanionHousehold): StreetSide | null {
  const num = streetNumberValue(h.street_num);
  if (num == null) return null;
  return num % 2 === 0 ? 'even' : 'odd';
}

export interface SideBreakdown {
  /** Whether narrowing to one side is worth offering for these doors at all. */
  available: boolean;
  /** Doors the 'odd' filter would show — odd-numbered plus the unplaceable ones. */
  odd: number;
  /** Doors the 'even' filter would show — even-numbered plus the unplaceable ones. */
  even: number;
}

/** Fewer numbered doors than this on a side and "filter to that side" filters almost nothing. */
const MIN_DOORS_PER_SIDE = 2;

/**
 * Whether a side filter makes sense for the doors in scope, and what each side holds.
 *
 * Volunteers walk one side of a street at a time, and house numbers are even on one side
 * and odd on the other — so the side is derivable, not stored. It is only offered when it
 * would mean something: a single street (parity across different streets says nothing
 * about where anyone is standing), at least MIN_DOORS_PER_SIDE numbered doors on each
 * side, and no more unplaceable doors than numbered ones. Anywhere thinner the control
 * disappears rather than offering a filter that mostly cannot filter.
 */
export function deriveSideBreakdown(households: readonly CompanionHousehold[]): SideBreakdown {
  let odd = 0;
  let even = 0;
  let unplaced = 0;
  const streets = new Set<string>();
  for (const h of households) {
    streets.add(segmentKeyOf(h));
    const side = doorSide(h);
    if (side === 'odd') odd += 1;
    else if (side === 'even') even += 1;
    else unplaced += 1;
  }
  const available =
    streets.size === 1 && odd >= MIN_DOORS_PER_SIDE && even >= MIN_DOORS_PER_SIDE && odd + even >= unplaced;
  return { available, odd: odd + unplaced, even: even + unplaced };
}

/**
 * Whether a door shows under a side filter. A door whose number carries no parity shows on
 * BOTH sides — a filter may narrow the walk, but it must never make a door unreachable.
 */
export function matchesSide(h: CompanionHousehold, side: SideFilter): boolean {
  if (side === 'both') return true;
  const placed = doorSide(h);
  return placed == null || placed === side;
}

// ---------------------------------------------------------------------------
// Buildings — apartments folded back into the address they share
// ---------------------------------------------------------------------------

/**
 * A row on the walk list: either one door, or one building holding many.
 *
 * An apartment is an ordinary household that happens to carry an `apt`, so a 40-unit block
 * arrives as 40 rows that all read "58 Huron Avenue N". That is not a walk list — it is a
 * wall. Folding them into one row costs one tap and gives the volunteer back the thing the
 * list is for: knowing where to go next.
 */
export type WalkEntry =
  | { kind: 'door'; key: string; walkOrder: number; household: CompanionHousehold }
  | {
      kind: 'building';
      key: string;
      walkOrder: number;
      /** The shared street address, with no unit on the end. */
      address: string;
      units: CompanionHousehold[];
      attempted: number;
    };

/**
 * The building a door belongs to, or null when it stands alone.
 *
 * Keyed on street number + normalized street, and ONLY for doors that carry a unit. Two
 * unit-less households sharing a street number are a duplicate-data problem, not a
 * building, and folding them would hide it.
 */
export function buildingKeyOf(h: CompanionHousehold): string | null {
  if (!h.apt?.trim()) return null;
  const num = h.street_num?.trim().toLowerCase();
  if (!num) return null;
  return `${num}|${segmentKeyOf(h)}`;
}

/**
 * Group doors into walk-list rows, keeping walk order.
 *
 * A building takes the walk order of its earliest unit, so folding never moves a block
 * somewhere else in the walk. A "building" of exactly one unit stays a plain door — a row
 * that says "1 unit" and opens a list of one is pure ceremony.
 */
export function deriveWalkEntries(households: readonly CompanionHousehold[]): WalkEntry[] {
  const buildings = new Map<string, CompanionHousehold[]>();
  const singles: CompanionHousehold[] = [];

  for (const h of households) {
    const key = buildingKeyOf(h);
    if (key == null) {
      singles.push(h);
      continue;
    }
    const existing = buildings.get(key);
    if (existing) existing.push(h);
    else buildings.set(key, [h]);
  }

  const entries: WalkEntry[] = singles.map((household) => ({
    kind: 'door',
    key: household.id,
    walkOrder: household.walk_order,
    household,
  }));

  for (const [key, units] of buildings) {
    const only = units.length === 1 ? units[0] : null;
    if (only) {
      entries.push({ kind: 'door', key: only.id, walkOrder: only.walk_order, household: only });
      continue;
    }
    const sorted = units.toSorted(compareUnits);
    entries.push({
      kind: 'building',
      key,
      walkOrder: Math.min(...units.map((u) => u.walk_order)),
      address: buildingAddress(sorted),
      units: sorted,
      attempted: units.filter(isAttempted).length,
    });
  }

  return entries.sort((a, b) => a.walkOrder - b.walkOrder);
}

/** The units of one building, in the order a canvasser walks them. */
export function unitsOf(households: readonly CompanionHousehold[], buildingKey: string): CompanionHousehold[] {
  return households.filter((h) => buildingKeyOf(h) === buildingKey).sort(compareUnits);
}

/**
 * Whether a walk-list row still has work behind it. A building remains until
 * every unit is attempted. Exported so the list's Remaining filter, the map's
 * colours and the next-door ring all read the same answer.
 */
export function entryRemaining(entry: WalkEntry): boolean {
  return entry.kind === 'building' ? entry.attempted < entry.units.length : !isAttempted(entry.household);
}

/** The household whose street parts place an entry in the walking order. */
function entryHousehold(entry: WalkEntry): CompanionHousehold | null {
  return entry.kind === 'door' ? entry.household : (entry.units[0] ?? null);
}

/**
 * Walk-list rows in the suggested walking order: streets as the cutter reaches
 * them, and within a street up one house-number side and back down the other.
 * A thin adapter over the shared `orderForWalk` (libs/common), which the CRM
 * turf page and the printable walk sheet also use — one order, three surfaces.
 */
export function orderEntriesForWalk(entries: readonly WalkEntry[]): WalkEntry[] {
  const orderable = entries.map((entry) => {
    const h = entryHousehold(entry);
    return { entry, street: h?.street ?? null, street_num: h?.street_num ?? null, walk_order: entry.walkOrder };
  });
  return orderForWalk(orderable).map((o) => o.entry);
}

/**
 * The door as it is written on the street: "29 Arlington Avenue, Unit 4". The city and the postal code
 * are the same down the whole list. A door without street parts keeps the full address.
 */
export function doorStreetAddress(h: Pick<CompanionHousehold, 'address' | 'apt' | 'street' | 'street_num'>): string {
  const street = [h.street_num?.trim(), h.street?.trim()].filter(Boolean).join(' ');
  if (!h.street?.trim()) return h.address;
  const apt = h.apt?.trim();
  if (!apt) return street;
  return `${street}, ${/^[\d\s-]+$/.test(apt) ? `Unit ${apt}` : apt}`;
}

/** The street address of a building's row, without the unit. */
export function entryStreetAddress(entry: Extract<WalkEntry, { kind: 'building' }>): string {
  const first = entry.units[0];
  return first?.street?.trim() ? doorStreetAddress({ ...first, apt: null }) : entry.address;
}

/** "302" before "1104" before "PH2" — numeric where it can be, alphabetical where it can't. */
function compareUnits(a: CompanionHousehold, b: CompanionHousehold): number {
  // Wholly-numeric only: "PH2" and "B" are labels, not numbers, and belong after the digits.
  const aNum = a.apt != null && /^\d+$/.test(a.apt.trim());
  const bNum = b.apt != null && /^\d+$/.test(b.apt.trim());
  const an = aNum ? Number(a.apt?.trim()) : 0;
  const bn = bNum ? Number(b.apt?.trim()) : 0;
  if (aNum && bNum && an !== bn) return an - bn;
  if (aNum !== bNum) return aNum ? -1 : 1;
  return (a.apt ?? '').localeCompare(b.apt ?? '');
}

/**
 * The building's own address: the shared part of its units' addresses.
 *
 * Derived by stripping the unit off the first unit's formatted address rather than
 * re-joining street parts, so the building reads exactly the way its doors do — including
 * the city and postal code a volunteer uses to confirm they are at the right block.
 */
function buildingAddress(units: readonly CompanionHousehold[]): string {
  const first = units[0];
  if (!first) return '';
  const apt = first.apt?.trim();
  if (!apt) return first.address;
  const withoutUnit = first.address
    .split(', ')
    .filter((part) => part !== apt && part !== `Unit ${apt}`)
    .join(', ');
  return withoutUnit || first.address;
}

// ---------------------------------------------------------------------------
// Conversations + consensus
// ---------------------------------------------------------------------------

/** Completed surveys: people surveyed ('canvassed') plus household-level surveys. */
export function conversations(households: readonly CompanionHousehold[]): number {
  let count = 0;
  for (const h of households) {
    if (h.hh_survey != null) count += 1;
    count += h.people.filter((p) => p.result === 'canvassed').length;
  }
  return count;
}

/**
 * The door's surveyed stance. Every survey at the door (each surveyed person
 * plus the anonymous household survey) casts a voice; all agree → that level,
 * any disagreement → 'mixed', no stance recorded → null.
 */
export function supportConsensus(h: CompanionHousehold): KnockResponse | 'mixed' | null {
  const voices: KnockResponse[] = [];
  for (const p of h.people) {
    if (p.survey?.support != null) voices.push(p.survey.support);
  }
  if (h.hh_survey?.support != null) voices.push(h.hh_survey.support);
  const first = voices[0];
  if (first === undefined) return null;
  return voices.every((v) => v === first) ? first : 'mixed';
}

// ---------------------------------------------------------------------------
// Stance — the one thing a walk-list row is coloured by
// ---------------------------------------------------------------------------

/** null = nobody has ever said; 'mixed' = this door disagrees with itself. */
export type DoorStance = CanvassStance | 'mixed' | null;

/**
 * What one person's stance is right now.
 *
 * A survey recorded on this walk beats the CRM's prior read, because it is newer and it is
 * the thing the volunteer standing here just heard. With no survey, the prior ID answers —
 * that is the entire reason it is in the payload. A reminder to vote is not an answer, so the
 * prior read stands after one.
 */
export function personStance(p: CompanionPerson): CanvassStance | null {
  const surveyed = p.survey?.support;
  if (surveyed != null && surveyed !== 'reminded') return KNOCK_RESPONSE_TO_STANCE[surveyed] ?? null;
  return p.support != null ? SUPPORT_LEVEL_TO_STANCE[p.support] : null;
}

/**
 * The whole door's stance, folding every resident plus the anonymous household survey.
 *
 * Unanimity or nothing: a house where one person supports and another opposes is 'mixed',
 * never the average of the two. Averaging would put a confident colour on the doors that
 * most need a conversation.
 */
export function householdStance(h: CompanionHousehold): DoorStance {
  const voices: CanvassStance[] = [];
  for (const p of h.people) {
    const stance = personStance(p);
    if (stance != null) voices.push(stance);
  }
  const hh = h.hh_survey?.support;
  if (hh != null) {
    const stance = KNOCK_RESPONSE_TO_STANCE[hh];
    if (stance != null) voices.push(stance);
  }
  const first = voices[0];
  if (first === undefined) return null;
  return voices.every((v) => v === first) ? first : 'mixed';
}

/** Somebody at this door has already cast a ballot — the green check on the row. */
export function hasVoted(h: CompanionHousehold): boolean {
  return h.people.some(personHasVoted);
}

/**
 * This person has already cast a ballot. Voting is done by people, not by addresses, so
 * anywhere a name is on screen the check belongs on that name; `hasVoted` is only for the
 * collapsed row that has no names to hang it on.
 */
export function personHasVoted(p: CompanionPerson): boolean {
  return p.voting_status != null && VOTED_STATUSES.includes(p.voting_status);
}

/**
 * The residents a door row speaks for: everyone on file who is not reported dead.
 *
 * The one filter `residentSummary` and the row's people count share, so the count on a row
 * can never disagree with the names printed under it.
 */
export function livingResidents(h: CompanionHousehold): CompanionPerson[] {
  return h.people.filter((p) => !p.deceased);
}

/**
 * Residents as one line, with the surname said once.
 *
 * "Heather Gagnon, Ross Gagnon" is the same information as "Heather & Ross Gagnon" and
 * twice the width on a phone. Surnames only fold when EVERY named resident shares one —
 * a blended household gets full names, because that is exactly where the surname matters.
 * Deceased residents are dropped: a canvasser reading a name off a screen and asking for
 * that person at the door is the failure this whole feature exists to prevent.
 */
export function residentSummary(h: CompanionHousehold): string {
  const living = livingResidents(h);
  if (living.length === 0) return '';
  const surnames = new Set(living.map((p) => p.last_name?.trim().toLowerCase()).filter(Boolean));
  const shared = surnames.size === 1 ? living[0]?.last_name?.trim() : null;
  if (shared && living.every((p) => p.last_name?.trim())) {
    const firsts = living.map((p) => firstNameOf(p.name));
    return `${joinNames(firsts)} ${shared}`;
  }
  return living.map((p) => p.name).join(', ');
}

/** "Ann", "Ann & Bo", "Ann, Bo & Cy" — the ampersand only ever separates the last pair. */
function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} & ${names.at(-1)}`;
}

/** Lives here rather than in canvass-ui so the pure derivations don't depend on the view layer. */
export function firstNameOf(name: string): string {
  return name.trim().split(/\s+/)[0] ?? name;
}

// ---------------------------------------------------------------------------
// Me-tab stats
// ---------------------------------------------------------------------------

export interface IssueCount {
  issue: string;
  count: number;
}

export interface MeStats {
  doors_attempted: number;
  doors_total: number;
  conversations: number;
  /** Surveys (person or household) recorded with support = 'supporter'. */
  supporters: number;
  /** People reminded to vote — the GOTV Me tab's first number. */
  reminded: number;
  /** Surveys recorded with support = 'already_voted' — the GOTV Me tab's second number. */
  already_voted: number;
  /** Doors with at least one conversation ÷ doors attempted, as a 0–100 integer. */
  contact_rate: number;
  /** Issues ranked by mentions across all surveys; count desc, then A–Z. */
  top_issues: IssueCount[];
}

export function meStats(households: readonly CompanionHousehold[]): MeStats {
  let attempted = 0;
  let supporters = 0;
  let alreadyVoted = 0;
  let reminded = 0;
  let doorsWithConversation = 0;
  const issueCounts = new Map<string, number>();

  const tally = (survey: CompanionSurveyPrefill | null): void => {
    if (survey == null) return;
    if (survey.support === 'supporter') supporters += 1;
    if (survey.support === 'already_voted') alreadyVoted += 1;
    if (survey.support === 'reminded') reminded += 1;
    for (const issue of survey.issues) issueCounts.set(issue, (issueCounts.get(issue) ?? 0) + 1);
  };

  for (const h of households) {
    if (isAttempted(h)) attempted += 1;
    const talked = h.hh_survey != null || h.people.some((p) => p.result === 'canvassed');
    if (talked) doorsWithConversation += 1;
    tally(h.hh_survey);
    for (const p of h.people) tally(p.survey);
  }

  const top_issues = [...issueCounts.entries()]
    .map(([issue, count]): IssueCount => ({ issue, count }))
    .sort((a, b) => b.count - a.count || a.issue.localeCompare(b.issue));

  return {
    doors_attempted: attempted,
    doors_total: households.length,
    conversations: conversations(households),
    supporters,
    reminded,
    already_voted: alreadyVoted,
    contact_rate: attempted > 0 ? Math.round((doorsWithConversation / attempted) * 100) : 0,
    top_issues,
  };
}

// ---------------------------------------------------------------------------
// Local optimistic overlay — replay queued/acked ops over the server payload
// ---------------------------------------------------------------------------

/**
 * One locally-recorded op. `temp_person_id` exists only for `person_create`:
 * the placeholder id the UI shows until the server ack supplies the real one.
 */
export interface LocalOp {
  op: CompanionOpType;
  temp_person_id?: string;
  /** The turf it was recorded on. Absent on results from older builds, which count for the open turf. */
  turf_id?: string;
}

/** Client-side placeholder ids for people added at the door, pre-ack. */
export function isTempPersonId(id: string): boolean {
  return id.startsWith('tmp-');
}

/** The person id an op targets, if the op type carries one. */
export function opPersonId(op: CompanionOpType): string | null {
  switch (op.type) {
    case 'survey':
      return op.payload.person_id == null ? null : String(op.payload.person_id);
    case 'person_result':
      return String(op.payload.person_id);
    case 'door_outcome':
    case 'clear_outcome':
    case 'person_create':
    case 'yard_sign':
    case 'delivery_result':
      return null;
    default: {
      const _exhaustive: never = op;
      return _exhaustive;
    }
  }
}

function toPrefill(payload: Extract<CompanionOpType, { type: 'survey' }>['payload']): CompanionSurveyPrefill {
  return {
    support: payload.support ?? null,
    issues: [...payload.issues],
    wants_volunteer: payload.wants_volunteer,
    wants_yard_sign: payload.wants_yard_sign,
    set_dnc: payload.set_dnc,
    subscribe: payload.subscribe,
  };
}

/** Whether what is on file was recorded after `op`. Unknown times never count as later. */
export function recordedAfter(onFile: string | null | undefined, op: Pick<CompanionOpType, 'recorded_at'>): boolean {
  return onFile != null && op.recorded_at != null && Date.parse(onFile) > Date.parse(op.recorded_at);
}

/** A request not to be contacted, and a death, are about the people. They hold on every turf. */
function applyContactFacts(h: CompanionHousehold, op: CompanionOpType): void {
  if (op.type === 'survey' && op.payload.set_dnc) {
    if (op.payload.person_id == null) {
      // The server marks the household and everyone in it.
      h.dnc = true;
      for (const person of h.people) person.dnc = true;
      return;
    }
    const person = h.people.find((p) => p.id === String(op.payload.person_id));
    if (person) person.dnc = true;
  } else if (op.type === 'person_result' && op.payload.result === 'deceased') {
    // Reported dead suppresses contact immediately on the server; the card has to
    // agree before the next refresh, or the volunteer sees a name they were just
    // told not to ask for.
    const person = h.people.find((p) => p.id === String(op.payload.person_id));
    if (person) {
      person.deceased = true;
      person.dnc = true;
    }
  }
}

/**
 * Replay local ops over the server households, newest last so the latest action wins — the same
 * "latest knock wins" rule the backend derives from. Pure and non-mutating.
 *
 * The rule is about when a result was recorded, not when it arrived: a door or person result is left
 * out when the server already has a later one, as the server itself will do once this one is sent.
 * `turfId` is the open turf. Door state belongs to one turf, so a result recorded on another turf only
 * brings what belongs to the household on every turf: do-not-contact, a death, a person added at the
 * door, and its yard sign.
 */
export function applyLocalOps(
  households: readonly CompanionHousehold[],
  ops: readonly LocalOp[],
  turfId: string | null = null,
): CompanionHousehold[] {
  const byId = new Map<string, CompanionHousehold>(
    households.map((h) => [h.id, { ...h, people: h.people.map((p): CompanionPerson => ({ ...p })) }]),
  );

  for (const entry of ops) {
    const op = entry.op;
    const h = byId.get(String(op.payload.household_id));
    if (!h) continue;
    applyContactFacts(h, op);
    const elsewhere = turfId != null && entry.turf_id != null && entry.turf_id !== turfId;
    if (elsewhere && op.type !== 'person_create' && op.type !== 'yard_sign') continue;
    const doorIsLater = recordedAfter(h.door_recorded_at, op);
    switch (op.type) {
      case 'survey': {
        const prefill = toPrefill(op.payload);
        // Somebody talked, so an earlier "Nobody home" no longer describes the door.
        if (!doorIsLater) h.door_outcome = null;
        if (op.payload.person_id == null) {
          // A later door outcome, or taking one back, leaves an earlier household survey in place. The
          // time on file does not say which of the two it belongs to, so a survey on file is kept.
          if (!doorIsLater || h.hh_survey == null) h.hh_survey = prefill;
          if (!doorIsLater) h.door_recorded_at = op.recorded_at ?? h.door_recorded_at;
        } else {
          const person = h.people.find((p) => p.id === String(op.payload.person_id));
          if (person) {
            if (!recordedAfter(person.recorded_at, op)) {
              person.result = 'canvassed';
              person.survey = prefill;
              person.recorded_at = op.recorded_at ?? person.recorded_at;
            }
            // Sent only when the volunteer changed it, which includes a correction back to "not a senior".
            if (op.payload.senior !== undefined) person.senior = op.payload.senior;
            if (op.payload.contact_email) person.has_email = true;
          }
        }
        break;
      }
      case 'person_result': {
        const person = h.people.find((p) => p.id === String(op.payload.person_id));
        if (person && !recordedAfter(person.recorded_at, op)) {
          person.result = op.payload.result;
          person.survey = null;
          person.recorded_at = op.recorded_at ?? person.recorded_at;
        }
        break;
      }
      case 'yard_sign': {
        const { delivered } = op.payload;
        // On an outing, an undo older than the delivery on file does not take that delivery back. An
        // undo never takes back what staff or a colleague delivered.
        if (!delivered && h.delivery_status !== undefined && doorIsLater) break;
        // Only ever moves an existing request between its two doorstep states. A door with
        // no request stays null: the request the server creates in that case comes back on
        // the next refresh, and inventing one here would show a request that may not exist.
        if (h.yard_sign && (delivered ? h.yard_sign.status !== 'delivered' : h.yard_sign.delivered_by_you !== false)) {
          h.yard_sign = {
            ...h.yard_sign,
            status: delivered ? 'delivered' : 'requested',
            delivered_by_you: delivered,
          };
        }
        // On a delivery outing the same tap is the door's whole state. Guarded on the
        // field's presence — only delivery payloads carry it, and inventing one on a
        // canvass door would paint delivery chrome where none belongs.
        if (
          !elsewhere &&
          h.delivery_status !== undefined &&
          (delivered ? h.delivery_status !== 'delivered' : h.delivered_by_you !== false)
        ) {
          h.delivery_status = delivered ? 'delivered' : 'pending';
          h.delivered_by_you = delivered;
        }
        break;
      }
      case 'delivery_result':
        // The server notes a failed attempt on open requests only, so a delivery stays a delivery.
        if (h.delivery_status !== undefined && h.delivery_status !== 'delivered') h.delivery_status = 'undeliverable';
        break;
      case 'door_outcome':
        // A resident who talked later replaces it too.
        if (doorIsLater || h.people.some((p) => p.result === 'canvassed' && recordedAfter(p.recorded_at, op))) break;
        h.door_outcome = op.payload.outcome;
        h.door_recorded_at = op.recorded_at ?? h.door_recorded_at;
        break;
      case 'clear_outcome':
        if (doorIsLater) break;
        h.door_outcome = null;
        h.door_recorded_at = op.recorded_at ?? h.door_recorded_at;
        break;
      case 'person_create': {
        const id = entry.temp_person_id ?? `tmp-${op.op_id}`;
        if (!h.people.some((p) => p.id === id)) {
          const name = op.payload.name.trim();
          const space = name.lastIndexOf(' ');
          h.people.push({
            id,
            name,
            // Split the same way the server does, so the row folds surnames identically
            // before and after the ack swaps the real id in.
            last_name: space > 0 ? name.slice(space + 1) : null,
            dnc: h.dnc,
            support: null,
            voting_status: null,
            deceased: false,
            senior: null,
            result: null,
            survey: null,
          });
        }
        break;
      }
      default: {
        const _exhaustive: never = op;
        void _exhaustive;
      }
    }
  }

  return households.map((h) => byId.get(h.id) ?? h);
}
