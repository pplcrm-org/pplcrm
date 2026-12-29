import { Component, computed, effect, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';

import { SiteFooter } from '../ui/site-footer';
import { SiteHeader } from '../ui/site-header';
import { SiteIcon } from '../ui/site-icon';
import { SIGNUP_URL } from '../ui/site-nav';
import { SeoService } from '../ui/seo';

import { DocsBlocks } from './docs-blocks';

import type { DocsPage } from './docs-page';

/**
 * One public docs article. Renders the typed blocks through `pc-docs-blocks`,
 * plus related reading and same-category prev/next. Sets the page `<title>`, meta
 * description, and a canonical link for SEO. The route resolves `page`
 * (docs-page.resolver.ts), so that the browser downloads this article only.
 */
@Component({
  selector: 'pc-docs-article',
  imports: [RouterLink, SiteHeader, SiteFooter, SiteIcon, DocsBlocks],
  templateUrl: './docs-article.html',
})
export class DocsArticle {
  private readonly seo = inject(SeoService);

  public readonly page = input.required<DocsPage>();

  protected readonly signupUrl = SIGNUP_URL;

  protected readonly article = computed(() => this.page().article);

  constructor() {
    // Keep the document title, description, canonical URL and per-page social
    // tags in sync with the current article for SEO and prerendered HTML.
    effect(() => {
      const article = this.article();
      this.seo.applyRoute({
        title: `${article.title} — pplCRM Docs`,
        description: article.summary,
        path: `/docs/${article.id}`,
      });
    });
  }
}
