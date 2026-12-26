import { html } from '../../lib/html-escape';
import type { SendMailOptions } from '../../lib/mail/transactional-mail.service';

/** The email with the private link to a donor's giving page, asked for by the donor or sent by staff. */
export function givingPageMail(input: {
  orgName: string;
  firstName: string | null;
  url: string;
  askedByDonor: boolean;
}): Pick<SendMailOptions, 'subject' | 'text' | 'html'> {
  const { orgName, url } = input;
  const greeting = `Hi ${input.firstName || 'there'},`;
  const intro = `This is your personal giving page for ${orgName}. It shows your gifts and receipts, and you can change a monthly gift there.`;
  const privacy = 'The link is private. Do not forward this email.';
  const ignore = input.askedByDonor ? 'If you did not ask for this link, ignore this email.' : null;
  return {
    subject: `Your giving page for ${orgName}`,
    text: [greeting, intro, url, privacy, ignore].filter(Boolean).join('\n\n'),
    // The first name and the organization name are typed by people: `html` escapes them.
    html: html`<p>${greeting}</p>
      <p>${intro}</p>
      <div class="btn-container"><a href="${url}" class="btn">Open your giving page</a></div>
      <p>${privacy}</p>
      ${ignore ? html`<p>${ignore}</p>` : ''}`,
  };
}
