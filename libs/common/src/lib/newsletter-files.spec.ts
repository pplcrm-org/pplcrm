import { describe, expect, it } from 'vitest';

import {
  MAX_NEWSLETTER_FILES_BYTES,
  newsletterFilesTooLarge,
  newsletterFilesTooLargeMessage,
} from './newsletter-files';

describe('the size of the files of one newsletter', () => {
  it('counts them together, also when a size comes from the database as text', () => {
    const half = String(MAX_NEWSLETTER_FILES_BYTES / 2);
    const files = [
      { filename: 'a.pdf', size_bytes: half },
      { filename: 'b.pdf', size_bytes: half },
    ];
    expect(newsletterFilesTooLarge(files)).toBe(false);
    expect(newsletterFilesTooLarge([...files, { filename: 'c.txt', size_bytes: 1 }])).toBe(true);
  });

  it('names every file with its size in the refusal', () => {
    expect(newsletterFilesTooLargeMessage([{ filename: 'a.pdf', size_bytes: MAX_NEWSLETTER_FILES_BYTES + 1 }])).toBe(
      'The files of one newsletter can have up to 20 MB together. These have more: "a.pdf" (20.1 MB).',
    );
  });
});
