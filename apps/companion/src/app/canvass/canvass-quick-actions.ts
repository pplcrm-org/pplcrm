import type { CompanionHousehold, KnockResponse, TurfMode } from '@common/companion';

import { isAttempted, livingResidents } from './canvass-derive';
import type { CanvassStore } from './canvass-store';

/** The one-tap outcomes a list row offers; which set depends on the turf's mode. */
export type QuickActionId =
  | 'supporter'
  | 'undecided'
  | 'non_supporter'
  | 'reminded'
  | 'already_voted'
  | 'not_home'
  | 'delivered'
  | 'cant_deliver';

export interface QuickAction {
  id: QuickActionId;
  label: string;
  /** What the volunteer came to do, so its button is the filled one. */
  main?: true;
  /** The button after the main one, when at least one more text button follows. */
  second?: true;
}

/**
 * The row-level one-tap outcomes, shared by the walk list and the drive list so the two
 * views never drift apart on what a row can record (operator rule 2026-09-05: the list row
 * is the primary recording surface; the door screen is for the uncommon work).
 *
 * A persuasion walk records a stance or a miss; a GOTV walk the reminder, the ballot
 * already cast, or the miss; a delivery outing the drop-off or its failure. The words are
 * also the storage: "Reminded" is an answer of its own that changes nobody's support level, and
 * "Already voted" is the survey answer of the same name.
 * "Undecided" sits on the persuasion row because it is the commonest answer after a miss
 * (operator, 2026-09-07).
 */
export function quickActionsFor(mode: TurfMode): QuickAction[] {
  if (mode === 'gotv') {
    return [
      { id: 'reminded', label: 'Reminded', main: true },
      { id: 'already_voted', label: 'Already voted', second: true },
      { id: 'not_home', label: 'Nobody home' },
    ];
  }
  if (mode === 'delivery') {
    // "Couldn't deliver" needs a reason, so it opens the door screen where one is
    // picked — a reasonless record would tell the office nothing about the retry.
    return [
      { id: 'delivered', label: 'Delivered', main: true },
      { id: 'cant_deliver', label: 'Couldn’t deliver' },
    ];
  }
  return [
    { id: 'supporter', label: 'Supporter' },
    { id: 'undecided', label: 'Undecided' },
    { id: 'non_supporter', label: 'Non-supporter' },
    { id: 'not_home', label: 'Nobody home' },
  ];
}

/**
 * Quick actions live on doors still owed a visit; a DNC door records nothing at all.
 * A delivery row keys off its delivery state too. Its door is do-not-contact only when the
 * whole household asked for that, which is a later wish than the request being delivered.
 */
export function showQuickActionsFor(mode: TurfMode, h: CompanionHousehold): boolean {
  if (mode === 'delivery') return h.delivery_status === 'pending' && !h.dnc;
  return !h.dnc && !isAttempted(h);
}

/**
 * Perform a row's one-tap outcome, with a confirmation (and its Undo) when it was recorded. Actions that need more
 * from the volunteer (whose ballot, why undeliverable) open the door screen instead of
 * guessing — the store's view signal is the navigation.
 */
export function performQuickAction(store: CanvassStore, h: CompanionHousehold, action: QuickActionId): void {
  switch (action) {
    case 'delivered':
      if (store.deliverDoor(h.id, true)) store.confirmResult('Marked delivered');
      return;
    case 'cant_deliver':
      // The door screen collects the reason.
      store.view.set({ kind: 'household', household_id: h.id });
      return;
    case 'not_home':
      if (store.doorOutcome(h.id, 'no_answer') === 'set') store.confirmResult('Marked “Nobody home”');
      return;
    case 'supporter':
      quickStance(store, h, 'supporter', 'supporter');
      return;
    case 'undecided':
      quickStance(store, h, 'undecided', 'undecided');
      return;
    case 'non_supporter':
      quickStance(store, h, 'non_supporter', 'non-supporter');
      return;
    case 'reminded': {
      const target = quickTargetId(h);
      if (!store.quickSurvey(h.id, target, 'reminded')) return;
      store.confirmResult(target ? `Reminded ${targetName(h, target)} to vote` : 'Reminded the household to vote');
      return;
    }
    case 'already_voted': {
      // "Already voted" is a fact about one person's ballot. With several residents the
      // row cannot know whose, so the door opens for the volunteer to say who — an
      // anonymous version would record a conversation but lose the turnout fact.
      const target = quickTargetId(h);
      if (target == null && livingResidents(h).length > 0) {
        store.view.set({ kind: 'household', household_id: h.id });
        return;
      }
      if (store.quickSurvey(h.id, target, 'already_voted')) store.confirmResult('Marked “Already voted”');
      return;
    }
    default: {
      const _exhaustive: never = action;
      void _exhaustive;
    }
  }
}

/**
 * A row-level stance tap, with a confirmation that says WHO it was recorded for
 * (operator, 2026-09-07): with one resident it names them; with several it is a
 * household-level answer, and the toast says so and points at the door screen for
 * per-person recording — otherwise a volunteer reasonably believes they just marked
 * every listed person a supporter.
 */
function quickStance(store: CanvassStore, h: CompanionHousehold, support: KnockResponse, word: string): void {
  const target = quickTargetId(h);
  if (!store.quickSurvey(h.id, target, support)) return;
  store.confirmResult(
    target
      ? `Marked ${targetName(h, target)} ${word}`
      : `Marked the household ${word}. Open the door to record each person`,
  );
}

/** The tapped person's name for the confirmation; falls back to the generic word. */
function targetName(h: CompanionHousehold, personId: string): string {
  return h.people.find((p) => p.id === personId)?.name ?? 'this resident';
}

/** The one living, contactable resident this row speaks for — or null (record door-level). */
function quickTargetId(h: CompanionHousehold): string | null {
  const candidates = livingResidents(h).filter((p) => !p.dnc);
  const only = candidates.length === 1 ? candidates[0] : undefined;
  return only?.id ?? null;
}
