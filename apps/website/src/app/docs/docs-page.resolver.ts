import { TransferState, inject, makeStateKey } from '@angular/core';
import { RedirectCommand, Router, type ResolveFn } from '@angular/router';

import type { DocsPage } from './docs-page';

function isDocsPage(value: unknown, id: string): value is DocsPage {
  if (typeof value !== 'object' || value === null || !('article' in value)) return false;
  const { article } = value;
  return typeof article === 'object' && article !== null && 'id' in article && article.id === id;
}

/** The file that generate-help-static.ts writes. The site answers an unknown address with its home page. */
async function fetchDocsPage(id: string): Promise<DocsPage | undefined> {
  const response = await fetch(`/docs/${encodeURIComponent(id)}.json`);
  const body: unknown = await response.json().catch(() => null);
  return isDocsPage(body, id) ? body : undefined;
}

/**
 * The article of a docs page, and no other. The built page carries its own article, so the first visit asks
 * for nothing more; following a link to the next article downloads that one. An unknown id opens the list.
 */
export const docsPageResolver: ResolveFn<DocsPage> = async (route) => {
  const router = inject(Router);
  const state = inject(TransferState);
  const id = route.paramMap.get('id') ?? '';
  const key = makeStateKey<DocsPage | undefined>(`docs-page-${id}`);

  let page: DocsPage | undefined;
  if (typeof ngServerMode !== 'undefined' && ngServerMode) {
    const { buildDocsPage } = await import('./build-docs-page');
    page = buildDocsPage(id);
    state.set(key, page);
  } else {
    page = state.get(key, undefined) ?? (await fetchDocsPage(id));
  }
  return page ?? new RedirectCommand(router.parseUrl('/docs'));
};
