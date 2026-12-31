/**
 * Fails when the text of a help article is in the built CRM or companion. Help is on the website; the apps only
 * link to it, so their users must not download the articles.
 *
 * On the website, fails when a page downloads the articles as it opens. Only the search on /docs may, on demand.
 *
 * Run after a build: npx tsx --tsconfig tsconfig.base.json tools/deploy/check-no-help-text.ts [app,app]
 * It checks the named ones of frontend, companion and website, or all three.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { HELP_ARTICLES, articleToMarkdown } from '@common/help';

const asked = process.argv[2]?.split(',') ?? ['frontend', 'companion', 'website'];
const BUILDS = ['frontend', 'companion'].filter((app) => asked.includes(app)).map((app) => `dist/apps/${app}/browser`);
const WEBSITE = 'dist/apps/website/browser';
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

const scanned = new Map<string, string[]>();

/** The ids of the articles whose text is in a script. */
function articlesIn(file: string): string[] {
  const known = scanned.get(file);
  if (known) return known;
  const code = readFileSync(file, 'utf8');
  const ids = samples.filter(({ text }) => code.includes(text)).map(({ id }) => id);
  scanned.set(file, ids);
  return ids;
}

const problems = BUILDS.flatMap((dir) => {
  if (!existsSync(dir)) return [`${dir} does not exist: build the app first`];
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.js'))
    .flatMap((file) => {
      const found = articlesIn(join(dir, file));
      return found.length > 0 ? [`${join(dir, file)} has the text of: ${found.join(', ')}`] : [];
    });
});

/** The scripts a web page downloads as it opens: those in its HTML and what they import, without `import()`. */
function scriptsOnOpen(html: string): Set<string> {
  const scripts = new Set<string>();
  const waiting = [...html.matchAll(/(?:src|href)="\/?([\w-]+\.js)"/g)].map(([, name = '']) => name);
  for (let name = waiting.pop(); name !== undefined; name = waiting.pop()) {
    if (scripts.has(name)) continue;
    scripts.add(name);
    const code = readFileSync(join(WEBSITE, name), 'utf8');
    waiting.push(...[...code.matchAll(/(?:from|import)\s*"\.\/([\w-]+\.js)"/g)].map(([, found = '']) => found));
  }
  return scripts;
}

const pages =
  asked.includes('website') && existsSync(WEBSITE)
    ? readdirSync(WEBSITE, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('index.html'))
    : [];
if (pages.length === 0 && asked.includes('website')) problems.push(`${WEBSITE} has no pages: build the website first`);
for (const page of pages) {
  const scripts = scriptsOnOpen(readFileSync(join(WEBSITE, page), 'utf8'));
  if (scripts.size === 0) problems.push(`${page}: no scripts found, so this check cannot see what it downloads`);
  for (const script of scripts) {
    if (articlesIn(join(WEBSITE, script)).length > 0) problems.push(`${page} downloads the articles (${script})`);
  }
}

if (problems.length > 0) {
  console.error(
    `Visitors must not download help articles they did not open. In the apps, link with helpUrl().\n${problems.join('\n')}`,
  );
  process.exitCode = 1;
}
