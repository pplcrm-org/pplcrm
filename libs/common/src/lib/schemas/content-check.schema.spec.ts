import { describe, expect, it } from 'vitest';

import { RunPreflightObj } from './content-check.schema';
import { AddMarketingEmailObj } from './marketing.schema';

// C4:MAIL-9 (plan item 240): the check had length limits that saving a newsletter does not have, so a long
// newsletter could be saved and sent but its check failed.
describe('RunPreflightObj', () => {
  it.each([
    ['subject', { subject: 's'.repeat(501) }],
    ['HTML', { html: 'h'.repeat(500_001) }],
    ['plain text', { plainText: 't'.repeat(200_001) }],
  ])('accepts a %s as long as a newsletter can be saved with', (_field, long) => {
    const content = { subject: 'Hello', html: '<p>Hello</p>', plainText: 'Hello', ...long };

    const saved = AddMarketingEmailObj.safeParse({
      name: 'May update',
      subject: content.subject,
      html_content: content.html,
      plain_text_content: content.plainText,
    });

    expect(saved.success).toBe(true);
    expect(RunPreflightObj.safeParse(content).success).toBe(true);
  });

  it('control: still requires a subject and HTML', () => {
    expect(RunPreflightObj.safeParse({ subject: 'Hello' }).success).toBe(false);
  });
});
