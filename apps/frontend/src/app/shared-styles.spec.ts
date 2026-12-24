import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Counts the places that draw something by hand although the app has one shared way to do it, and
 * compares each count with a stored number. The number may only go down:
 *
 * - The test fails with a HIGHER count: use the shared way named in the message.
 * - The test fails with a LOWER count: good, store the new number in `allowed`.
 *
 * The shared ways are described in .claude/skills/pplcrm-design-principles.
 */
interface Departure {
  /** What is counted. */
  what: string;
  /** What to write in its place. */
  instead: string;
  allowed: number;
  find: (source: string) => string[];
  /** A line that must be counted, and one that must not. */
  counted: string;
  notCounted: string;
}

const matches = (source: string, pattern: RegExp): string[] => Array.from(source.matchAll(pattern), ([text]) => text);

/** The class lists written in templates, each split into its classes. */
const classLists = (source: string): string[][] =>
  Array.from(source.matchAll(/\bclass="([^"]*)"/g), ([, list]) => (list ?? '').split(/\s+/));

const has = (classes: string[], pattern: RegExp): boolean => classes.some((name) => pattern.test(name));

/** The class lists that a rule picks out, as text for the failure message. */
const listsWhere = (source: string, rule: (classes: string[]) => boolean): string[] =>
  classLists(source)
    .filter(rule)
    .map((classes) => classes.join(' '));

const BUTTON_COLOR = /^btn-(primary|accent|error|warning|success|info|neutral)$/;
/** These colors are only used on outlined buttons. */
const OUTLINE_ONLY_COLOR = /^btn-(accent|error|warning)$/;

const DEPARTURES: Departure[] = [
  {
    what: 'one-off text sizes',
    instead: 'text-xs for body text, text-sm one step up, .pc-eyebrow for a small heading',
    allowed: 310,
    find: (source) => matches(source, /\btext-\[[\d.]+(?:px|rem|em)\]/g),
    counted: '<p class="text-[11px]">',
    notCounted: '<p class="text-xs text-[color:red]">',
  },
  {
    what: 'dates shown with the plain date formatter',
    instead: 'one shared date style, such as the timeAgo pipe',
    allowed: 79,
    find: (source) => matches(source, /\|\s*date\b(?!-)/g),
    counted: "{{ gift.created_at | date: 'mediumDate' }}",
    notCounted: '{{ gift.created_at | dateLabel }}',
  },
  {
    what: 'dialogs built by hand',
    // The four that remain are the shared dialogs themselves and the command palette.
    instead: 'pc-modal-shell, pc-side-drawer, or ConfirmDialogService for a question',
    allowed: 4,
    find: (source) => matches(source, /<dialog\b/g),
    counted: '<dialog class="modal">',
    notCounted: '<pc-modal-shell title="New tag">',
  },
  {
    what: 'menus that close when the keyboard focus moves (they close too early in Safari)',
    instead: 'pc-row-actions, or a menu with popovertarget and popover',
    allowed: 17,
    find: (source) =>
      matches(source, /<\w[^>]*>/g).filter((tag) => /\bdropdown-content\b/.test(tag) && /\btabindex="/.test(tag)),
    counted: '<ul tabindex="0" class="dropdown-content menu">',
    notCounted: '<ul popover class="dropdown menu">',
  },
  {
    what: 'retired button styles',
    instead: 'the button classes in section B of UX-GUIDELINES.md, for example btn btn-outline btn-primary',
    allowed: 2,
    find: (source) =>
      listsWhere(source, (classes) => {
        if (!classes.includes('btn')) return false;
        const outlined = classes.includes('btn-outline');
        if (classes.includes('btn-secondary')) return true;
        if (outlined) return !has(classes, BUTTON_COLOR);
        return has(classes, OUTLINE_ONLY_COLOR) && !has(classes, /^btn-(ghost|soft)$/);
      }),
    counted: '<button class="btn btn-sm btn-outline">',
    notCounted: '<button class="btn btn-sm btn-outline btn-error">',
  },
  {
    what: 'panels drawn by hand',
    instead: '.pc-panel, with only padding and spacing beside it',
    allowed: 127,
    find: (source) =>
      listsWhere(
        source,
        (classes) =>
          classes.includes('border') &&
          has(classes, /^rounded-(box|md|lg|xl|2xl)$/) &&
          has(classes, /^border-base-\d+(\/\d+)?$/) &&
          !classes.includes('dropdown-content'),
      ),
    counted: '<div class="rounded-xl border border-base-300 bg-base-100 p-4">',
    notCounted: '<div class="pc-panel p-4">',
  },
  {
    what: 'small capital headings drawn by hand',
    instead: '.pc-eyebrow',
    allowed: 39,
    find: (source) => listsWhere(source, (classes) => classes.includes('uppercase') && has(classes, /^tracking-/)),
    counted: '<h3 class="text-xs uppercase tracking-wide">',
    notCounted: '<h3 class="pc-eyebrow">',
  },
];

const REPOSITORY = join(import.meta.dirname, '../../../..');
const FOLDERS = ['apps/frontend/src', 'libs/uxcommon/src'];

/** Comments may name an old pattern, so they are not counted. */
const withoutComments = (source: string): string =>
  source.replace(/<!--[\s\S]*?-->|\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');

const SOURCES = FOLDERS.flatMap((folder) =>
  readdirSync(join(REPOSITORY, folder), { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.(ts|html)$/.test(file) && !/\.(spec|testing)\.ts$/.test(file))
    .map((file) => join(REPOSITORY, folder, file)),
).map((path) => ({ file: relative(REPOSITORY, path), text: withoutComments(readFileSync(path, 'utf8')) }));

function explain({ what, instead, allowed }: Departure, perFile: [string, number][], total: number): string {
  if (total < allowed) return `Fewer ${what}: ${total}, stored ${allowed}. Store ${total} in "allowed".`;
  const list = perFile.map(([file, count]) => `  ${count}  ${file}`).join('\n');
  return `More ${what}: ${total}, allowed ${allowed}. Use ${instead}. Now in:\n${list}`;
}

describe('the shared styles', () => {
  it('reads the templates', () => {
    expect(SOURCES.length).toBeGreaterThan(300);
  });

  for (const departure of DEPARTURES) {
    it(`has no new ${departure.what}`, () => {
      const perFile = SOURCES.map(({ file, text }): [string, number] => [file, departure.find(text).length])
        .filter(([, count]) => count > 0)
        .sort((a, b) => b[1] - a[1]);
      const total = perFile.reduce((sum, [, count]) => sum + count, 0);

      expect(total, explain(departure, perFile, total)).toBe(departure.allowed);
    });

    it(`would notice one more of: ${departure.what}`, () => {
      expect(departure.find(departure.counted)).toHaveLength(1);
      expect(departure.find(departure.notCounted)).toHaveLength(0);
    });
  }
});
