import { html } from '../html-escape';
import type { SendMailOptions } from './transactional-mail.service';

/**
 * The one email that carries a code: for signing in to pplCRM, and for a volunteer who opens the
 * volunteer page of an organization.
 */
export function verificationCodeMail(input: {
  code: string;
  /** pplCRM, or the organization the volunteer helps. */
  from: string;
  /** Finishes the sentence "Enter this code". */
  where: string;
  validMinutes: number;
  /** What to do for somebody who did not ask for the code. */
  notYou: string;
}): Pick<SendMailOptions, 'subject' | 'text' | 'html'> {
  const { code, from, where, validMinutes, notYou } = input;
  const instruction = `Enter this code ${where}. It expires in ${validMinutes} minutes.`;
  return {
    subject: `Your ${from} code`,
    text: `Your code is ${code}.\n\n${instruction}\n\n${notYou}`,
    html: html`<h2>Your code</h2>
      <p>${instruction}</p>
      <div class="otp-container"><span class="otp-code">${code}</span></div>
      <p class="warning">${notYou}</p>`,
  };
}
