import { describe, expect, it } from 'vitest';

import { BlockHistory, MAX_UNDO_STEPS } from './newsletter-block-history';
import type { EmailBlock } from './newsletter-templates';

function heading(id: string, content: string): EmailBlock {
  return { id, type: 'heading', content };
}

describe('BlockHistory', () => {
  it('has nothing to undo or redo after a reset', () => {
    const history = new BlockHistory();
    history.reset([heading('a', 'Hello')]);

    expect(history.canUndo()).toBe(false);
    expect(history.canRedo()).toBe(false);
    expect(history.undo()).toBeNull();
    expect(history.redo()).toBeNull();
  });

  it('undoes a deleted block and redoes the deletion', () => {
    const history = new BlockHistory();
    const start = [heading('a', 'One'), heading('b', 'Two')];
    history.reset(start);
    history.record([start[0] as EmailBlock], 'delete block', { blockId: 'b' });

    expect(history.undoLabel()).toBe('delete block');
    const undone = history.undo();
    expect(undone?.blocks.map((b) => b.id)).toEqual(['a', 'b']);
    expect(undone?.blockId).toBe('b');
    expect(history.redoLabel()).toBe('delete block');

    const redone = history.redo();
    expect(redone?.blocks.map((b) => b.id)).toEqual(['a']);
    expect(history.canRedo()).toBe(false);
  });

  it('keeps its own copies, so later in-place edits do not change a saved state', () => {
    const history = new BlockHistory();
    const block = heading('a', 'Before');
    history.reset([block]);
    block.content = 'After';
    history.record([block], 'edit text');
    block.content = 'Changed again without recording';

    expect(history.undo()?.blocks[0]?.content).toBe('Before');
    expect(history.redo()?.blocks[0]?.content).toBe('After');
  });

  it('counts changes with the same merge key in a row as one step', () => {
    const history = new BlockHistory();
    history.reset([heading('a', '')]);
    for (const text of ['H', 'He', 'Hel', 'Hell', 'Hello']) {
      history.record([heading('a', text)], 'edit text', { mergeKey: 'content:a' });
    }

    expect(history.undo()?.blocks[0]?.content).toBe('');
    expect(history.canUndo()).toBe(false);
  });

  it('starts a new step when the merge run is broken or another field changes', () => {
    const history = new BlockHistory();
    history.reset([heading('a', '')]);
    history.record([heading('a', 'Hi')], 'edit text', { mergeKey: 'content:a' });
    history.breakMerge();
    history.record([heading('a', 'Hi there')], 'edit text', { mergeKey: 'content:a' });
    history.record([{ ...heading('a', 'Hi there'), styles: { color: '#f00' } }], 'change style', {
      mergeKey: 'style.color:a',
    });

    expect(history.undo()?.blocks[0]?.styles).toBeUndefined();
    expect(history.undo()?.blocks[0]?.content).toBe('Hi');
    expect(history.undo()?.blocks[0]?.content).toBe('');
  });

  it('does not record a change that leaves the blocks as they were', () => {
    const history = new BlockHistory();
    history.reset([heading('a', 'Same')]);
    history.record([heading('a', 'Same')], 'edit text');

    expect(history.canUndo()).toBe(false);
  });

  it('clears redo when a new change is made after an undo', () => {
    const history = new BlockHistory();
    history.reset([heading('a', '1')]);
    history.record([heading('a', '2')], 'edit text');
    history.undo();
    history.record([heading('a', '3')], 'edit text');

    expect(history.canRedo()).toBe(false);
  });

  it(`keeps at most ${MAX_UNDO_STEPS} steps`, () => {
    const history = new BlockHistory();
    history.reset([heading('a', '0')]);
    for (let i = 1; i <= MAX_UNDO_STEPS + 10; i++) history.record([heading('a', String(i))], 'edit text');

    let steps = 0;
    let last: string | undefined;
    for (let restored = history.undo(); restored; restored = history.undo()) {
      steps++;
      last = restored.blocks[0]?.content;
    }
    expect(steps).toBe(MAX_UNDO_STEPS);
    expect(last).toBe('10');
  });
});
