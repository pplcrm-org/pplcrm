import { computed, signal } from '@angular/core';

import type { EmailBlock } from './newsletter-templates';

/** How many steps Undo can go back. The same cap as the data grid's undo (undo-redo-mgr.ts). */
export const MAX_UNDO_STEPS = 50;

/** One state of the block list that Undo or Redo can return to. */
interface HistoryEntry {
  /** A private copy of the block list. */
  blocks: EmailBlock[];
  /** What the change between this state and the next one did, e.g. "delete block". */
  label: string;
  /** The block the change was about, so Undo and Redo can select it again. */
  blockId: string | undefined;
}

/** What `undo()` and `redo()` hand back: the block list to show and the block to select. */
export interface HistoryRestore {
  blocks: EmailBlock[];
  blockId: string | undefined;
}

/** How a change is recorded. */
export interface RecordOptions {
  /**
   * Changes that carry the same key one after another count as one step. The editor passes one key
   * per field ("the text of block 3", "the colour of block 3"), so typing a sentence or dragging a
   * colour picker is one step, not one step per letter or per pixel.
   */
  mergeKey?: string;
  /** The block the change was about. */
  blockId?: string;
}

/**
 * Undo and Redo for the newsletter editor's block list.
 *
 * The editor changes blocks in place (typing writes `block.content` on the same object), so every
 * state kept here is a deep copy, and `undo()`/`redo()` hand back a fresh copy as well. A recorded
 * change that leaves the blocks exactly as they were is not a step.
 */
export class BlockHistory {
  private readonly past = signal<HistoryEntry[]>([]);
  private readonly future = signal<HistoryEntry[]>([]);
  /** A copy of the blocks as they were after the last recorded change. */
  private current: EmailBlock[] = [];
  private currentJson = '[]';
  /** The merge key of the last recorded change; null once anything else has happened. */
  private lastMergeKey: string | null = null;

  public readonly canUndo = computed(() => this.past().length > 0);
  public readonly canRedo = computed(() => this.future().length > 0);
  /** What Undo would take back, e.g. "delete block"; undefined when there is nothing to undo. */
  public readonly undoLabel = computed(() => this.past().at(-1)?.label);
  /** What Redo would put back; undefined when there is nothing to redo. */
  public readonly redoLabel = computed(() => this.future().at(-1)?.label);

  /** Starts over from these blocks, with nothing to undo or redo. */
  public reset(blocks: readonly EmailBlock[]): void {
    this.setCurrent(blocks);
    this.past.set([]);
    this.future.set([]);
    this.lastMergeKey = null;
  }

  /** Records that the blocks are now `blocks`, as the result of the change named by `label`. */
  public record(blocks: readonly EmailBlock[], label: string, options: RecordOptions = {}): void {
    const json = JSON.stringify(blocks);
    if (json === this.currentJson) return;

    const mergeKey = options.mergeKey ?? null;
    const merging = mergeKey !== null && mergeKey === this.lastMergeKey && this.past().length > 0;
    if (!merging) {
      const entry: HistoryEntry = { blocks: this.current, label, blockId: options.blockId };
      this.past.update((steps) => [...steps, entry].slice(-MAX_UNDO_STEPS));
    }
    this.future.set([]);
    this.setCurrent(blocks, json);
    this.lastMergeKey = mergeKey;
  }

  /**
   * Ends the current run of merged changes, so the next change is a step of its own even when it
   * is to the same field. The editor calls this when another block is selected.
   */
  public breakMerge(): void {
    this.lastMergeKey = null;
  }

  /** Steps back one change. Returns the blocks to show, or null when there is nothing to undo. */
  public undo(): HistoryRestore | null {
    const target = this.past().at(-1);
    if (!target) return null;
    this.past.update((steps) => steps.slice(0, -1));
    this.future.update((steps) => [...steps, { ...target, blocks: this.current }].slice(-MAX_UNDO_STEPS));
    this.setCurrent(target.blocks);
    this.lastMergeKey = null;
    return { blocks: cloneBlocks(target.blocks), blockId: target.blockId };
  }

  /** Puts back the last undone change. Returns the blocks to show, or null when there is nothing to redo. */
  public redo(): HistoryRestore | null {
    const target = this.future().at(-1);
    if (!target) return null;
    this.future.update((steps) => steps.slice(0, -1));
    this.past.update((steps) => [...steps, { ...target, blocks: this.current }].slice(-MAX_UNDO_STEPS));
    this.setCurrent(target.blocks);
    this.lastMergeKey = null;
    return { blocks: cloneBlocks(target.blocks), blockId: target.blockId };
  }

  private setCurrent(blocks: readonly EmailBlock[], json = JSON.stringify(blocks)): void {
    this.current = cloneBlocks(blocks);
    this.currentJson = json;
  }
}

/** A deep copy of a block list. Blocks are plain JSON data. */
function cloneBlocks(blocks: readonly EmailBlock[]): EmailBlock[] {
  return structuredClone([...blocks]);
}
