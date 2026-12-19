import { describe, expect, it } from 'vitest';

import { appendNote } from './append-note';

describe('appendNote', () => {
  it('keeps the old note and adds the new one under it', () => {
    expect(appendNote('Old', ' New ')).toBe('Old\n\nNew');
    expect(appendNote(null, 'New')).toBe('New');
    expect(appendNote('  ', 'New')).toBe('New');
  });

  it('leaves the note alone when there is nothing new to say', () => {
    expect(appendNote('Old', null)).toBe('Old');
    expect(appendNote('Old', '  ')).toBe('Old');
    expect(appendNote('Old\n\nNew', 'New')).toBe('Old\n\nNew');
    expect(appendNote(null, null)).toBeNull();
  });
});
