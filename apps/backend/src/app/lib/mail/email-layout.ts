import { escapeHtml } from '../html-escape';
import { EMAIL_DARK as D, EMAIL_FONT, EMAIL_LIGHT as L } from './email-theme';
import { LOGO_CID } from './logo-asset';

/** The logo is 256 by 59; its width in the email. */
const LOGO_WIDTH = 132;

/** An inbox shows about this much after the subject. */
const PREHEADER_MAX = 140;

/** Fills the rest of the inbox preview, so that it does not go on with the text of the email. */
const PREHEADER_PADDING = '&#847;&zwnj;&nbsp;'.repeat(60);

export interface EmailLayout {
  subject: string;
  contentHtml: string;
  preheader?: string | null;
  /** The address of the notification settings, on an email that can be switched off there. */
  settingsUrl?: string;
  /** Set on email a workspace sends to its own supporters: their name leads, not pplCRM's. */
  organization?: { name: string; takesReplies: boolean };
}

/** One line, ending at a whole word. */
function previewLine(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  if (line.length <= PREHEADER_MAX) return line;
  const cut = line.slice(0, PREHEADER_MAX);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 0)) || cut}…`;
}

/** The frame round every transactional email: the app's colours, card and logo, in light and dark. */
export function renderEmailLayout(layout: EmailLayout): string {
  const { subject, contentHtml, organization } = layout;
  const preheader = previewLine(layout.preheader ?? '');
  const header = organization
    ? `<span class="pc-text" style="font-size:17px;line-height:1.3;font-weight:600;color:${L.text};">${escapeHtml(organization.name)}</span>`
    : `<img src="cid:${LOGO_CID}" alt="pplCRM" width="${LOGO_WIDTH}" style="display:block;width:${LOGO_WIDTH}px;height:auto;border:0;" />`;

  return `<!DOCTYPE html>
<html lang="en" dir="ltr">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <meta name="supported-color-schemes" content="light dark">
  <meta name="format-detection" content="telephone=no,date=no,address=no,email=no">
  <title>${escapeHtml(subject)}</title>
  <style>
    :root { color-scheme: light dark; supported-color-schemes: light dark; }
    .pc-rich p { margin: 0 0 8px; }
    .pc-rich p:last-child { margin-bottom: 0; }
    @media (max-width: 600px) {
      .pc-gutter { padding: 16px 12px !important; }
      .pc-content { padding: 24px 20px 12px !important; }
    }
    @media (prefers-color-scheme: dark) {
      body, .pc-frame { background-color: ${D.frame} !important; }
      .pc-card { background-color: ${D.card} !important; border-color: ${D.line} !important; }
      .pc-panel { background-color: ${D.panel} !important; border-color: ${D.line} !important; }
      .pc-text { color: ${D.text} !important; }
      .pc-muted { color: ${D.muted} !important; }
      .pc-link { color: ${D.primary} !important; }
      .pc-button { background-color: ${D.primary} !important; }
      .pc-button-label { color: ${D.primaryContent} !important; }
    }
  </style>
</head>
<body style="margin:0;padding:0;background-color:${L.frame};">
  <div style="display:none;max-height:0;overflow:hidden;mso-hide:all;">${escapeHtml(preheader)}${preheader ? PREHEADER_PADDING : ''}</div>
  <table role="presentation" lang="en" dir="ltr" class="pc-frame" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:${L.frame};font-family:${EMAIL_FONT};">
    <tr>
      <td class="pc-gutter" align="center" style="padding:32px 16px;">
        <!--[if mso]><table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;margin:0 auto;">
          <tr>
            <td class="pc-card pc-content" align="left" style="padding:32px 36px 20px;background-color:${L.card};border:1px solid ${L.line};border-radius:12px;font-family:${EMAIL_FONT};">
              <div style="margin:0 0 28px;">${header}</div>
              ${contentHtml}
            </td>
          </tr>
          <tr>
            <td class="pc-muted" align="left" style="padding:20px 12px 0;font-family:${EMAIL_FONT};font-size:13px;line-height:1.55;color:${L.muted};">
              ${footerHtml(layout)}
            </td>
          </tr>
        </table>
        <!--[if mso]></td></tr></table><![endif]-->
      </td>
    </tr>
  </table>
</body>
</html>`;
}

/** Who sent the email and what to do with a question. The same words close the plain-text part. */
function footerSentence({ organization }: EmailLayout): string {
  if (!organization) return 'Questions? Reply to this email and a person at pplCRM will answer.';
  const sentBy = `${organization.name} sent you this email using pplCRM.`;
  return organization.takesReplies ? `${sentBy} Reply to reach them.` : sentBy;
}

function footerHtml(layout: EmailLayout): string {
  const sentence = escapeHtml(footerSentence(layout));
  if (!layout.settingsUrl) return sentence;
  return `${sentence}<br><a href="${escapeHtml(layout.settingsUrl)}" class="pc-muted" style="color:${L.muted};text-decoration:underline;">Choose which emails you get</a>`;
}

/** The plain-text part, with the same ending as the HTML. */
export function renderEmailText(text: string, layout: EmailLayout): string {
  const settings = layout.settingsUrl ? `\nChoose which emails you get: ${layout.settingsUrl}` : '';
  return `${text}\n\n--\n${footerSentence(layout)}${settings}`;
}
