import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { HELP_ARTICLES } from '@common/help';

import { appRoutes } from './app.routes';

/**
 * An address that no page has opens the home page without a word, so a link to a page that was
 * renamed or removed is not noticed by anybody who clicks it, nor by the build.
 */
describe('links between the pages of the website', () => {
  const pages = new Set([
    ...appRoutes.map((route) => `/${route.path ?? ''}`),
    ...HELP_ARTICLES.map((article) => `/docs/${article.id}`),
  ]);
  const files = readdirSync(import.meta.dirname, { recursive: true, encoding: 'utf8' }).filter(
    (file) => /\.(ts|html)$/.test(file) && !/\.spec\.ts$/.test(file),
  );
  const links = files.flatMap((file) =>
    [
      ...readFileSync(join(import.meta.dirname, file), 'utf8').matchAll(
        /\b(?:routerLink|href|path|link)(?:=|: ?)["'](\/[^"'#?]*)/g,
      ),
    ].map(([, address = '']) => ({ file, address })),
  );

  it('all lead to a page that exists', () => {
    expect(links.length).toBeGreaterThan(80);
    expect(links.filter(({ address }) => !pages.has(address) && !address.startsWith('/assets/'))).toEqual([]);
  });
});
