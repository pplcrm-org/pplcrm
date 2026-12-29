import { categoryNeighbors, getHelpArticle, getHelpCategory, readingMinutes, relatedArticles } from '@common/help';

import type { DocsLink, DocsPage } from './docs-page';

import type { HelpArticle } from '@common/help';

function toLink({ id, title }: HelpArticle): DocsLink {
  return { id, title };
}

/** Runs only while the site is built: it needs every article, and a visitor downloads one. */
export function buildDocsPage(id: string): DocsPage | undefined {
  const article = getHelpArticle(id);
  if (!article) return undefined;
  const { prev, next } = categoryNeighbors(article);
  return {
    article,
    categoryLabel: getHelpCategory(article.category)?.label ?? '',
    minutes: readingMinutes(article),
    related: relatedArticles(article).map(toLink),
    ...(prev && { prev: toLink(prev) }),
    ...(next && { next: toLink(next) }),
  };
}
