import { Component, computed, signal } from '@angular/core';
import { RouterLink } from '@angular/router';

import { HELP_CATEGORIES, HELP_INDEX, searchHelpIndex } from '@common/help-index';

import { SiteFooter } from '../ui/site-footer';
import { SiteHeader } from '../ui/site-header';
import { SiteIcon } from '../ui/site-icon';
import { SIGNUP_URL } from '../ui/site-nav';

import type { HelpHighlightSegment } from '@common/help';
import type { HelpCategory } from '@common/help-format';
import type { HelpIndexEntry } from '@common/help-index';

type SearchHelp = typeof import('@common/help').searchHelp;

interface DocsSearchResult {
  readonly article: Pick<HelpIndexEntry, 'id' | 'title'>;
  readonly snippet: readonly HelpHighlightSegment[];
}

/** One category card: the category plus every article in it (display order). */
interface DocsSection {
  readonly category: HelpCategory;
  readonly icon: string;
  readonly articles: readonly HelpIndexEntry[];
}

/**
 * The Help Center's first page; the CRM links here. Every article is listed under
 * its category as a plain `/docs/:id` link, so the whole library is reachable by a
 * crawler from this one static page. The search box covers the full
 * article text, which is downloaded when a visitor starts to search.
 */
@Component({
  selector: 'pc-docs-home',
  imports: [RouterLink, SiteHeader, SiteFooter, SiteIcon],
  templateUrl: './docs-home.html',
})
export class DocsHome {
  protected readonly signupUrl = SIGNUP_URL;

  protected readonly query = signal('');

  /** Undefined until the articles have arrived. */
  private readonly searchHelp = signal<SearchHelp | undefined>(undefined);

  /** Titles and summaries only until the articles have arrived, or when they cannot be downloaded. */
  protected readonly results = computed<readonly DocsSearchResult[]>(() => {
    const searchHelp = this.searchHelp();
    if (searchHelp) return searchHelp(this.query());
    return searchHelpIndex(this.query()).map((article) => ({
      article,
      snippet: [{ hit: false, text: article.summary }],
    }));
  });

  protected readonly sections: readonly DocsSection[] = HELP_CATEGORIES.map((category) => ({
    category,
    icon: category.icon,
    articles: HELP_INDEX.filter((article) => article.category === category.label),
  })).filter((section) => section.articles.length > 0);

  protected onSearchInput(event: Event): void {
    if (event.target instanceof HTMLInputElement) this.query.set(event.target.value);
  }

  protected async loadArticles(): Promise<void> {
    if (this.searchHelp()) return;
    try {
      const { searchHelp } = await import('@common/help');
      this.searchHelp.set(searchHelp);
    } catch {
      // Offline, or the file is gone after a deploy: the search by title and summary still works.
    }
  }
}
