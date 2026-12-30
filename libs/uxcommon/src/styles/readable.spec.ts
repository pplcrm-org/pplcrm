import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

type Rgb = readonly [number, number, number];

const read = (file: string): string => readFileSync(join(import.meta.dirname, file), 'utf8');
const THEMES = read('themes.css');
const READABLE = read('readable.css');

const TEXT_MINIMUM = 4.5;
const BORDER_MINIMUM = 3;
const BADGE_TINT = 0.14;
/** How much of its color fills an outlined button under the pointer, as the style sheet has it. */
const OUTLINE_HOVER_TINT =
  Number(
    READABLE.match(/background-color: color-mix\(in srgb, var\(--btn-color\) (\d+)%, var\(--color-base-100\)\)/)?.[1],
  ) / 100;

/** The soft primary button: how much primary is in its label, and in its fill at rest and under the pointer. */
const SOFT_RULE = /\.btn-soft\.btn-primary[^{]*\{([\s\S]*?)\n {2}\}/.exec(READABLE)?.[1] ?? '';
const SOFT_INK = Number(/(?<!-)color: color-mix\(in srgb, var\(--color-primary\) (\d+)%/.exec(SOFT_RULE)?.[1]) / 100;
const SOFT_FILLS = [...SOFT_RULE.matchAll(/background-color: color-mix\(in srgb, var\(--color-primary\) (\d+)%/g)].map(
  (m) => Number(m[1]) / 100,
);

/** The tokens of one theme block, by name. */
function tokensOf(theme: 'light' | 'dark'): Map<string, string> {
  const block = THEMES.split("@plugin 'daisyui/theme' {".replaceAll("'", '"')).find((b) =>
    b.includes(`name: '${theme}'`),
  );
  if (!block) throw new Error(`no ${theme} theme`);
  const body = block.slice(0, block.indexOf('\n}'));
  return new Map([...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1] ?? '', (m[2] ?? '').trim()]));
}

function parse(value: string): Rgb {
  const hex = /^#([0-9a-f]{6})/i.exec(value)?.[1];
  if (!hex) throw new Error(`not a six-digit colour: ${value}`);
  const channel = (at: number): number => parseInt(hex.slice(at, at + 2), 16) / 255;
  return [channel(0), channel(2), channel(4)];
}

const over = (ink: Rgb, page: Rgb, opacity: number): Rgb => {
  const mix = (i: 0 | 1 | 2): number => ink[i] * opacity + page[i] * (1 - opacity);
  return [mix(0), mix(1), mix(2)];
};

function luminance(color: Rgb): number {
  const [r, g, b] = color.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
}

function contrast(a: Rgb, b: Rgb): number {
  const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
}

// UX-22, UX-23 and UX-45.
describe.each(['light', 'dark'] as const)('readable colours in the %s theme', (theme) => {
  const tokens = tokensOf(theme);
  const token = (name: string): string => {
    const value = tokens.get(name);
    if (value === undefined) throw new Error(`${theme} has no ${name}`);
    return value;
  };
  const color = (name: string): Rgb => parse(token(name));
  const share = (name: string): number => parseFloat(token(name)) / 100;
  const pages = ['--color-base-100', '--color-base-200'].map(color);
  const worst = (ink: (page: Rgb) => Rgb): number => Math.min(...pages.map((page) => contrast(ink(page), page)));

  it.each(['--muted-text', '--muted-text-strong'])('draws text at %s with enough contrast', (name) => {
    expect(worst((page) => over(color('--color-base-content'), page, share(name)))).toBeGreaterThanOrEqual(
      TEXT_MINIMUM,
    );
  });

  it('draws field borders that can be seen', () => {
    const border = worst((page) => over(color('--color-base-content'), page, share('--field-border')));
    expect(border).toBeGreaterThanOrEqual(BORDER_MINIMUM);
  });

  it.each(['--color-accent', '--color-placeholder', '--color-primary'])(
    'has enough contrast for %s as text',
    (name) => {
      expect(worst(() => color(name))).toBeGreaterThanOrEqual(TEXT_MINIMUM);
    },
  );

  it.each(['success', 'warning', 'info', 'error'])('has readable %s text, also on its own label', (name) => {
    const ink = color(`--color-${name}-text`);
    expect(worst(() => ink)).toBeGreaterThanOrEqual(TEXT_MINIMUM);
    const label = over(color(`--color-${name}`), color('--color-base-100'), BADGE_TINT);
    expect(contrast(ink, label)).toBeGreaterThanOrEqual(TEXT_MINIMUM);
  });

  it.each(['primary', 'accent', 'success', 'warning', 'error'])(
    'has a readable label on an outlined %s button under the pointer',
    (name) => {
      const ink = tokens.has(`--color-${name}-text`) && name !== 'error' ? `--color-${name}-text` : `--color-${name}`;
      const tint = over(color(`--color-${name}`), color('--color-base-100'), OUTLINE_HOVER_TINT);
      expect(contrast(color(ink), tint)).toBeGreaterThanOrEqual(TEXT_MINIMUM);
    },
  );

  it.each([1, 2, 3, 4, 5, 6])('has readable initials on avatar circle %i', (tone) => {
    expect(contrast(color(`--color-avatar-${tone}-content`), color(`--color-avatar-${tone}`))).toBeGreaterThanOrEqual(
      TEXT_MINIMUM,
    );
  });

  it('has a readable label on a soft primary button, also under the pointer', () => {
    const primary = color('--color-primary');
    const ink = over(primary, color('--color-base-content'), SOFT_INK);
    expect(SOFT_FILLS).toHaveLength(2);
    for (const fill of SOFT_FILLS) {
      expect(contrast(ink, over(primary, color('--color-base-100'), fill))).toBeGreaterThanOrEqual(TEXT_MINIMUM);
    }
  });

  it.each(['primary', 'accent', 'success', 'warning', 'error'])(
    'has a readable label on a filled %s button',
    (name) => {
      expect(contrast(color(`--color-${name}-content`), color(`--color-${name}`))).toBeGreaterThanOrEqual(TEXT_MINIMUM);
    },
  );
});

describe('readable.css', () => {
  it.each([40, 45, 50, 55, 60])('covers text-base-content/%i, but not on icons', (amount) => {
    expect(READABLE).toContain(`.text-base-content\\/${amount}:where(:not(pc-icon))`);
  });

  // DaisyUI's own rule is `.input input::placeholder { opacity: 0.5 }`.
  it('draws placeholders at full opacity', () => {
    expect(READABLE).toMatch(/:not\(:disabled\)::placeholder \{\s*opacity: 1;/);
  });

  it.each(['apps/frontend', 'apps/companion'])('is loaded after the theme by %s', (app) => {
    const styles = read(`../../../../${app}/src/styles.css`);
    expect(styles.indexOf('styles/themes.css')).toBeGreaterThan(-1);
    expect(styles.indexOf('styles/readable.css')).toBeGreaterThan(styles.indexOf('styles/themes.css'));
  });
});
