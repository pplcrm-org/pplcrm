import type { Kysely } from 'kysely';

import { workflowStepProblem } from '@common';
import type { IAuthKeyPayload, WorkflowTestEmailType } from '../../../../../../libs/common/src';
import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { env } from '../../../env';
import { InternalError, NotFoundError, PreconditionFailedError } from '../../errors/app-errors';
import { automationSubject, buildAutomationFooter, renderAutomationParts } from '../../lib/mail/automation-render';
import { NewsletterEmailService } from '../../lib/mail/newsletter-mail.service';
import { sanitizeEmailDocument } from '../../lib/mail/sanitize-util';
import { markNewsletterImagesSent } from '../../lib/newsletter-images';
import { checkRateLimit } from '../../lib/rate-limiter';
import { assertNotDemoMode } from '../../lib/demo-guard';
import { assertTenantSendingNotBlocked } from './send-guards';
import { testUnsubscribeUrl } from './unsubscribe-token';
import { findWorkspaceSlug } from '../../lib/workspace-address';
import { loadAutomationSender } from './automation-sender';

/** The sender of a test while the workspace has no From address. A real automation email is refused then. */
const FALLBACK_FROM_EMAIL = 'hello@pplcrm.com';

const TESTS_PER_HOUR = 20;
const HOUR_MS = 60 * 60 * 1000;

export interface AutomationTestEmailResult {
  to: string;
  /** False when the test came from pplCRM's own address, because the workspace has not chosen one. */
  hasFromAddress: boolean;
}

/**
 * Sends one step's email to the person who is signed in, with their own name filled in. The recipient is
 * read from their account and cannot be chosen: otherwise this would mail any content to any stranger.
 */
export async function sendAutomationTestEmail(
  db: Kysely<Models>,
  auth: IAuthKeyPayload,
  email: WorkflowTestEmailType,
): Promise<AutomationTestEmailResult> {
  const tenantId = auth.tenant_id;
  await assertNotDemoMode(db, tenantId);
  const problem = workflowStepProblem({ kind: 'send_email', ...email });
  if (problem !== null) throw new PreconditionFailedError(`This email is not finished. ${problem}`);

  const sender = await loadAutomationSender(db, tenantId);
  assertTenantSendingNotBlocked(sender.tenant);
  // The same counter as the test emails of newsletters: the limit is for the workspace's tests together.
  checkRateLimit(`sendTestEmail:${tenantId}`, TESTS_PER_HOUR, HOUR_MS);

  const user = await db
    .selectFrom('authusers')
    .select(['email', 'first_name', 'last_name'])
    .where('tenant_id', '=', tenantId)
    .where('id', '=', auth.user_id)
    .executeTakeFirst();
  if (!user?.email) throw new NotFoundError('We couldn’t find your account email address for the test send.');

  const unsubscribeUrl = testUnsubscribeUrl(await findWorkspaceSlug(db, tenantId));
  const recipient = { email: user.email, first_name: user.first_name, last_name: user.last_name, unsubscribeUrl };
  const content = {
    cleanedHtml: await sanitizeEmailDocument(email.html_content, { tenantId, from: 'request' }),
    plain_text_content: email.plain_text_content ?? null,
    preview_text: email.preview_text ?? null,
  };
  const { html, text } = renderAutomationParts(content, recipient, env.appUrl);
  const footer = buildAutomationFooter(unsubscribeUrl, sender.address, sender.disclaimer);

  const delivered = await new NewsletterEmailService().sendNewsletter({
    fromName: sender.fromName,
    fromEmail: sender.fromEmail ?? FALLBACK_FROM_EMAIL,
    replyTo: sender.replyTo,
    recipients: [{ email: user.email }],
    subject: automationSubject(email.subject ?? null, recipient),
    html: html + footer.html,
    text: text + footer.text,
    sendgridApiKey: sender.sendgridApiKey,
    subuserUsername: sender.subuserUsername,
  });
  if (delivered === 0) throw new InternalError('The mail provider accepted no recipient for a test email');

  // A test email is a sent email: its uploaded images must keep loading in that inbox.
  await markNewsletterImagesSent(db, tenantId, email.html_content ?? null);
  return { to: user.email, hasFromAddress: sender.fromEmail !== undefined };
}
