import { describe, expect, it } from 'vitest';

import { helpUrl } from './help-url';

describe('helpUrl', () => {
  it('opens the page of an article, or the list of articles', () => {
    expect(helpUrl('import')).toBe('https://pplcrm.com/docs/import');
    expect(helpUrl()).toBe('https://pplcrm.com/docs');
  });

  it('keeps an odd id inside the docs pages', () => {
    expect(helpUrl('../pricing?x')).toBe('https://pplcrm.com/docs/..%2Fpricing%3Fx');
  });
});
