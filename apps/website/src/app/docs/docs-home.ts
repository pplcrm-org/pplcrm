import { Component, computed, signal } from '@angular/core';
import { RouterLink } from '@angular/router';

import { articlesInCategory, HELP_CATEGORIES, searchHelp } from '@common/help';

import { SiteFooter } from '../ui/site-footer';
import { SiteHeader } from '../ui/site-header';
import { SiteIcon } from '../ui/site-icon';
import { SIGNUP_URL } from '../ui/site-nav';

import type { HelpArticle, HelpCategory } from '@common/help';

/** One category card: the category plus every article in it (display order). */
interface DocsSection {
  readonly category: HelpCategory;
  readonly icon: string;
  readonly articles: readonly HelpArticle[];
}

/**
 * The Help Center's first page; the CRM links here. Every article is listed under
 * its category as a plain `/docs/:id` link, so the whole library is reachable by a
 * crawler from this one static page. The search box covers the full article text.
 */
@Component({
  selector: 'pc-docs-home',
  imports: [RouterLink, SiteHeader, SiteFooter, SiteIcon],
  templateUrl: './docs-home.html',
})
export class DocsHome {
  protected readonly signupUrl = SIGNUP_URL;

  protected readonly query = signal('');
  protected readonly results = computed(() => searchHelp(this.query()));

  protected readonly sections: readonly DocsSection[] = HELP_CATEGORIES.map((category) => ({
    category,
    icon: category.icon,
    articles: articlesInCategory(category.id),
  })).filter((section) => section.articles.length > 0);

  protected onSearchInput(event: Event): void {
    if (event.target instanceof HTMLInputElement) this.query.set(event.target.value);
  }
}
