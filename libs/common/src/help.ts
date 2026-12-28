/**
 * Entry point for the Help Center (`@common/help`): the text of every article and the functions that
 * read it. Only the website imports it, for its `/docs` pages. The CRM links to those pages (`helpUrl`)
 * and searches `@common/help-index`; `tools/deploy/check-no-help-text.ts` fails when its build has article text.
 */
export type {
  HelpArticle,
  HelpBlock,
  HelpCategory,
  HelpCategoryId,
  HelpStep,
  HelpKeyRow,
  HelpInlineSegment,
} from './lib/help/help-types';
export {
  parseHelpInline,
  stripHelpInline,
  blockToPlainText,
  articleToPlainText,
  readingMinutes,
} from './lib/help/help-types';

export {
  HELP_CATEGORIES,
  HELP_ARTICLES,
  POPULAR_ARTICLE_IDS,
  getHelpArticle,
  getHelpCategory,
  articlesInCategory,
  relatedArticles,
  categoryNeighbors,
} from './lib/help/help-content';

export type { HelpHighlightSegment, HelpSearchResult } from './lib/help/help-search';
export { searchHelp, highlightTerms } from './lib/help/help-search';

export type { HelpRouteTarget } from './lib/help/help-links';
export { classifyHelpRoute } from './lib/help/help-links';

export { blockToMarkdown, articleToMarkdown, toPublicLinks } from './lib/help/help-markdown';
