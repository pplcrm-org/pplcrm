/**
 * Entry point for the list of help articles (`@common/help-index`): titles and summaries, not the text.
 * The text is in `@common/help`, which only the website may import.
 */
export type { HelpIndexEntry } from './lib/help/help-index-types';
export type { HelpArticleId } from './lib/help/help-index.generated';
export { searchHelpIndex } from './lib/help/help-index-search';
