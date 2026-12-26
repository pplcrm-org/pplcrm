import { describe, it, expect } from 'vitest';
import {
  createBlock,
  insertBlockAt,
  isEmailBlockType,
  moveBlock,
  tryImportHtmlToBlocks,
  EMAIL_BLOCK_TYPES,
} from './newsletter-block-ops';
import type { EmailBlock } from './newsletter-templates';

function makeList(...ids: string[]): EmailBlock[] {
  return ids.map((id) => ({ id, type: 'text', content: id }));
}

describe('moveBlock', () => {
  it('should move a block forward within the list', () => {
    const list = makeList('a', 'b', 'c');
    const result = moveBlock(list, 0, 2);
    expect(result.map((b) => b.id)).toEqual(['b', 'c', 'a']);
  });

  it('should move a block backward within the list', () => {
    const list = makeList('a', 'b', 'c');
    const result = moveBlock(list, 2, 0);
    expect(result.map((b) => b.id)).toEqual(['c', 'a', 'b']);
  });

  it('should clamp a destination beyond the end to the last position', () => {
    const list = makeList('a', 'b', 'c');
    const result = moveBlock(list, 0, 99);
    expect(result.map((b) => b.id)).toEqual(['b', 'c', 'a']);
  });

  it('should clamp a negative destination to the first position', () => {
    const list = makeList('a', 'b', 'c');
    const result = moveBlock(list, 2, -5);
    expect(result.map((b) => b.id)).toEqual(['c', 'a', 'b']);
  });

  it('should be a no-op copy when the source index is out of range', () => {
    const list = makeList('a', 'b', 'c');
    expect(moveBlock(list, -1, 1).map((b) => b.id)).toEqual(['a', 'b', 'c']);
    expect(moveBlock(list, 3, 0).map((b) => b.id)).toEqual(['a', 'b', 'c']);
  });

  it('should never mutate the input list', () => {
    const list = makeList('a', 'b', 'c');
    const result = moveBlock(list, 0, 2);
    expect(list.map((b) => b.id)).toEqual(['a', 'b', 'c']);
    expect(result).not.toBe(list);
  });
});

describe('insertBlockAt', () => {
  const block: EmailBlock = { id: 'new', type: 'heading', content: 'New' };

  it('should insert at the start', () => {
    const result = insertBlockAt(makeList('a', 'b'), block, 0);
    expect(result.map((b) => b.id)).toEqual(['new', 'a', 'b']);
  });

  it('should insert in the middle', () => {
    const result = insertBlockAt(makeList('a', 'b'), block, 1);
    expect(result.map((b) => b.id)).toEqual(['a', 'new', 'b']);
  });

  it('should insert at the end', () => {
    const result = insertBlockAt(makeList('a', 'b'), block, 2);
    expect(result.map((b) => b.id)).toEqual(['a', 'b', 'new']);
  });

  it('should clamp out-of-range indices into the list bounds', () => {
    expect(insertBlockAt(makeList('a', 'b'), block, -3).map((b) => b.id)).toEqual(['new', 'a', 'b']);
    expect(insertBlockAt(makeList('a', 'b'), block, 99).map((b) => b.id)).toEqual(['a', 'b', 'new']);
  });

  it('should insert into an empty list', () => {
    expect(insertBlockAt([], block, 0).map((b) => b.id)).toEqual(['new']);
  });

  it('should never mutate the input list', () => {
    const list = makeList('a', 'b');
    const result = insertBlockAt(list, block, 1);
    expect(list.map((b) => b.id)).toEqual(['a', 'b']);
    expect(result).not.toBe(list);
  });
});

describe('createBlock', () => {
  it('should give every block a fresh id and shared padding defaults', () => {
    const a = createBlock('heading');
    const b = createBlock('heading');
    expect(a.id).not.toBe(b.id);
    expect(a.styles?.paddingTop).toBe('16');
    expect(a.styles?.paddingBottom).toBe('16');
  });
});

describe('isEmailBlockType', () => {
  it('should accept every known block type', () => {
    for (const type of EMAIL_BLOCK_TYPES) {
      expect(isEmailBlockType(type)).toBe(true);
    }
  });

  it('should reject unknown strings and non-strings', () => {
    expect(isEmailBlockType('table')).toBe(false);
    expect(isEmailBlockType(undefined)).toBe(false);
    expect(isEmailBlockType({ type: 'heading' })).toBe(false);
  });
});

describe('tryImportHtmlToBlocks', () => {
  it('should map headings, paragraphs, and hr to blocks', () => {
    const blocks = tryImportHtmlToBlocks('<h1>Title</h1><p>Body text.</p><hr><h3>Small</h3>');
    expect(blocks?.map((b) => b.type)).toEqual(['heading', 'text', 'divider', 'heading']);
    expect(blocks?.[0]?.content).toBe('Title');
    expect(blocks?.[0]?.styles?.fontSize).toBe('28px');
    expect(blocks?.[3]?.styles?.fontSize).toBe('20px');
  });

  it('should keep <br> inside a paragraph as a line break', () => {
    const blocks = tryImportHtmlToBlocks('<p>Line one<br>Line two</p>');
    expect(blocks?.[0]?.content).toBe('Line one<br>Line two');
    expect(blocks?.[0]?.contentFormat).toBe('html');
  });

  it('should import paragraphs with bold, italic and links, keeping their formatting', () => {
    const blocks = tryImportHtmlToBlocks(
      '<p>See <a href="https://x.com" target="_blank">our <b>site</b></a>, <i>today</i>, {FirstName|there}.</p>',
    );
    expect(blocks?.map((b) => b.type)).toEqual(['text']);
    expect(blocks?.[0]?.content).toBe(
      'See <a href="https://x.com">our <strong>site</strong></a>, <em>today</em>, {FirstName|there}.',
    );
  });

  it('should escape stray top-level text that looks like markup', () => {
    const blocks = tryImportHtmlToBlocks('Tom &amp; Ann &lt;3');
    expect(blocks?.[0]?.content).toBe('Tom &amp; Ann &lt;3');
  });

  it('should wrap stray top-level text in a text block', () => {
    const blocks = tryImportHtmlToBlocks('Just some words');
    expect(blocks?.map((b) => b.type)).toEqual(['text']);
    expect(blocks?.[0]?.content).toBe('Just some words');
  });

  it('should refuse content that would not survive the round-trip', () => {
    expect(tryImportHtmlToBlocks('<p>Some <span style="color:red">red</span> text</p>')).toBeNull();
    expect(tryImportHtmlToBlocks('<p>Some <u>underlined</u> text</p>')).toBeNull();
    expect(tryImportHtmlToBlocks('<p>An <img src="x.png" alt="x"> image</p>')).toBeNull();
    expect(tryImportHtmlToBlocks('<p>A <a href="javascript:alert(1)">bad link</a></p>')).toBeNull();
    expect(tryImportHtmlToBlocks('<h2>Some <strong>bold</strong> heading</h2>')).toBeNull();
    expect(tryImportHtmlToBlocks('<table><tr><td>cell</td></tr></table>')).toBeNull();
    expect(tryImportHtmlToBlocks('<div><p>wrapped</p></div>')).toBeNull();
  });

  it('should return null for empty or comment-only input', () => {
    expect(tryImportHtmlToBlocks('')).toBeNull();
    expect(tryImportHtmlToBlocks('<!-- nothing here -->')).toBeNull();
  });
});
