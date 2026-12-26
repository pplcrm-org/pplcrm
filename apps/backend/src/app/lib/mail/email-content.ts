import { html, joinHtml, trustedHtml, type TrustedHtml } from '../html-escape';
import { EMAIL_FONT, EMAIL_LIGHT as C } from './email-theme';

/**
 * The building blocks of every email pplCRM sends. A message is written once, as a heading and a list of
 * blocks, and {@link composeEmail} makes both the HTML and the plain-text part from it, so the two cannot
 * say different things.
 *
 * Styles are inline because Outlook and some Gmail views ignore a <style> block. The `pc-*` classes only
 * carry the dark-mode colours (email-layout.ts).
 *
 * How to write the copy: messages/README.md.
 */

/** One part of a message, in both forms. */
export interface EmailBlock {
  html: TrustedHtml;
  text: string;
}

/** A plain string is a paragraph. `null`, `false` and `''` are left out, so a part can be optional. */
export type EmailPart = EmailBlock | string | null | undefined | false;

export interface EmailContent {
  subject: string;
  /** The line an inbox shows after the subject. */
  preheader: string;
  text: string;
  html: TrustedHtml;
}

const FONT = `font-family:${EMAIL_FONT};`;
const PARAGRAPH = trustedHtml(`margin:0 0 16px;font-size:16px;line-height:1.55;color:${C.text};`);
const NOTE = trustedHtml(`margin:0 0 16px;font-size:14px;line-height:1.55;color:${C.muted};`);
const LIST = trustedHtml(`margin:0 0 16px;padding:0 0 0 20px;font-size:16px;line-height:1.55;color:${C.text};`);
const PANEL = trustedHtml(
  `padding:14px 18px;background-color:${C.panel};border:1px solid ${C.line};border-radius:8px;font-size:15px;line-height:1.55;color:${C.text};`,
);
const LINK = trustedHtml(`color:${C.primary};text-decoration:underline;`);

function paragraph(text: string): EmailBlock {
  return { html: html`<p class="pc-text" style="${PARAGRAPH}">${withLineBreaks(text)}</p>`, text };
}

function withLineBreaks(text: string): TrustedHtml {
  return joinHtml(text.split('\n'), trustedHtml('<br />'));
}

/** Smaller, quieter text for what only some readers need: when a link expires, or "this wasn't me". */
export function note(text: string): EmailBlock {
  return { html: html`<p class="pc-muted" style="${NOTE}">${text}</p>`, text };
}

/** The one thing to do next. Say what happens: "Verify email address", not "Click here". */
export function button(label: string, url: string): EmailBlock {
  // The colour and padding are on the cell too: Outlook on Windows ignores the padding of a link.
  return {
    html: html`<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0;">
      <tr>
        <td
          class="pc-button"
          bgcolor="${C.primary}"
          style="border-radius:8px;background-color:${C.primary};mso-padding-alt:13px 24px;"
        >
          <a
            href="${url}"
            class="pc-button-label"
            style="${trustedHtml(FONT)}display:inline-block;padding:13px 24px;border-radius:8px;font-size:16px;line-height:20px;font-weight:600;color:${C.primaryContent};text-decoration:none;"
            >${label}</a
          >
        </td>
      </tr>
    </table>`,
    text: `${label}: ${url}`,
  };
}

/** A link of lesser weight than the button. */
export function link(label: string, url: string): EmailBlock {
  return {
    html: html`<p class="pc-text" style="${PARAGRAPH}">
      <a href="${url}" class="pc-link" style="${LINK}">${label}</a>
    </p>`,
    text: `${label}: ${url}`,
  };
}

/** Facts to look up, such as when and where. A row with no value is left out, never shown as "None". */
export function details(
  rows: readonly (readonly [label: string, value: string | null | undefined])[],
): EmailBlock | null {
  const filled = rows.flatMap(([label, value]) => (value?.trim() ? [{ label, value: value.trim() }] : []));
  if (filled.length === 0) return null;
  return {
    html: panel(
      joinHtml(
        filled.map(
          ({ label, value }, i) =>
            html`<div style="margin:${i === 0 ? '0' : '10px 0 0'};">
              <div class="pc-muted" style="font-size:13px;line-height:1.4;color:${C.muted};">${label}</div>
              <div>${withLineBreaks(value)}</div>
            </div>`,
        ),
        trustedHtml(''),
      ),
    ),
    text: filled.map(({ label, value }) => `${label}: ${value}`).join('\n'),
  };
}

/** An amount list with the total last, for a receipt. */
export function amounts(rows: readonly (readonly [label: string, amount: string])[]): EmailBlock {
  const last = rows.length - 1;
  return {
    html: panel(
      html`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
        ${rows.map(
          ([label, amount], i) =>
            html`<tr>
              <td
                class="pc-text"
                style="padding:4px 12px 4px 0;font-size:15px;line-height:1.45;color:${C.text};font-weight:${i === last ? '600' : '400'};"
              >
                ${label}
              </td>
              <td
                class="pc-text"
                align="right"
                style="padding:4px 0;font-size:15px;line-height:1.45;color:${C.text};white-space:nowrap;vertical-align:top;font-weight:${i === last ? '600' : '400'};"
              >
                ${amount}
              </td>
            </tr>`,
        )}
      </table>`,
    ),
    text: rows.map(([label, amount]) => `${label}: ${amount}`).join('\n'),
  };
}

export interface ListItem {
  label: string;
  url?: string;
  /** Shown after the label, such as a due date. */
  detail?: string;
}

export function list(items: readonly (string | ListItem)[]): EmailBlock {
  const rows = items.map((item) => (typeof item === 'string' ? { label: item } : item));
  return {
    html: html`<ul class="pc-text" style="${LIST}">
      ${rows.map(
        ({ label, url, detail }: ListItem) =>
          html`<li style="margin:0 0 6px;">
            ${url ? html`<a href="${url}" class="pc-link" style="${LINK}">${label}</a>` : label}${
              detail ? html`<span class="pc-muted" style="color:${C.muted};"> · ${detail}</span>` : ''
            }
          </li>`,
      )}
    </ul>`,
    text: rows
      .map(({ label, url, detail }: ListItem) => `- ${label}${detail ? ` (${detail})` : ''}${url ? `\n  ${url}` : ''}`)
      .join('\n'),
  };
}

/** What somebody wrote, such as a comment. `markup` is its HTML, already cleaned, when it has any. */
export function quote(text: string, markup?: TrustedHtml): EmailBlock {
  return { html: panel(markup ? html`<div class="pc-rich">${markup}</div>` : withLineBreaks(text)), text };
}

/** A one-time code, large and easy to select. */
export function code(value: string): EmailBlock {
  return {
    html: html`<p
      class="pc-panel pc-text"
      style="margin:24px 0;padding:16px 18px;background-color:${C.panel};border:1px solid ${C.line};border-radius:8px;font-family:Consolas,Menlo,'Courier New',monospace;font-size:30px;line-height:1.2;font-weight:700;letter-spacing:6px;text-align:center;color:${C.text};"
    >
      ${value}
    </p>`,
    text: value,
  };
}

/** Text with its line breaks kept, for the reports that go to pplCRM's own operators. */
export function report(text: string): EmailBlock {
  return {
    html: html`<pre
      class="pc-text"
      style="${trustedHtml(FONT)}margin:0 0 16px;font-size:14px;line-height:1.55;white-space:pre-wrap;color:${C.text};"
    >
${text}</pre>`,
    text,
  };
}

function panel(content: TrustedHtml): TrustedHtml {
  return html`<table
    role="presentation"
    width="100%"
    cellpadding="0"
    cellspacing="0"
    border="0"
    style="margin:0 0 16px;border-collapse:separate;"
  >
    <tr>
      <td class="pc-panel pc-text" style="${PANEL}">${content}</td>
    </tr>
  </table>`;
}

export function composeEmail(message: {
  subject: string;
  /** Leave out when the message is the workspace's own words. */
  heading?: string;
  /** "Hi Sam,". `null` greets somebody whose name we do not have; leave it out for no greeting. */
  greet?: string | null;
  /** Leave out to use the first paragraph. */
  preheader?: string;
  body: readonly EmailPart[];
}): EmailContent {
  const parts = message.body.flatMap((part) => {
    if (!part) return [];
    return [typeof part === 'string' ? paragraph(part) : part];
  });
  const greeting = message.greet === undefined ? [] : [paragraph(`Hi ${message.greet?.trim() || 'there'},`)];
  const heading = message.heading
    ? html`<h1
        class="pc-text"
        style="${trustedHtml(FONT)}margin:0 0 16px;font-size:22px;line-height:1.3;font-weight:700;letter-spacing:-0.01em;color:${C.text};"
      >
        ${message.heading}
      </h1>`
    : '';
  const blocks = [...greeting, ...parts];
  return {
    subject: message.subject,
    preheader: message.preheader ?? parts[0]?.text ?? '',
    text: blocks.map((block) => block.text).join('\n\n'),
    html: html`${heading}${blocks.map((block) => block.html)}`,
  };
}
