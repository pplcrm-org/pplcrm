import { describe, expect, it } from 'vitest';

import { buildHelpIndex } from './help-index';
import { HELP_INDEX } from './help-index.generated';
import { searchHelpIndex } from './help-index-search';

describe('the help index that the CRM searches', () => {
  it('matches the articles (otherwise run `npx nx run common:generate-help-index`)', () => {
    expect(HELP_INDEX).toEqual(buildHelpIndex());
  });

  it('finds articles by title and by keyword, the best match first', () => {
    expect(searchHelpIndex('duplicates')[0]?.id).toBe('duplicates');
    expect(searchHelpIndex('excel').map((entry) => entry.id)).toContain('import');
  });

  it('needs every word to match, and finds nothing for a blank query', () => {
    expect(searchHelpIndex('duplicates zzzznothing')).toEqual([]);
    expect(searchHelpIndex('  ')).toEqual([]);
  });
});
