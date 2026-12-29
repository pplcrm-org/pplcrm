/**
 * Entry point for showing help text (`@common/help-format`): the types and the functions that read the
 * mini-markup, without any article. A page that imports these from `@common/help` downloads every article.
 */
export type { HelpArticle, HelpBlock, HelpCategory, HelpInlineSegment } from './lib/help/help-types';
export { parseHelpInline } from './lib/help/help-types';
export { classifyHelpRoute } from './lib/help/help-links';
