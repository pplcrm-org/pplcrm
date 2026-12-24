import formBody from '@fastify/formbody';
import type { FastifyPluginCallback } from 'fastify';

import { PUBLIC_FAILURE_MESSAGE, httpStatusOf, publicMessageOf } from '../../../lib/public-route-errors';
import { checkRateLimit } from '../../../lib/rate-limiter';
import { logger } from '../../../logger';
import { emitDomainEvent } from '../../../lib/domain-events';
import { countNewsletterUnsubscribe } from '../services/newsletter-statistics';
import { decodeUnsubscribeToken, TEST_UNSUBSCRIBE_TOKEN } from '../unsubscribe-token';
import { publicOrgName } from '../../../lib/public-tenant';
import { bindRequestTenant } from '../../../lib/tenant-context';
import { EmailOptOutsRepo } from '../../../lib/email-opt-outs.repo';

const optOuts = new EmailOptOutsRepo();

// The unsubscribe link of every newsletter and automation email: in the footer, and as RFC 8058
// one-click in the List-Unsubscribe header. The token authenticates the request: it names exactly
// one (tenant, person, email) and is HMAC-signed, so there is no session and no enumeration
// surface.
//
// Every link stops all newsletters and automation emails of the organization, from every campaign,
// including campaigns created later (owner decision 2026-12-24; newsletter links used to stop one
// campaign). See EmailOptOutsRepo for what is stored and how the person can subscribe again.

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const PAGE_HEAD = `<meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
           background: #f8fafc; color: #1e293b; margin: 0; padding: 40px 20px; }
    .card { max-width: 480px; margin: 40px auto; background: #fff; border: 1px solid #e2e8f0;
            border-radius: 12px; padding: 32px; text-align: center; }
    h1 { font-size: 20px; margin: 0 0 12px; }
    p { color: #475569; line-height: 1.6; margin: 0 0 20px; }
    button { font-size: 15px; font-weight: 600; color: #fff; background: #dc2626; border: 0;
             border-radius: 8px; padding: 12px 24px; cursor: pointer; }
    .org { display: flex; align-items: center; justify-content: center; gap: 8px;
           margin: 0 0 20px; padding: 0 0 16px; border-bottom: 1px solid #e2e8f0; }
    .avatar { display: inline-flex; align-items: center; justify-content: center;
              width: 28px; height: 28px; border-radius: 999px; background: #0ea5e9;
              color: #fff; font-size: 12px; font-weight: 700; letter-spacing: .02em; }
    .orgname { font-size: 14px; font-weight: 600; color: #1e293b; }
  </style>`;

/**
 * The organisation's name, shown on every page below.
 *
 * A recipient clicking "unsubscribe" in mail from "Amira for Ward 7" used to land on an anonymous
 * grey card that named nobody — which reads like a phishing page and is a poor moment to lose
 * their trust. The public form pages already identify the org this way (public-form.ts).
 * Best-effort: a lookup failure must never block an unsubscribe.
 */
async function orgNameFor(tenantId: string): Promise<string | null> {
  try {
    return await publicOrgName(tenantId);
  } catch (err) {
    logger.warn({ err, tenantId }, 'Could not resolve the org name for the unsubscribe page');
    return null;
  }
}

/** Org identity block: shown above the card's heading when we know who sent the mail. */
function orgHeader(orgName: string | null): string {
  if (!orgName) return '';
  const initials =
    orgName
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part.charAt(0).toUpperCase())
      .join('') || 'PC';
  return `<div class="org"><span class="avatar">${escapeHtml(initials)}</span><span class="orgname">${escapeHtml(orgName)}</span></div>`;
}

function resultPage(title: string, message: string, orgName: string | null = null): string {
  return `<!DOCTYPE html>
<html>
<head>
  ${PAGE_HEAD}
  <title>${escapeHtml(title)}</title>
</head>
<body>
  <div class="card">
    ${orgHeader(orgName)}
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(message)}</p>
  </div>
</body>
</html>`;
}

/** Shown for a failure that says nothing about the link. The button opens the same link again. */
function tryAgainPage(actionPath: string, message: string): string {
  return `<!DOCTYPE html>
<html>
<head>
  ${PAGE_HEAD}
  <title>Something went wrong</title>
</head>
<body>
  <div class="card">
    <h1>Something went wrong</h1>
    <p>We could not confirm that you are unsubscribed. ${escapeHtml(message)}</p>
    <form method="GET" action="${escapeHtml(actionPath)}">
      <button type="submit">Try again</button>
    </form>
  </div>
</body>
</html>`;
}

// GET is safe/idempotent: it must NOT unsubscribe (mail scanners and link prefetchers — Outlook
// SafeLinks, antivirus — issue GETs on links in email bodies, which would silently unsubscribe a
// recipient who never clicked). It renders a one-button form that POSTs back to the same token URL.
function confirmPromptPage(email: string, actionPath: string, orgName: string | null): string {
  return `<!DOCTYPE html>
<html>
<head>
  ${PAGE_HEAD}
  <title>${orgName ? escapeHtml(orgName) + ' · Unsubscribe' : 'Unsubscribe'}</title>
</head>
<body>
  <div class="card">
    ${orgHeader(orgName)}
    <h1>Unsubscribe</h1>
    <p>
      Stop sending email to <strong>${escapeHtml(email)}</strong>${orgName ? ` from ${escapeHtml(orgName)}` : ''}.
    </p>
    <form method="POST" action="${escapeHtml(actionPath)}">
      <button type="submit">Unsubscribe</button>
    </form>
  </div>
</body>
</html>`;
}

/** What the link in a test email opens. Not a failure: the sender is checking that the link works. */
function testLinkPage(): string {
  return resultPage(
    'This was a test email',
    'The unsubscribe link works. In an email to a real recipient it stops all newsletters and automated emails to that person. Nobody was unsubscribed now.',
  );
}

const unsubscribeRoute: FastifyPluginCallback = (fastify, _opts, done) => {
  // Both the confirm page's <form method="POST"> and an RFC 8058 one-click arrive as
  // application/x-www-form-urlencoded; the global server only parses JSON, so without this
  // parser Fastify replies 415 before the POST handler ever runs.
  void fastify.register(formBody);

  // A person opened this in a browser, so a failure answers with a page they can act on.
  fastify.setErrorHandler((err, request, reply) => {
    const status = httpStatusOf(err);
    if (status >= 500) request.log.error({ err }, '[unsubscribe] Could not process an unsubscribe link');
    return reply
      .code(status)
      .type('text/html')
      .send(tryAgainPage(request.url, publicMessageOf(err, PUBLIC_FAILURE_MESSAGE)));
  });

  // GET only confirms — it never mutates (see confirmPromptPage). The actual unsubscribe is the POST
  // below, which also satisfies RFC 8058 one-click (mail clients POST `List-Unsubscribe=One-Click`).
  fastify.get<{ Params: { token: string } }>('/:token', async (request, reply) => {
    // Tokens are unguessable, so a burst of misses is someone probing — throttle by IP.
    checkRateLimit(`unsubscribe:${request.ip}`, 30, 60 * 1000);
    if (request.params.token === TEST_UNSUBSCRIBE_TOKEN) return reply.code(200).type('text/html').send(testLinkPage());

    const payload = decodeUnsubscribeToken(request.params.token);
    if (!payload) {
      return reply
        .code(404)
        .type('text/html')
        .send(resultPage('Link not valid', 'This unsubscribe link is not valid.'));
    }
    bindRequestTenant(payload.tenantId);

    return reply
      .code(200)
      .type('text/html')
      .send(confirmPromptPage(payload.email, request.url, await orgNameFor(payload.tenantId)));
  });

  fastify.post<{ Params: { token: string } }>('/:token', async (request, reply) => {
    checkRateLimit(`unsubscribe:${request.ip}`, 30, 60 * 1000);
    if (request.params.token === TEST_UNSUBSCRIBE_TOKEN) return reply.code(200).type('text/html').send(testLinkPage());

    const payload = decodeUnsubscribeToken(request.params.token);
    if (!payload) {
      return reply
        .code(404)
        .type('text/html')
        .send(resultPage('Link not valid', 'This unsubscribe link is not valid.'));
    }
    bindRequestTenant(payload.tenantId);

    const { tenantId, personId, email, newsletterId } = payload;
    const newlyOptedOut = await optOuts
      .transaction()
      .execute((trx) =>
        optOuts.record({ tenant_id: tenantId, person_id: personId, email, newsletter_id: newsletterId ?? null }, trx),
      );

    logger.info(
      { tenantId, personId, newsletterId: newsletterId ?? null, changed: newlyOptedOut.length > 0 },
      '[unsubscribe] Unsubscribe from all email of the organization processed',
    );
    if (newsletterId) await countNewsletterUnsubscribe({ tenantId, newsletterId, personId, email });

    // REVIEW4 T1-2: a new opt-out fires the new_unsubscriber automations
    // (win-back/goodbye). Best-effort only — this route is public and the consent write above
    // must NEVER fail because enrollment failed. A repeat click changes nothing and fires nothing.
    for (const changedId of newlyOptedOut) {
      try {
        await emitDomainEvent({
          type: 'person.subscription_changed',
          tenantId,
          personId: changedId,
          status: 'unsubscribed',
        });
      } catch (err) {
        logger.error(
          { err, tenantId, personId: changedId },
          '[unsubscribe] Could not trigger new_unsubscriber automations after unsubscribe',
        );
      }
    }

    // Resolved after the write, never before it: the unsubscribe is the thing that must not fail,
    // and this only decorates the confirmation.
    const orgName = await orgNameFor(tenantId);

    return reply
      .code(200)
      .type('text/html')
      .send(
        resultPage(
          "You're unsubscribed",
          orgName
            ? `${email} will no longer receive emails from ${orgName}.`
            : `${email} will no longer receive emails from this organization.`,
          orgName,
        ),
      );
  });

  done();
};

export default unsubscribeRoute;
