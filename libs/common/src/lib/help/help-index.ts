import { getHelpCategory, HELP_ARTICLES } from './help-content';

import type { HelpIndexEntry } from './help-index-types';

/** The index as the articles have it now; `help-index.generated.ts` is a saved copy. */
export function buildHelpIndex(): HelpIndexEntry[] {
  return HELP_ARTICLES.map(({ id, title, summary, keywords, category }) => ({
    id,
    title,
    summary,
    keywords,
    category: getHelpCategory(category)?.label ?? '',
  }));
}
