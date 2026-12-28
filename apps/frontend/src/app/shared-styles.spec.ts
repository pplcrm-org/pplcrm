import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Counts dialogs and menus built by hand although the app has a shared one that behaves correctly,
 * and compares each count with a stored number. The number may only go down:
 *
 * - The test fails with a HIGHER count: use the shared way named in the message.
 * - The test fails with a LOWER count: good, store the new number in `allowed`.
 *
 * Only count something here when building it by hand changes how it works. Appearance (text sizes,
 * frames, colors) is not counted: the shared ways are in .claude/skills/pplcrm-design-principles.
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

const DEPARTURES: Departure[] = [
  {
    what: 'dialogs built by hand',
    // The three shared dialogs, the command palette, and three with a layout of their own that take their
    // behaviour from createModalDialog: the email designer of an automation, the QR code of a join link,
    // and the menu of a phone, which slides in and out at the left with the logo at its top.
    instead: 'pc-modal-shell, pc-side-drawer, or ConfirmDialogService for a question',
    allowed: 7,
    find: (source) => matches(source, /<dialog\b/g),
    counted: '<dialog class="modal">',
    notCounted: '<pc-modal-shell title="New tag">',
  },
  {
    what: 'menus that close when the keyboard focus moves (they close too early in Safari)',
    instead: 'pc-row-actions, or a menu with popovertarget and popover',
    allowed: 0,
    find: (source) =>
      matches(source, /<\w[^>]*>/g).filter((tag) => /\bdropdown-content\b/.test(tag) && /\btabindex="/.test(tag)),
    counted: '<ul tabindex="0" class="dropdown-content menu">',
    notCounted: '<ul popover class="dropdown menu">',
  },
  {
    what: 'menus with a fill, line or shadow of their own (a black shadow does not show in the dark theme)',
    instead: 'pc-overlay',
    allowed: 0,
    find: (source) =>
      matches(source, /class="[^"]*"/g).filter(
        (list) => /[" ]dropdown(-content)?[ "]/.test(list) && /[" ](bg-base-100|shadow(-\S+)?)[ "]/.test(list),
      ),
    counted: '<ul popover class="dropdown menu bg-base-100 shadow-lg">',
    notCounted: '<ul popover class="dropdown pc-overlay menu">',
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

describe('the shared dialogs and menus', () => {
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
