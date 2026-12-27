import { globSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join } from 'node:path';
import { __unstable__loadDesignSystem as loadDesignSystem } from 'tailwindcss';
import { describe, expect, it } from 'vitest';

/**
 * Every class in a template exists: Tailwind or DaisyUI makes it, or one of our style sheets has it.
 * An unknown class does nothing and nobody is told, which is how the class names of DaisyUI 4
 * (`input-bordered`, `form-control`, `label-text`) stayed in the templates after the upgrade to 5.
 */

const ROOT = join(import.meta.dirname, '../../..');
const UXCOMMON = 'libs/uxcommon/src';

/** Names for a script, a test or a reader, without a style of their own. */
const HOOKS = new Set(['pc-inline-text-content', 'pc-inline-text-toolbar', 'selection-col']);

/** `group` and `peer` mark an element for the variants of others: `group-hover:`. */
const MARKER = /^(group|peer)(\/|$)/;

const read = (file: string): string => readFileSync(join(ROOT, file), 'utf8');
const filesIn = (folder: string, pattern: string): string[] =>
  globSync(`${folder}/**/${pattern}`, { cwd: ROOT }).filter((file) => !file.endsWith('.spec.ts'));

/** The class names of each fixed `class="…"`. A `class` with an interpolation is left out. */
function classesIn(source: string): string[] {
  const markup = source.replace(/<!--[\s\S]*?-->|\/\*[\s\S]*?\*\//g, '');
  return [...markup.matchAll(/\sclass="([^"{}$]*)"/g)]
    .flatMap((match) => (match[1] ?? '').split(/\s+/))
    .filter(Boolean);
}

/** The class names that a style sheet, or the `styles` of a component, has a rule for. */
function ruledIn(source: string): string[] {
  return [...source.matchAll(/\.(-?[a-zA-Z_][\w-]*)/g)].map((match) => match[1] ?? '');
}

const requireHere = createRequire(import.meta.url);

/** Where an `@import` or a `@plugin` points: a file next to the style sheet, or a package. */
function locate(id: string, base: string): string {
  if (id.startsWith('.') || isAbsolute(id)) return join(base, id);
  return id === 'tailwindcss' ? requireHere.resolve('tailwindcss/index.css') : requireHere.resolve(id);
}

function designOf(entry: string): ReturnType<typeof loadDesignSystem> {
  return loadDesignSystem(read(entry), {
    base: dirname(join(ROOT, entry)),
    loadStylesheet: async (id, base) => {
      // A font brings no class names, and its package gives no path to its style sheet.
      if (id.startsWith('@fontsource')) return { path: id, base, content: '' };
      const path = locate(id, base);
      return { path, base: dirname(path), content: readFileSync(path, 'utf8') };
    },
    loadModule: async (id, base) => {
      const path = locate(id, base);
      const loaded = await import(path);
      return { path, base: dirname(path), module: loaded.default ?? loaded };
    },
  });
}

/** The unknown classes in the templates of `folders`, for the app that these are shown in. */
async function unknownClasses(app: string, folders: string[]): Promise<string[]> {
  const design = await designOf(`${app}/src/styles.css`);
  const styled = [`${app}/src`, UXCOMMON];
  const ruled = new Set([
    ...styled.flatMap((folder) => filesIn(folder, '*.css')).flatMap((file) => ruledIn(read(file))),
    ...styled
      .flatMap((folder) => filesIn(folder, '*.ts'))
      .flatMap((file) => [...read(file).matchAll(/styles: \[?\s*`([^`]*)`/g)])
      .flatMap((match) => ruledIn(match[1] ?? '')),
  ]);

  const usedIn = new Map<string, string>();
  for (const file of folders.flatMap((folder) => [...filesIn(folder, '*.html'), ...filesIn(folder, '*.ts')])) {
    for (const name of classesIn(read(file))) usedIn.set(name, file);
  }
  const names = [...usedIn.keys()].filter((name) => !ruled.has(name) && !HOOKS.has(name) && !MARKER.test(name));
  const css = design.candidatesToCss(names);
  // The parts of a DaisyUI component, such as `swap-on`, have their rules inside those of `swap`.
  const parts = new Set(css.flatMap((rules) => ruledIn(rules ?? '')));
  return names
    .filter((name, index) => css[index] === null && !parts.has(name))
    .map((name) => `${name} (${usedIn.get(name)})`);
}

describe('class names in templates', () => {
  it.each([
    ['the CRM', 'apps/frontend', ['apps/frontend/src/app', UXCOMMON]],
    ['the companion app', 'apps/companion', ['apps/companion/src/app']],
  ])('all exist in %s', async (_name, app, folders) => {
    expect(await unknownClasses(app, folders)).toEqual([]);
  });

  it('would find a class of DaisyUI 4', async () => {
    const design = await designOf('apps/frontend/src/styles.css');
    const [known, unknown] = design.candidatesToCss(['input-sm', 'input-bordered']);
    expect(known).toContain('.input-sm');
    expect(unknown).toBeNull();
  });
});
