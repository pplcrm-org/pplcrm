/**
 * Fails when the text of a help article is in the built CRM or companion. Help is on the website; the apps only
 * link to it, so their users must not download the articles.
 *
 * Run after a build: npx tsx --tsconfig tsconfig.base.json tools/deploy/check-no-help-text.ts
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { HELP_ARTICLES, articleToMarkdown } from '@common/help';

const BUILDS = ['dist/apps/frontend/browser', 'dist/apps/companion/browser'];
/** Long enough that no other text in the app is the same. */
const SAMPLE_LENGTH = 50;

/** The longest piece of each article's body that a minifier writes unchanged. */
const samples = HELP_ARTICLES.map((article) => {
  const runs = articleToMarkdown({ ...article, title: '', summary: '' }).match(/[A-Za-z0-9 ,.]+/g) ?? [];
  const text = runs.reduce((longest, run) => (run.length > longest.length ? run : longest), '');
  return { id: article.id, text };
});

const tooShort = samples.filter(({ text }) => text.length < SAMPLE_LENGTH);
if (tooShort.length > 0) throw new Error(`No usable sample text in: ${tooShort.map(({ id }) => id).join(', ')}`);

const problems = BUILDS.flatMap((dir) => {
  if (!existsSync(dir)) return [`${dir} does not exist: build the app first`];
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.js'))
    .flatMap((file) => {
      const code = readFileSync(join(dir, file), 'utf8');
      const found = samples.filter(({ text }) => code.includes(text)).map(({ id }) => id);
      return found.length > 0 ? [`${join(dir, file)} has the text of: ${found.join(', ')}`] : [];
    });
});

if (problems.length > 0) {
  console.error(`Help article text must not be in the apps. Link with helpUrl() instead.\n${problems.join('\n')}`);
  process.exitCode = 1;
}
