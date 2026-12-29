import type { HelpArticle } from '@common/help-format';

/** A link to another article. */
export interface DocsLink {
  readonly id: string;
  readonly title: string;
}

/** Everything the page of one article shows. */
export interface DocsPage {
  readonly article: HelpArticle;
  readonly categoryLabel: string;
  readonly minutes: number;
  readonly related: readonly DocsLink[];
  readonly prev?: DocsLink;
  readonly next?: DocsLink;
}
