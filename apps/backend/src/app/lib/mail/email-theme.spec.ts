import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { EMAIL_DARK, EMAIL_LIGHT } from './email-theme';

const css = readFileSync(resolve(__dirname, '../../../../../../libs/uxcommon/src/styles/themes.css'), 'utf8');

/** The value of a token inside one DaisyUI theme block. */
function token(theme: 'light' | 'dark', name: string): string | undefined {
  const block = css.split('@plugin').find((part) => part.includes(`name: '${theme}'`)) ?? '';
  return new RegExp(`--color-${name}:\\s*(#[0-9a-f]{6})`, 'i').exec(block)?.[1];
}

/** Email cannot read the app's CSS variables, so a change to the palette must be copied by hand. */
describe('email colours', () => {
  it.each([
    ['light', EMAIL_LIGHT],
    ['dark', EMAIL_DARK],
  ] as const)('are those of the app in the %s theme', (theme, colours) => {
    expect({
      frame: colours.frame,
      card: colours.card,
      panel: colours.panel,
      line: colours.line,
      text: colours.text,
      primary: colours.primary,
      primaryContent: colours.primaryContent,
    }).toEqual({
      frame: token(theme, 'frame'),
      card: token(theme, 'base-100'),
      panel: token(theme, 'base-200'),
      line: token(theme, 'panel-line'),
      text: token(theme, 'base-content'),
      primary: token(theme, 'primary'),
      primaryContent: token(theme, 'primary-content'),
    });
  });
});
