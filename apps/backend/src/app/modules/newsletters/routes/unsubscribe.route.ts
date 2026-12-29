import formBody from '@fastify/formbody';
import type { FastifyPluginCallback } from 'fastify';

import { PUBLIC_FAILURE_MESSAGE, httpStatusOf, publicMessageOf } from '../../../lib/public-route-errors';
import { checkRateLimit } from '../../../lib/rate-limiter';
import { logger } from '../../../logger';
import { emitDomainEvent } from '../../../lib/domain-events';
import { countNewsletterUnsubscribe } from '../services/newsletter-statistics';
import { canSubscribeAgain, sendSubscribeAgainLink, type SubscribeAgainOutcome } from '../services/subscribe-again';
import { decodeUnsubscribeToken, TEST_UNSUBSCRIBE_TOKEN, type UnsubscribeTokenPayload } from '../unsubscribe-token';
import { html } from '../../../lib/html-escape';
import { publicButtonForm, renderPublicMessage } from '../../../lib/public-page-shell';
import { publicOrgNameOrNull } from '../../../lib/public-tenant';
import { bindRequestTenant } from '../../../lib/tenant-context';
import { EmailOptOutsRepo } from '../../../lib/email-opt-outs.repo';

const optOuts = new EmailOptOutsRepo();

const SUBSCRIBE_AGAIN_FIELD = 'subscribe_again';

const RATE_WINDOW_MS = 60 * 1000;
/** Links that cannot be read, per sender address. Tokens are unguessable, so many misses are someone probing. */
const UNREADABLE_LINKS_PER_IP = 30;
/**
 * Readable links, per sender address. The one-click request comes from the servers of the mail
 * provider and link scanners open every link of a delivered email, so one address stands for many
 * recipients, and a refused one-click request is not sent again: the person keeps getting email.
 * The same number as the newsletter image route, for the same reason.
 */
const READABLE_LINKS_PER_IP = 1200;

type UnsubscribeLink = { kind: 'test' } | { kind: 'person'; payload: UnsubscribeTokenPayload } | { kind: 'unreadable' };

/**
 * Reads the link, then counts the request. The signature is checked before anything is counted, so
 * requests with links that cannot be read never use up the allowance of real ones. GET and POST
 * are counted apart: a scanner that opens links must not stop the unsubscribe requests.
 */
function readLink(token: string, method: 'get' | 'post', ip: string): UnsubscribeLink {
  const payload = token === TEST_UNSUBSCRIBE_TOKEN ? null : decodeUnsubscribeToken(token);
  if (token !== TEST_UNSUBSCRIBE_TOKEN && !payload) {
    checkRateLimit(`unsubscribe-unreadable:${method}:${ip}`, UNREADABLE_LINKS_PER_IP, RATE_WINDOW_MS);
    return { kind: 'unreadable' };
  }
  checkRateLimit(`unsubscribe:${method}:${ip}`, READABLE_LINKS_PER_IP, RATE_WINDOW_MS);
  return payload ? { kind: 'person', payload } : { kind: 'test' };
}

// The unsubscribe link of every newsletter and automation email: in the footer, and as RFC 8058
// one-click in the List-Unsubscribe header. The token authenticates the request: it names exactly
// one (tenant, person, email) and is HMAC-signed, so there is no session and no enumeration
// surface.
//
// Every link stops all newsletters and automation emails of the organization, from every campaign,
// including campaigns created later (owner decision 2026-12-24; newsletter links used to stop one
// campaign). See EmailOptOutsRepo for what is stored and how the person can subscribe again.

const NOT_VALID_PAGE = renderPublicMessage({
  heading: 'This link is not valid',
  paragraphs: [
    'We couldn’t read this unsubscribe link, so nothing was changed. Open the link in the email again, or copy all of it.',
  ],
});

/** Shown for a failure that says nothing about the link. The button opens the same link again. */
function tryAgainPage(actionPath: string, message: string): string {
  return renderPublicMessage({
    heading: 'Something went wrong',
    outcome: 'failed',
    paragraphs: [`We couldn’t confirm that you are unsubscribed. ${message}`],
    extra: publicButtonForm({ method: 'GET', action: actionPath, buttons: [{ label: 'Try again' }] }),
  });
}

// GET is safe/idempotent: it must NOT unsubscribe (mail scanners and link prefetchers — Outlook
// SafeLinks, antivirus — issue GETs on links in email bodies, which would silently unsubscribe a
// recipient who never clicked). It renders a one-button form that POSTs back to the same token URL.
function confirmPromptPage(email: string, actionPath: string, orgName: string | null): string {
  return renderPublicMessage({
    heading: 'Unsubscribe',
    orgName,
    paragraphs: [
      html`Stop all newsletters and automated emails to <strong>${email}</strong> from
        ${orgName ?? 'this organization'}.`,
    ],
    extra: publicButtonForm({ method: 'POST', action: actionPath, buttons: [{ label: 'Unsubscribe' }] }),
  });
}

function unsubscribedPage(email: string, actionPath: string, orgName: string | null, offerAgain: boolean): string {
  return renderPublicMessage({
    heading: 'You are unsubscribed',
    outcome: 'done',
    orgName,
    paragraphs: [
      html`<strong>${email}</strong> will no longer receive newsletters or automated emails from
        ${orgName ?? 'this organization'}.`,
      offerAgain ? 'Was this a mistake? We can email you a link to subscribe again.' : null,
    ],
    extra: offerAgain
      ? publicButtonForm({
          method: 'POST',
          action: actionPath,
          buttons: [{ label: 'Subscribe again', name: SUBSCRIBE_AGAIN_FIELD, value: 'yes', second: true }],
        })
      : undefined,
  });
}

/** After "Subscribe again". The person is still unsubscribed on every one of these pages. */
function subscribeAgainPage(outcome: SubscribeAgainOutcome, email: string, orgName: string | null): string {
  const from = orgName ?? 'this organization';
  switch (outcome) {
    case 'sent':
      return renderPublicMessage({
        heading: 'Check your email',
        orgName,
        paragraphs: [
          html`We sent a link to <strong>${email}</strong>. Open it to get emails from ${from} again.`,
          'Until you open it, you stay unsubscribed.',
        ],
      });
    case 'daily_limit':
      return renderPublicMessage({
        heading: 'We already sent you a link',
        orgName,
        paragraphs: [
          html`Several links went to <strong>${email}</strong> today. Look in your spam folder, or try again tomorrow.`,
          'Until you open one, you stay unsubscribed.',
        ],
      });
    case 'not_possible':
      return renderPublicMessage({
        heading: 'You can’t subscribe again here',
        orgName,
        paragraphs: [`To get these emails again, contact ${from}.`],
      });
    default: {
      const _exhaustive: never = outcome;
      return _exhaustive;
    }
  }
}

function linkNotSentPage(actionPath: string, orgName: string | null): string {
  return renderPublicMessage({
    heading: 'We couldn’t send the link',
    outcome: 'failed',
    orgName,
    paragraphs: ['Something went wrong on our side. You are still unsubscribed.'],
    extra: publicButtonForm({
      method: 'POST',
      action: actionPath,
      buttons: [{ label: 'Try again', name: SUBSCRIBE_AGAIN_FIELD, value: 'yes' }],
    }),
  });
}

/** What the link in a test email opens. Not a failure: the sender is checking that the link works. */
function testLinkPage(): string {
  return renderPublicMessage({
    heading: 'This was a test email',
    paragraphs: [
      'The unsubscribe link works. In an email to a real recipient it stops all newsletters and automated emails to that person. Nobody was unsubscribed now.',
    ],
  });
}

/** The page after an unsubscribe must not fail because this could not be found out. */
async function offerSubscribeAgain(payload: UnsubscribeTokenPayload): Promise<boolean> {
  try {
    return await canSubscribeAgain(payload);
  } catch (err) {
    logger.warn({ err, tenantId: payload.tenantId }, 'Could not check whether a person can subscribe again');
    return false;
  }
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
    const link = readLink(request.params.token, 'get', request.ip);
    if (link.kind === 'test') return reply.code(200).type('text/html').send(testLinkPage());
    if (link.kind === 'unreadable') return reply.code(404).type('text/html').send(NOT_VALID_PAGE);
    const { payload } = link;
    bindRequestTenant(payload.tenantId);

    return reply
      .code(200)
      .type('text/html')
      .send(confirmPromptPage(payload.email, request.url, await publicOrgNameOrNull(payload.tenantId)));
  });

  fastify.post<{ Params: { token: string }; Body: Record<string, unknown> | null | undefined }>(
    '/:token',
    async (request, reply) => {
      const link = readLink(request.params.token, 'post', request.ip);
      if (link.kind === 'test') return reply.code(200).type('text/html').send(testLinkPage());
      if (link.kind === 'unreadable') return reply.code(404).type('text/html').send(NOT_VALID_PAGE);
      const { payload } = link;
      bindRequestTenant(payload.tenantId);

      // The button on the page after an unsubscribe. A one-click request of a mail program never sends it.
      if (request.body?.[SUBSCRIBE_AGAIN_FIELD] === 'yes') {
        const name = await publicOrgNameOrNull(payload.tenantId);
        const outcome = await sendSubscribeAgainLink(payload).catch((err: unknown) => {
          request.log.error({ err }, '[unsubscribe] Could not send a link to subscribe again');
          return null;
        });
        if (!outcome) return reply.code(500).type('text/html').send(linkNotSentPage(request.url, name));
        return reply
          .code(200)
          .type('text/html')
          .send(subscribeAgainPage(outcome, payload.email, name));
      }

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

      // Read after the write, never before it: the unsubscribe is the thing that must not fail, and
      // these only complete the page.
      const orgName = await publicOrgNameOrNull(tenantId);
      const offerAgain = await offerSubscribeAgain(payload);
      return reply
        .code(200)
        .type('text/html')
        .send(unsubscribedPage(email, request.url, orgName, offerAgain));
    },
  );

  done();
};

export default unsubscribeRoute;
