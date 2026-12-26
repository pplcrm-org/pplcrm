import { html, trustedHtml, type TrustedHtml } from './html-escape';

/**
 * The frame of every page the server itself sends to supporters and staff: the donation page, its
 * confirmation and error pages, the unsubscribe pages and the approval page. It names the
 * organization, works in light and dark, and loads nothing from another site.
 *
 * The colours are the tokens of `libs/uxcommon/src/styles/themes.css`. They are copied because these
 * pages have no build step; change both together.
 */

export const PUBLIC_SITE_URL = 'https://pplcrm.com';

const PAGE_STYLES = `
    :root {
      color-scheme: light dark;
      --page: #f5f6f8;
      --panel: #ffffff;
      --line: #dfe3e8;
      --field-line: #8b95a3;
      --text: #1f2937;
      --muted: #4b5563;
      --placeholder: #67707e;
      --primary: #2175b0;
      --primary-text: #ffffff;
      --good: #0f766e;
      --bad: #b01f1d;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --page: #0b1220;
        --panel: #131e31;
        --line: #1f3250;
        --field-line: #5b6f90;
        --text: #e6ecf5;
        --muted: #b3bed0;
        --placeholder: #7e8ba3;
        --primary: #3ea6ff;
        --primary-text: #0b1220;
        --good: #4ade80;
        --bad: #ff8a8a;
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      padding: 32px 16px;
      display: flex;
      flex-direction: column;
      align-items: center;
      background: var(--page);
      color: var(--text);
      font: 16px/1.5 system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
    }
    main, footer { width: 100%; max-width: 480px; }
    .org { display: flex; align-items: center; gap: 12px; margin: 0 0 20px; }
    .org span:last-child { min-width: 0; font-weight: 600; overflow-wrap: anywhere; }
    .initials {
      flex: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 40px;
      height: 40px;
      border-radius: 12px;
      background: var(--primary);
      color: var(--primary-text);
      font-size: 14px;
      font-weight: 700;
    }
    .panel { padding: 24px; background: var(--panel); border: 1px solid var(--line); border-radius: 12px; }
    h1 { margin: 0; font-size: 22px; line-height: 1.3; font-weight: 650; overflow-wrap: anywhere; }
    h1.good::before, h1.bad::before {
      content: '';
      display: block;
      width: 40px;
      height: 4px;
      margin: 0 0 16px;
      border-radius: 2px;
      background: var(--good);
    }
    h1.bad::before { background: var(--bad); }
    p { margin: 12px 0 0; color: var(--muted); overflow-wrap: anywhere; }
    p strong { color: var(--text); }
    a { color: var(--primary); }
    form { margin: 0; }
    .field { margin: 20px 0 0; }
    label { display: block; margin: 0 0 6px; font-size: 14px; font-weight: 550; }
    input, select, textarea {
      width: 100%;
      min-height: 44px;
      padding: 10px 12px;
      background: var(--panel);
      color: var(--text);
      border: 1px solid var(--field-line);
      border-radius: 8px;
      font: inherit;
    }
    textarea { min-height: 96px; resize: vertical; }
    ::placeholder { color: var(--placeholder); opacity: 1; }
    button, .button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-height: 44px;
      padding: 10px 20px;
      border: 1px solid var(--primary);
      border-radius: 8px;
      background: var(--primary);
      color: var(--primary-text);
      font: inherit;
      font-weight: 600;
      text-decoration: none;
      cursor: pointer;
    }
    button:hover, .button:hover { filter: brightness(0.94); }
    button.second, .button.second { background: transparent; color: var(--primary); }
    button:disabled { opacity: 0.6; cursor: default; }
    :focus-visible { outline: 3px solid var(--primary); outline-offset: 2px; }
    .actions { display: flex; flex-wrap: wrap; gap: 12px; margin: 24px 0 0; }
    .wide { width: 100%; margin: 24px 0 0; }
    .hint { margin: 6px 0 0; font-size: 14px; }
    .error { margin: 6px 0 0; font-size: 14px; color: var(--bad); }
    .error:empty, .hint:empty { display: none; }
    .notice { margin: 16px 0 0; padding: 12px 16px; border: 1px solid var(--line); border-radius: 8px; color: var(--text); }
    .hp-field { display: none !important; }
    dl { margin: 16px 0 0; }
    dt { font-size: 14px; color: var(--muted); }
    dd { margin: 0 0 12px; font-weight: 600; overflow-wrap: anywhere; }
    footer { margin: 20px 0 0; font-size: 13px; color: var(--muted); text-align: center; }
    footer a { color: inherit; }`;

/** The first letters of the first two words, as the public form and event pages show them. */
function initialsOf(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => Array.from(word)[0] ?? '')
    .join('')
    .toUpperCase();
}

export interface PublicPage {
  /** What the page is about. The browser tab adds the name of the organization. */
  title: string;
  /** Null when the page belongs to no organization we know. */
  orgName?: string | null;
  body: TrustedHtml;
  /** A script served from this address, such as the one of the donation page. */
  scriptSrc?: string;
}

/** One whole page. Everything except `body` is escaped here; build `body` with the `html` tag. */
export function renderPublicPage(page: PublicPage): string {
  const orgName = page.orgName?.trim();
  return html`<!DOCTYPE html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>${orgName ? `${page.title} · ${orgName}` : page.title}</title>
        <style>
          ${trustedHtml(PAGE_STYLES)}
        </style>
      </head>
      <body>
        <main>
          ${orgName ? html`<div class="org"><span class="initials" aria-hidden="true">${initialsOf(orgName)}</span><span>${orgName}</span></div>` : ''}
          <div class="panel">${page.body}</div>
        </main>
        <footer>Powered by <a href="${PUBLIC_SITE_URL}" target="_blank" rel="noopener">pplCRM</a></footer>
        ${page.scriptSrc ? html`<script src="${page.scriptSrc}" defer></script>` : ''}
      </body>
    </html> `.value;
}

export interface PublicMessage {
  heading: string;
  /** Shown in order, each in its own paragraph. */
  paragraphs: readonly (string | TrustedHtml | null | undefined)[];
  orgName?: string | null;
  /** Whether something was finished or failed. Leave it out for a question or plain information. */
  outcome?: 'done' | 'failed';
  /** Where the reader can go next. */
  links?: readonly { label: string; href: string }[];
  /** Extra markup under the paragraphs, such as a form with a button. */
  extra?: TrustedHtml;
}

const OUTCOME_CLASS = { done: 'good', failed: 'bad' } as const;

/** A page that tells the reader what happened and what they can do now. */
export function renderPublicMessage(message: PublicMessage): string {
  const links = message.links ?? [];
  const body = html`<h1 class="${message.outcome ? OUTCOME_CLASS[message.outcome] : ''}">${message.heading}</h1>
    ${message.paragraphs.filter((text) => text != null && text !== '').map((text) => html`<p>${text}</p>`)}
    ${message.extra ?? ''}
    ${links.length ? html`<div class="actions">${links.map((link) => html`<a class="button second" href="${link.href}">${link.label}</a>`)}</div>` : ''}`;
  return renderPublicPage({ title: message.heading, orgName: message.orgName, body });
}

export interface PublicFormButton {
  label: string;
  /** Sent with the form, so one address can offer more than one answer. */
  name?: string;
  value?: string;
  second?: boolean;
}

/** A form that is only buttons. */
export function publicButtonForm(form: {
  method: 'GET' | 'POST';
  action: string;
  buttons: readonly PublicFormButton[];
}): TrustedHtml {
  return html`<form method="${form.method}" action="${form.action}" class="actions">
    ${form.buttons.map(
      (button) =>
        html`<button
          type="submit"
          ${button.name ? html`name="${button.name}" value="${button.value ?? ''}"` : ''}${button.second ? trustedHtml('class="second"') : ''}
        >
          ${button.label}
        </button>`,
    )}
  </form>`;
}
