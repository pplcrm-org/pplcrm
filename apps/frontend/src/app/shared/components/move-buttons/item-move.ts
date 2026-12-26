import type { WritableSignal } from '@angular/core';

/** One item moved within its list. A drop event of the drag-and-drop library has these fields as well. */
export interface ItemMove {
  previousIndex: number;
  currentIndex: number;
}

/** The list after the move, or null when the move changes nothing. */
export function moveItem<T>(items: readonly T[], { previousIndex: from, currentIndex: to }: ItemMove): T[] | null {
  if (from === to || to < 0 || to >= items.length) return null;
  const next = [...items];
  const [moved] = next.splice(from, 1);
  if (from < 0 || moved === undefined) return null;
  next.splice(to, 0, moved);
  return next;
}

/**
 * Moves an item on screen at once and saves the new order. The Move up button is easily pressed several
 * times in a row, so the saves run one after the other: an earlier order never replaces a later one.
 *
 * When the newest save fails, the list goes back to the last order that was stored and the error is passed
 * on. A list that was replaced in the meantime, for example by opening another record, is left alone.
 *
 * @returns a function that resolves to false when the move changes nothing, and otherwise to true once saved.
 */
export function createOrderSaver<T>(
  items: WritableSignal<T[]>,
): (move: ItemMove, save: (items: T[]) => Promise<unknown>) => Promise<boolean> {
  let queue: Promise<unknown> = Promise.resolve();
  /** The moves made since the list was last read: the order on screen, and the last one stored. */
  let moves: { shown: T[]; stored: T[] } | null = null;

  return async (move, save) => {
    const before = items();
    const next = moveItem(before, move);
    if (!next) return false;
    const current = moves?.shown === before ? moves : { shown: before, stored: before };
    moves = current;
    current.shown = next;
    items.set(next);

    const saving = queue.then(() => save(next));
    queue = saving.catch(() => undefined);
    try {
      await saving;
      current.stored = next;
    } catch (err) {
      if (items() === next) items.set(current.stored);
      throw err;
    }
    return true;
  };
}
