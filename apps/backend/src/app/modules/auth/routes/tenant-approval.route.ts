import formBody from '@fastify/formbody';
import type { FastifyPluginCallback } from 'fastify';

import { TransactionalEmailService } from '../../../lib/mail/transactional-mail.service';
import { PUBLIC_FAILURE_MESSAGE, httpStatusOf, publicMessageOf } from '../../../lib/public-route-errors';
import { checkSharedRateLimit } from '../../../lib/durable-rate-limiter';
import { bindRequestTenant, runAcrossTenants } from '../../../lib/tenant-context';
import { env } from '../../../../env';
import { html } from '../../../lib/html-escape';
import { publicButtonForm, renderPublicMessage } from '../../../lib/public-page-shell';
import { findTenantByApprovalToken, recordApprovalDecision } from '../tenant-approval';
import { logger } from '../../../logger';

/**
 * The ops end of the closed-beta gate: one link, mailed to the ops inbox when a workspace
 * signs up, that approves or declines it.
 *
 * The token IS the authentication — there is no session here, and ops may well be reading
 * mail on a phone. It is unguessable, single-use, and names exactly one tenant, which is the
 * same bargain the unsubscribe and companion links make.
 *
 * GET only renders the decision page; it must NOT decide anything. Link scanners and
 * prefetchers (Outlook SafeLinks, antivirus, the ops inbox's own preview) issue GETs on
 * every URL in an email, and a GET that approved would let a mail scanner silently admit
 * every signup. The decision is the POST from that page.
 */

const MIN15 = 15 * 60 * 1000;

const mailService = new TransactionalEmailService();

function resultPage(heading: string, message: string): string {
  return renderPublicMessage({ heading, paragraphs: [message] });
}

/** The two-button decision page. Both buttons POST back to the same token URL. */
function decisionPage(
  actionPath: string,
  tenant: { tenantName: string; ownerEmail: string | null; ownerFirstName: string | null },
): string {
  return renderPublicMessage({
    heading: 'Beta signup',
    paragraphs: ['This workspace is waiting to be let into the beta. Nobody can sign into it until you decide.'],
    extra: html`<dl>
        <dt>Organization</dt>
        <dd>${tenant.tenantName}</dd>
        <dt>Owner</dt>
        <dd>${tenant.ownerFirstName ?? 'Not given'}</dd>
        <dt>Email</dt>
        <dd>${tenant.ownerEmail ?? 'Not given'}</dd>
      </dl>
      ${publicButtonForm({
        method: 'POST',
        action: actionPath,
        buttons: [
          { label: 'Approve', name: 'decision', value: 'approve' },
          { label: 'Decline', name: 'decision', value: 'decline', second: true },
        ],
      })}`,
  });
}

/**
 * Tell the owner their workspace is open.
 *
 * Sent directly rather than through the outbox: this runs in a plain request handler with no
 * surrounding transaction, so there is nothing to be atomic with. Best-effort — a mail
 * failure must not make ops believe the approval itself failed, because it did not.
 */
async function notifyOwnerApproved(tenantId: string, email: string, firstName: string | null): Promise<void> {
  try {
    await mailService.sendMail({
      to: email,
      tenant_id: tenantId,
      audience: 'account',
      subject: 'Your pplCRM workspace is ready',
      text: `Hi ${firstName ?? 'there'},\n\nGood news: your pplCRM workspace has been approved and is open. Sign in at ${env.appUrl}/signin.\n\nThanks for your patience while we let beta workspaces in gradually.`,
      html: html`<h2>Your workspace is ready</h2>
        <p>Hi ${firstName ?? 'there'},</p>
        <p>Good news: your pplCRM workspace has been approved and is open for business.</p>
        <div class="btn-container">
          <a href="${env.appUrl}/signin" class="btn">Sign in to pplCRM</a>
        </div>
        <p>Thanks for your patience while we let beta workspaces in gradually.</p>`,
    });
  } catch (err) {
    logger.error({ err, tenantId }, '[tenant-approval] Approved, but the owner notification failed to send');
  }
}

const tenantApprovalRoute: FastifyPluginCallback = (fastify, _opts, done) => {
  // The decision page posts application/x-www-form-urlencoded; the server only parses JSON
  // globally, so without this the POST would 415 before the handler ran.
  void fastify.register(formBody);

  // Opened in a browser from an email, so a failure answers with a page that can be tried again.
  fastify.setErrorHandler((err, request, reply) => {
    const status = httpStatusOf(err);
    if (status >= 500) request.log.error({ err }, '[tenant-approval] Could not process an approval link');
    return reply
      .code(status)
      .type('text/html')
      .send(
        renderPublicMessage({
          heading: 'Something went wrong',
          outcome: 'failed',
          paragraphs: [publicMessageOf(err, PUBLIC_FAILURE_MESSAGE)],
          extra: publicButtonForm({ method: 'GET', action: request.url, buttons: [{ label: 'Try again' }] }),
        }),
      );
  });

  fastify.get<{ Params: { token: string } }>('/:token', async (request, reply) => {
    // Tokens are unguessable, so a burst of misses is someone probing.
    await checkSharedRateLimit(`tenant-approval:${request.ip}`, 30, MIN15);

    const tenant = await runAcrossTenants(() => findTenantByApprovalToken(request.params.token));
    if (!tenant) {
      return reply
        .code(404)
        .type('text/html')
        .send(
          resultPage(
            'Link not valid',
            'This approval link is not valid, or it has already been used. Each signup gets one.',
          ),
        );
    }

    if (tenant.status !== 'pending') {
      return reply
        .code(200)
        .type('text/html')
        .send(resultPage('Already decided', `${tenant.tenantName} has already been ${tenant.status}.`));
    }

    return reply.code(200).type('text/html').send(decisionPage(request.url, tenant));
  });

  fastify.post<{ Params: { token: string }; Body: { decision?: string } }>('/:token', async (request, reply) => {
    await checkSharedRateLimit(`tenant-approval:${request.ip}`, 30, MIN15);

    const decision = request.body?.decision === 'approve' ? 'approved' : 'declined';

    const tenant = await runAcrossTenants(() => findTenantByApprovalToken(request.params.token));
    if (!tenant) {
      return reply
        .code(404)
        .type('text/html')
        .send(
          resultPage(
            'Link not valid',
            'This approval link is not valid, or it has already been used. Each signup gets one.',
          ),
        );
    }

    bindRequestTenant(tenant.tenantId);

    // Spends the token and refuses anything already decided, so a double-submit or a replayed
    // link reports the truth instead of claiming a change it did not make.
    const decided = await recordApprovalDecision(tenant.tenantId, decision);
    if (!decided) {
      return reply
        .code(200)
        .type('text/html')
        .send(resultPage('Already decided', `${tenant.tenantName} has already been decided.`));
    }

    logger.info({ tenantId: tenant.tenantId, decision }, '[tenant-approval] Beta signup decided from the ops link');

    if (decision === 'approved' && tenant.ownerEmail) {
      await notifyOwnerApproved(tenant.tenantId, tenant.ownerEmail, tenant.ownerFirstName);
    }

    return reply
      .code(200)
      .type('text/html')
      .send(
        decision === 'approved'
          ? resultPage('Approved', `${tenant.tenantName} can now sign in. The owner has been emailed.`)
          : resultPage(
              'Declined',
              `${tenant.tenantName} stays on the waitlist. They keep seeing the "waiting for approval" message; no email was sent.`,
            ),
      );
  });

  done();
};

export default tenantApprovalRoute;
