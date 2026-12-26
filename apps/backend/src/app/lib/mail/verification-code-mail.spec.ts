import { describe, expect, it } from 'vitest';

import { verificationCodeMail } from './verification-code-mail';

describe('the email with a code', () => {
  it('says whose code it is, where to enter it and how long it works', () => {
    const mail = verificationCodeMail({
      code: '012345',
      from: 'Riverton <Tenants>',
      where: 'on the volunteer page of Riverton <Tenants>',
      validMinutes: 10,
      notYou: 'If you did not ask for this code, ignore this email.',
    });
    expect(mail.subject).toBe('Your Riverton <Tenants> code');
    for (const part of ['012345', 'It expires in 10 minutes.', 'If you did not ask for this code']) {
      expect(mail.text).toContain(part);
      expect(String(mail.html)).toContain(part);
    }
    expect(String(mail.html)).toContain('Riverton &lt;Tenants&gt;');
    expect(String(mail.html)).not.toContain('<Tenants>');
  });
});
