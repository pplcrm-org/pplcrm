import { verificationCodeMail } from '../../lib/mail/verification-code-mail';
import { CODE_TTL_MS } from './services/companion-access-lookups.service';

/** The code a volunteer enters to open the volunteer page: with a personal link, or after joining. */
export function volunteerCodeMail(code: string, orgName: string): ReturnType<typeof verificationCodeMail> {
  return verificationCodeMail({
    code,
    from: `${orgName} volunteer`,
    where: `on the volunteer page of ${orgName}`,
    validMinutes: CODE_TTL_MS / 60_000,
    notYou: 'If you did not ask for this code, ignore this email.',
  });
}
