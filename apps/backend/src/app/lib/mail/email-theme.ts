/**
 * The colours of outbound email: the light and dark palettes of libs/uxcommon/src/styles/themes.css, as
 * plain hex values because email clients do not support CSS variables or color-mix(). When the app's
 * palette changes, change these too; email-theme.spec.ts compares the two files.
 */
export const EMAIL_LIGHT = {
  /** Behind the card (--color-frame). */
  frame: '#f5f6f8',
  /** The card (--color-base-100). */
  card: '#ffffff',
  /** The quiet box inside the card (--color-base-200). */
  panel: '#f5f6f8',
  /** Card and box edges (--color-panel-line). */
  line: '#e3e6ea',
  text: '#1f2937',
  /** Secondary text: --color-base-content at --muted-text-strong. Readable on the card and on the frame. */
  muted: '#5f6670',
  primary: '#2175b0',
  primaryContent: '#ffffff',
} as const;

export const EMAIL_DARK = {
  frame: '#080e1a',
  card: '#0b1220',
  panel: '#131e31',
  line: '#1f3250',
  text: '#e6ecf5',
  muted: '#9aa6bd',
  primary: '#3ea6ff',
  primaryContent: '#0b1220',
} as const;

/** The app's font, then the reader's own system font: email clients rarely load web fonts. */
export const EMAIL_FONT = "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
