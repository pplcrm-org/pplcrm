import { HELP_INDEX } from './help-index.generated';
import { scoreHelpText } from './help-score';

import type { HelpIndexEntry } from './help-index-types';

/** Articles whose title, summary, keywords or category match every word of the query, best match first. */
export function searchHelpIndex(query: string): HelpIndexEntry[] {
  return HELP_INDEX.map((entry) => ({ entry, score: scoreHelpText(entry, query) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.entry.title.localeCompare(b.entry.title))
    .map(({ entry }) => entry);
}
