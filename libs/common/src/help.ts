/**
 * Entry point for the Help Center (`@common/help`): the text of every article and the functions that
 * read it. It is separate from `@common` because the articles are large and few screens need them.
 * An app that must stay small imports this file with a dynamic `import()` or from a lazy page only.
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
