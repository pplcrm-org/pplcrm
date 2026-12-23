import {
  blockLinkHref,
  escapeHtmlAttribute,
  escapeHtmlText,
  paragraphBlockHtml,
  paragraphBlockPlainText,
} from './newsletter-rich-text';

export interface EmailBlock {
  id: string;
  type: 'heading' | 'text' | 'image' | 'button' | 'divider' | 'spacer' | 'social';
  /**
   * Headings and button labels: plain text. Paragraphs: limited HTML (bold, italic, links, line
   * breaks) when `contentFormat` is 'html', otherwise the old plain-text format with `\n` line breaks.
   */
  content?: string;
  /** 'html' on paragraphs saved in the current format. Absent means old plain text (see upgradeParagraphBlock). */
  contentFormat?: 'html';
  styles?: {
    color?: string;
    backgroundColor?: string;
    fontSize?: string;
    textAlign?: 'left' | 'center' | 'right';
    paddingTop?: string;
    paddingBottom?: string;
    borderRadius?: string;
    borderColor?: string;
    borderWidth?: string;
    height?: string;
  };
  linkUrl?: string;
  imageUrl?: string;
  imageAlt?: string;
  imageWidth?: string;
  socials?: Array<{ platform: 'facebook' | 'twitter' | 'linkedin' | 'instagram' | 'youtube'; url: string }>;
  socialIconStyle?: 'circular-solid' | 'circular-gray' | 'simple-color' | 'simple-gray';
}

export const socialSvgPaths: Record<string, string> = {
  facebook:
    'M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z',
  twitter:
    'M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z',
  linkedin:
    'M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433c-1.144 0-2.063-.926-2.063-2.065 0-1.138.92-2.063 2.063-2.063 1.14 0 2.064.925 2.064 2.063 0 1.139-.925 2.065-2.064 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z',
  instagram:
    'M12 2.163c3.204 0 3.584.012 4.85.07 3.252.148 4.771 1.691 4.919 4.919.058 1.265.069 1.645.069 4.849 0 3.205-.012 3.584-.069 4.849-.149 3.225-1.664 4.771-4.919 4.919-1.266.058-1.644.07-4.85.07-3.204 0-3.584-.012-4.849-.07-3.26-.149-4.771-1.699-4.919-4.92-.058-1.265-.07-1.644-.07-4.849 0-3.204 0.013-3.583 0.07-4.849.149-3.227 1.664-4.771 4.919-4.919 1.266-.057 1.645-.069 4.849-.069zM12 0C8.741 0 8.333.014 7.053.072 2.695.272.273 2.69.073 7.051.014 8.333 0 8.741 0 12c0 3.259.014 3.668.072 4.948.2 4.358 2.618 6.78 6.98 6.98 1.281.058 1.689.072 4.948.072 3.259 0 3.668-.014 4.948-.072 4.354-.2 6.782-2.618 6.979-6.98.059-1.28.073-1.689.073-4.948 0-3.259-.014-3.667-.072-4.947-.196-4.354-2.617-6.78-6.979-6.98C15.668.014 15.259 0 12 0zm0 5.838a6.162 6.162 0 100 12.324 6.162 6.162 0 000-12.324zM12 16a4 4 0 110-8 4 4 0 010 8zm6.406-11.845a1.44 1.44 0 100 2.881 1.44 1.44 0 000-2.881z',
  youtube:
    'M23.498 6.163a3.003 3.003 0 00-2.11-2.11C19.518 3.545 12 3.545 12 3.545s-7.518 0-9.388.507a3.003 3.003 0 00-2.11 2.11C0 8.033 0 12 0 12s0 3.967.502 5.837a3.003 3.003 0 002.11 2.11c1.87.507 9.388.507 9.388.507s7.518 0 9.388-.507a3.003 3.003 0 002.11-2.11C24 15.967 24 12 24 12s0-3.967-.502-5.837zM9.545 15.568V8.432L15.818 12l-6.273 3.568z',
};

export function getSocialBgColor(platform: string, style: string): string {
  const s = style || 'circular-solid';
  if (s === 'circular-solid') {
    if (platform === 'facebook') return '#1877f2';
    if (platform === 'twitter') return '#000000';
    if (platform === 'linkedin') return '#0a66c2';
    if (platform === 'instagram') return '#e1306c';
    if (platform === 'youtube') return '#ff0000';
  }
  if (s === 'circular-gray') {
    return '#4b5563';
  }
  return 'transparent';
}

export function getSocialIconColor(platform: string, style: string): string {
  const s = style || 'circular-solid';
  if (s === 'circular-solid' || s === 'circular-gray') {
    return '#ffffff';
  }
  if (s === 'simple-color') {
    if (platform === 'facebook') return '#1877f2';
    if (platform === 'twitter') return '#000000';
    if (platform === 'linkedin') return '#0a66c2';
    if (platform === 'instagram') return '#e1306c';
    if (platform === 'youtube') return '#ff0000';
  }
  return '#4b5563';
}

/** The built-in starting templates offered on the wizard's Template step. */
export type TemplatePreset =
  'empty' | 'newsletter' | 'appeal' | 'event' | 'action' | 'election-day' | 'thanks' | 'welcome';

export function compileTemplateHtml(preset: TemplatePreset): string {
  return compileBlocksToHtml(getTemplateBlocks(preset));
}

export function compileTemplatePlainText(preset: TemplatePreset): string {
  return compileBlocksToPlainText(getTemplateBlocks(preset));
}

// Shared look for the starting templates: dark headings, grey body copy, one blue button style.
const HEADING_COLOR = '#111827';
const BODY_COLOR = '#374151';
const BUTTON_COLOR = '#2563eb';
const RULE_COLOR = '#e5e7eb';

function headingBlock(
  id: string,
  content: string,
  fontSize: string,
  textAlign: 'left' | 'center' = 'left',
): EmailBlock {
  return {
    id,
    type: 'heading',
    content,
    styles: { textAlign, fontSize, color: HEADING_COLOR, paddingTop: '10', paddingBottom: '5' },
  };
}

function textBlock(id: string, content: string): EmailBlock {
  return {
    id,
    type: 'text',
    content,
    styles: { textAlign: 'left', fontSize: '16px', color: BODY_COLOR, paddingTop: '5', paddingBottom: '10' },
  };
}

/**
 * A button with no link: the template cannot know the page, so the compiled href is `#` until the
 * user pastes one into the button's Link field. The copy next to each button says so.
 */
function buttonBlock(id: string, label: string): EmailBlock {
  return {
    id,
    type: 'button',
    content: label,
    styles: {
      textAlign: 'center',
      backgroundColor: BUTTON_COLOR,
      color: '#ffffff',
      borderRadius: '6',
      fontSize: '16px',
      paddingTop: '10',
      paddingBottom: '15',
    },
  };
}

function dividerBlock(id: string): EmailBlock {
  return {
    id,
    type: 'divider',
    styles: { borderColor: RULE_COLOR, borderWidth: '1', paddingTop: '10', paddingBottom: '10' },
  };
}

/**
 * The blocks of each built-in template. The body copy is writing prompts, not finished text: each
 * says what to write in that spot, and the Help Center tells users to replace them before sending.
 * No template carries a real or example link (newsletter-templates.spec.ts checks this).
 */
const TEMPLATE_BLOCKS: Record<TemplatePreset, () => EmailBlock[]> = {
  empty: () => [
    {
      id: 'e1',
      type: 'heading',
      content: 'Newsletter title',
      styles: { textAlign: 'center', fontSize: '24px', color: '#1f2937', paddingTop: '20', paddingBottom: '20' },
    },
  ],

  newsletter: () => [
    {
      id: 'n1',
      type: 'heading',
      content: 'Weekly update',
      styles: { textAlign: 'center', fontSize: '28px', color: HEADING_COLOR, paddingTop: '15', paddingBottom: '5' },
    },
    {
      id: 'n2',
      type: 'divider',
      styles: { borderColor: HEADING_COLOR, borderWidth: '2', paddingTop: '5', paddingBottom: '15' },
    },
    headingBlock('n3-h1', 'This week', '18px'),
    textBlock('n3-t1', 'Share one thing your team did this week and who it helped.'),
    dividerBlock('n3-d1'),
    headingBlock('n3-h2', 'Coming up', '18px'),
    textBlock('n3-t2', 'Add the date, time and location of your next event.'),
    dividerBlock('n3-d2'),
    headingBlock('n3-h3', 'How to help', '18px'),
    textBlock('n3-t3', 'Describe one task a volunteer can take on and how to sign up.'),
    dividerBlock('n3-d3'),
  ],

  appeal: () => [
    headingBlock('a1', 'Help us reach our goal', '26px'),
    textBlock(
      'a2',
      'Hi {FirstName|there},\n\nStart with one short story that shows why this matters now: a person you met, a problem you saw, or a decision that is coming up.',
    ),
    textBlock(
      'a3',
      'Then say exactly what a gift pays for. "$50 prints 500 flyers" is more convincing than "every dollar helps."',
    ),
    textBlock(
      'a4',
      'State your goal and your deadline, for example: "We need to raise $5,000 by Friday." Then select the button below and paste the link to your donation page.',
    ),
    buttonBlock('a5', 'Donate now'),
    textBlock('a6', 'Thank you,\n\nYour name\nYour role'),
    textBlock('a7', 'P.S. Repeat the ask in one sentence. Many readers look at the P.S. before anything else.'),
  ],

  event: () => [
    headingBlock('v1', 'You’re invited', '30px', 'center'),
    textBlock(
      'v2',
      'Hi {FirstName|there},\n\nIn one or two sentences, say what the event is and why people should come.',
    ),
    dividerBlock('v3'),
    textBlock('v4', 'When: add the date and the start and end times.\nWhere: add the address and how to get there.'),
    dividerBlock('v5'),
    textBlock(
      'v6',
      'Ask people to RSVP so you know how many to expect. Paste your RSVP or event page link into the button.',
    ),
    buttonBlock('v7', 'RSVP'),
  ],

  action: () => [
    headingBlock('t1', 'Action needed', '26px'),
    textBlock(
      't2',
      'Hi {FirstName|there},\n\nIn two or three sentences, explain what is happening and when the decision will be made.',
    ),
    headingBlock('t3', 'What you can do', '18px'),
    textBlock(
      't4',
      'Ask for one action and say how long it takes, for example: sign the petition (1 minute), call your councillor, or come to Tuesday’s meeting. Paste the link to the petition, form or page into the button.',
    ),
    buttonBlock('t5', 'Take action'),
    textBlock('t6', 'Tell people what happens after they act and when you will send an update.'),
  ],

  'election-day': () => [
    headingBlock('g1', 'How to vote', '28px', 'center'),
    textBlock('g2', 'Hi {FirstName|there},\n\nAdd the election date and the hours the polls are open.'),
    dividerBlock('g3'),
    headingBlock('g4', 'Where to vote', '18px'),
    textBlock(
      'g5',
      'Tell people how to find their polling place: the address on their voter card, or the election agency’s lookup page. Paste that page’s link into the button.',
    ),
    buttonBlock('g6', 'Find your polling place'),
    headingBlock('g7', 'Can’t vote on election day?', '18px'),
    textBlock('g8', 'Add the dates and places for advance or early voting, if there are any.'),
    headingBlock('g9', 'What to bring', '18px'),
    textBlock('g10', 'List the identification your election agency accepts.'),
    headingBlock('g11', 'Need a ride?', '18px'),
    textBlock(
      'g12',
      'If your team drives people to the polls, say how to ask for a ride: reply to this email or call your office.',
    ),
  ],

  thanks: () => [
    headingBlock('k1', 'Thank you', '30px', 'center'),
    textBlock(
      'k2',
      'Hi {FirstName|there},\n\nSay what you are thanking people for: a campaign, an event, or a year of support.',
    ),
    headingBlock('k3', 'What we did together', '18px'),
    textBlock(
      'k4',
      'Give two or three numbers people can picture, such as doors knocked, calls made, dollars raised or people who came.',
    ),
    headingBlock('k5', 'What comes next', '18px'),
    textBlock('k6', 'Tell people what happens next and how they can stay involved.'),
    textBlock('k7', 'With thanks,\n\nYour name'),
  ],

  welcome: () => [
    {
      id: 'w1',
      type: 'spacer',
      styles: { height: '20' },
    },
    {
      id: 'w2',
      type: 'heading',
      content: 'Welcome',
      styles: { textAlign: 'center', fontSize: '28px', color: '#1f2937', paddingTop: '10', paddingBottom: '10' },
    },
    {
      id: 'w3',
      type: 'image',
      imageUrl: 'assets/newsletters/welcome_banner.png',
      imageAlt: 'Waving team welcome banner',
      imageWidth: '100%',
      styles: { textAlign: 'center', paddingTop: '10', paddingBottom: '10' },
    },
    {
      id: 'w4',
      type: 'text',
      content:
        'Hi {FirstName|there},\n\nThanks for joining our mailing list. What would you like to hear about? Reply to this email and let us know.',
      styles: { textAlign: 'left', fontSize: '16px', color: '#4b5563', paddingTop: '15', paddingBottom: '15' },
    },
  ],
};

/** A fresh copy of a built-in template's blocks (callers may mutate it). */
export function getTemplateBlocks(preset: TemplatePreset): EmailBlock[] {
  return TEMPLATE_BLOCKS[preset]();
}

export function compileBlocksToHtml(blockList: EmailBlock[]): string {
  let blocksHtml = '';

  for (const block of blockList) {
    const pTop = block.styles?.paddingTop || '12';
    const pBottom = block.styles?.paddingBottom || '12';
    const tAlign = block.styles?.textAlign || 'center';
    const color = block.styles?.color || '#333333';
    const fSize = block.styles?.fontSize || '16px';
    const bg = block.styles?.backgroundColor || '#ffffff';
    const radius = block.styles?.borderRadius || '4';

    if (block.type === 'heading') {
      blocksHtml += `
        <!-- Block: Heading -->
        <table border="0" cellpadding="0" cellspacing="0" width="100%">
          <tr>
            <td style="padding: ${pTop}px 24px ${pBottom}px 24px; color: ${color}; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: ${fSize}; font-weight: bold; text-align: ${tAlign}; line-height: 1.3;">
              ${escapeHtmlText(block.content || '')}
            </td>
          </tr>
        </table>`;
    } else if (block.type === 'text') {
      const textContent = paragraphBlockHtml(block);
      blocksHtml += `
        <!-- Block: Text -->
        <table border="0" cellpadding="0" cellspacing="0" width="100%">
          <tr>
            <td style="padding: ${pTop}px 24px ${pBottom}px 24px; color: ${color}; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: ${fSize}; text-align: ${tAlign}; line-height: 1.6;">
              ${textContent}
            </td>
          </tr>
        </table>`;
    } else if (block.type === 'image') {
      const imgUrl =
        block.imageUrl || 'https://images.unsplash.com/photo-1557683316-973673baf926?auto=format&fit=crop&w=600&q=80';
      const imgAlt = block.imageAlt || 'Image';
      const imgWidth = block.imageWidth || '100%';
      const maxWStyle = imgWidth.endsWith('%')
        ? `width: ${imgWidth}; max-width: 100%;`
        : `width: 100%; max-width: ${imgWidth};`;

      let imgHtml = `<img src="${escapeHtmlAttribute(imgUrl)}" alt="${escapeHtmlAttribute(imgAlt)}" style="display: block; ${maxWStyle} height: auto; border: 0; border-radius: 4px;" />`;
      if (block.linkUrl?.trim()) {
        imgHtml = `<a href="${escapeHtmlAttribute(blockLinkHref(block.linkUrl))}" target="_blank" style="text-decoration: none;">${imgHtml}</a>`;
      }

      blocksHtml += `
        <!-- Block: Image -->
        <table border="0" cellpadding="0" cellspacing="0" width="100%">
          <tr>
            <td align="${tAlign}" style="padding: ${pTop}px 24px ${pBottom}px 24px;">
              ${imgHtml}
            </td>
          </tr>
        </table>`;
    } else if (block.type === 'button') {
      const btnLink = blockLinkHref(block.linkUrl);
      blocksHtml += `
        <!-- Block: Button -->
        <table border="0" cellpadding="0" cellspacing="0" width="100%">
          <tr>
            <td align="${tAlign}" style="padding: ${pTop}px 24px ${pBottom}px 24px;">
              <table border="0" cellpadding="0" cellspacing="0" style="border-collapse: separate;">
                <tr>
                  <td align="center" valign="middle" bgcolor="${bg}" style="border-radius: ${radius}px;">
                    <a href="${escapeHtmlAttribute(btnLink)}" target="_blank" style="display: inline-block; padding: 12px 24px; color: ${color}; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: ${fSize}; font-weight: bold; text-decoration: none; border-radius: ${radius}px;">
                      ${escapeHtmlText(block.content || '')}
                    </a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
        </table>`;
    } else if (block.type === 'divider') {
      const borderW = block.styles?.borderWidth || '1';
      const borderC = block.styles?.borderColor || '#e5e7eb';
      blocksHtml += `
        <!-- Block: Divider -->
        <table border="0" cellpadding="0" cellspacing="0" width="100%">
          <tr>
            <td style="padding: ${pTop}px 24px ${pBottom}px 24px;">
              <table border="0" cellpadding="0" cellspacing="0" width="100%">
                <tr>
                  <td style="border-top: ${borderW}px solid ${borderC}; font-size: 0; line-height: 0;">
                    &nbsp;
                  </td>
                </tr>
              </table>
            </td>
          </tr>
        </table>`;
    } else if (block.type === 'spacer') {
      const h = block.styles?.height || '20';
      blocksHtml += `
        <!-- Block: Spacer -->
        <table border="0" cellpadding="0" cellspacing="0" width="100%">
          <tr>
            <td height="${h}" style="font-size: 0; line-height: 0;">
              &nbsp;
            </td>
          </tr>
        </table>`;
    } else if (block.type === 'social') {
      let tdSocials = '';
      const style = block.socialIconStyle || 'circular-solid';
      for (const social of block.socials || []) {
        const char = social.platform.charAt(0).toUpperCase();
        const svgPath = socialSvgPaths[social.platform] || '';
        const bgColor = getSocialBgColor(social.platform, style);
        const iconColor = getSocialIconColor(social.platform, style);
        const r = style.startsWith('circular') ? '50%' : '0%';

        tdSocials += `
          <td style="padding: 0 8px;" align="center" valign="middle">
            <a href="${escapeHtmlAttribute(blockLinkHref(social.url))}" target="_blank" style="text-decoration: none; display: block; width: 32px; height: 32px; background-color: ${bgColor}; border-radius: ${r}; line-height: 32px; text-align: center; color: ${iconColor};">
              <!--[if !mso]><!-->
              <svg viewBox="0 0 24 24" width="16" height="16" fill="${iconColor}" style="display: inline-block; vertical-align: middle; width: 16px; height: 16px; margin-top: 8px;">
                <path d="${svgPath}"></path>
              </svg>
              <!--<![endif]-->
              <!--[if mso]>
              <span style="color: ${iconColor}; font-weight: bold; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 14px;">${char}</span>
              <![endif]-->
            </a>
          </td>`;
      }

      blocksHtml += `
        <!-- Block: Social Links -->
        <table border="0" cellpadding="0" cellspacing="0" width="100%">
          <tr>
            <td align="${tAlign}" style="padding: ${pTop}px 24px ${pBottom}px 24px;">
              <table border="0" cellpadding="0" cellspacing="0">
                <tr>
                  ${tdSocials}
                </tr>
              </table>
            </td>
          </tr>
        </table>`;
    }
  }

  const jsonString = encodeURIComponent(JSON.stringify(blockList));
  const metadataComment = `<!-- PPLCRM_VISUAL_BLOCKS_DATA: ${jsonString} -->`;

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Newsletter</title>
  <style>
    body {
      margin: 0;
      padding: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      background-color: #f3f4f6;
    }
    table {
      border-collapse: collapse;
    }
    img {
      border: 0;
      height: auto;
      line-height: 100%;
      outline: none;
      text-decoration: none;
      display: block;
    }
  </style>
</head>
<body style="margin: 0; padding: 0; background-color: #f3f4f6;">
  <table border="0" cellpadding="0" cellspacing="0" width="100%" style="background-color: #f3f4f6; padding: 20px 0;">
    <tr>
      <td align="center">
        <!-- Main Email Container -->
        <table border="0" cellpadding="0" cellspacing="0" width="600" style="background-color: #ffffff; border-radius: 8px; overflow: hidden; box-shadow: 0 4px 6px rgba(0, 0, 0, 0.05); border: 1px solid #e5e7eb;">
          <tr>
            <td style="padding: 0;">
              ${blocksHtml}
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
  ${metadataComment}
</body>
</html>`;
}

export function compileBlocksToPlainText(blockList: EmailBlock[]): string {
  let text = '';

  for (const block of blockList) {
    if (block.type === 'heading') {
      text += `\n\n${block.content || ''}\n====================\n`;
    } else if (block.type === 'text') {
      text += `\n\n${paragraphBlockPlainText(block)}\n`;
    } else if (block.type === 'image') {
      text += `\n\n[Image: ${block.imageAlt || ''}] (${block.imageUrl || ''})\n`;
    } else if (block.type === 'button') {
      text += `\n\n${block.content || 'Click Here'}: ${block.linkUrl ? blockLinkHref(block.linkUrl) : ''}\n`;
    } else if (block.type === 'divider') {
      text += `\n\n-----------------------------------------\n`;
    } else if (block.type === 'spacer') {
      text += `\n`;
    } else if (block.type === 'social') {
      text += '\n\n';
      for (const social of block.socials || []) {
        text += `${social.platform.toUpperCase()}: ${social.url ? blockLinkHref(social.url) : ''} | `;
      }
      text += '\n';
    }
  }

  return text.trim();
}
