import formBody from '@fastify/formbody';
import type { FastifyPluginCallback } from 'fastify';

import { PUBLIC_FAILURE_MESSAGE, httpStatusOf, publicMessageOf } from '../../../lib/public-route-errors';
import { checkRateLimit } from '../../../lib/rate-limiter';
import { logger } from '../../../logger';
import { emitDomainEvent } from '../../../lib/domain-events';
import { decodeUnsubscribeToken, type UnsubscribeTokenPayload } from '../unsubscribe-token';
import { publicOrgName } from '../../../lib/public-tenant';
import { bindRequestTenant } from '../../../lib/tenant-context';
import { CampaignSubscriptionsRepo } from '../../campaigns/repositories/campaign-subscriptions.repo';

const subscriptions = new CampaignSubscriptionsRepo();
const db = subscriptions.db;

// One-click unsubscribe (RFC 8058) for both outbound paths: automation emails, and the
// List-Unsubscribe header on newsletters. The token authenticates the request: it names exactly
// one (tenant, person, email) and is HMAC-signed, so there is no session and no enumeration
// surface.
//
// Scope comes from the token, because the two paths honestly mean different things:
//   - newsletter (token carries campaignId) → stop that campaign only. This has to match what the
//     body's footer link does, since both appear in the same email: SendGrid's unsubscribe event
//     flips only the newsletter's campaign (see newsletters-webhook.route). Two controls in one
//     message that produce different outcomes would be a consent bug, not a UX wart.
//   - automation (no campaignId) → stop every campaign. An automation isn't campaign-scoped, so
//     the only honest reading is "stop all of this organization's email".
//
// Deliberately NOT an email_suppressions insert: suppressions record address health
// (bounces/complaints), not consent, and a suppression would also be irreversible by the
// person re-subscribing through a form.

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

interface OptOutPerson {
  id: string;
  email: string | null;
}

/**
 * Whose consent this link changes. Normally the person it names. Once that record has been merged into
 * another one it no longer exists, and the remaining record is found by the address the link was sent
 * to: otherwise the page would say "You're unsubscribed" while mail to that address went on.
 */
async function peopleForToken(payload: UnsubscribeTokenPayload): Promise<OptOutPerson[]> {
  const named = await db
    .selectFrom('persons')
    .select(['id', 'email'])
    .where('tenant_id', '=', payload.tenantId)
    .where('id', '=', payload.personId)
    .executeTakeFirst();
  if (named) return [{ id: String(named.id), email: named.email }];

  const email = payload.email.trim().toLowerCase();
  const sameAddress = await db
    .selectFrom('persons')
    .select(['id', 'email'])
    .where('tenant_id', '=', payload.tenantId)
    .where((eb) => eb.or([eb('email', '=', email), eb('email2', '=', email)]))
    .execute();
  return sameAddress.map((person) => ({ id: String(person.id), email: person.email }));
}

/**
 * Store the opt-out for these people and return the ids of those whose consent changed.
 *
 * Someone with no subscription row in the link's scope gets an 'unsubscribed' one. Relationship
 * automations may email a person who has no row, so without it their opt-out would leave no trace and
 * the next step would email them. One row, in the office campaign, is enough for an automation link:
 * the automation consent check looks at every campaign.
 */
async function recordOptOut(payload: UnsubscribeTokenPayload, people: OptOutPerson[]): Promise<Set<string>> {
  const { tenantId, campaignId } = payload;
  const personIds = people.map((person) => person.id);
  return db.transaction().execute(async (trx) => {
    const updated = await trx
      .updateTable('campaign_subscriptions')
      .set({ status: 'unsubscribed', unsubscribed_at: new Date() })
      .where('tenant_id', '=', tenantId)
      .where('person_id', 'in', personIds)
      .where('status', '!=', 'unsubscribed')
      .$if(Boolean(campaignId), (qb) => qb.where('campaign_id', '=', String(campaignId)))
      .returning('person_id')
      .execute();
    const changed = new Set(updated.map((row) => String(row.person_id)));

    const rows = await trx
      .selectFrom('campaign_subscriptions')
      .select('person_id')
      .where('tenant_id', '=', tenantId)
      .where('person_id', 'in', personIds)
      .$if(Boolean(campaignId), (qb) => qb.where('campaign_id', '=', String(campaignId)))
      .execute();
    const withRow = new Set(rows.map((row) => String(row.person_id)));
    const withoutRow = people.filter((person) => !withRow.has(person.id));
    if (withoutRow.length === 0) return changed;

    const tenant = await trx.selectFrom('tenants').select('admin_id').where('id', '=', tenantId).executeTakeFirst();
    const campaign = await trx
      .selectFrom('campaigns')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .$if(Boolean(campaignId), (qb) => qb.where('id', '=', String(campaignId)))
      .$if(!campaignId, (qb) => qb.where('kind', '=', 'office'))
      .executeTakeFirst();
    // Never report success for an opt-out that was not stored: the error page offers another try.
    // A plain Error: its text goes to the log, never to the page.
    if (!tenant?.admin_id || !campaign) {
      throw new Error('Cannot store an unsubscribe: the workspace has no admin or no campaign for it');
    }
    for (const person of withoutRow) {
      await subscriptions.setStatus(
        {
          tenant_id: tenantId,
          campaign_id: String(campaign.id),
          person_id: person.id,
          email: person.email ?? payload.email.trim().toLowerCase(),
          status: 'unsubscribed',
          consent_source: 'manual',
          user_id: String(tenant.admin_id),
        },
        trx,
      );
      changed.add(person.id);
    }
    return changed;
  });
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

    const payload = decodeUnsubscribeToken(request.params.token);
    if (!payload) {
      return reply
        .code(404)
        .type('text/html')
        .send(resultPage('Link not valid', 'This unsubscribe link is not valid.'));
    }
    bindRequestTenant(payload.tenantId);

    const people = await peopleForToken(payload);
    const unsubscribed = people.length > 0 ? await recordOptOut(payload, people) : new Set<string>();

    logger.info(
      { tenantId: payload.tenantId, personId: payload.personId, campaignId: payload.campaignId ?? null },
      payload.campaignId
        ? '[unsubscribe] Newsletter one-click unsubscribe processed (campaign-scoped)'
        : '[unsubscribe] Automation-email unsubscribe processed (all campaigns)',
    );

    // REVIEW4 T1-2: a row landing 'unsubscribed' fires the new_unsubscriber automations
    // (win-back/goodbye). Best-effort only — this route is public and the consent write above
    // must NEVER fail because enrollment failed. A repeat click changes nothing and fires nothing.
    for (const personId of unsubscribed) {
      try {
        await emitDomainEvent({
          type: 'person.subscription_changed',
          tenantId: payload.tenantId,
          personId,
          status: 'unsubscribed',
        });
      } catch (err) {
        logger.error(
          { err, tenantId: payload.tenantId, personId },
          '[unsubscribe] Could not trigger new_unsubscriber automations after unsubscribe',
        );
      }
    }

    // Resolved after the write, never before it: the unsubscribe is the thing that must not fail,
    // and this only decorates the confirmation.
    const orgName = await orgNameFor(payload.tenantId);

    return reply
      .code(200)
      .type('text/html')
      .send(
        resultPage(
          "You're unsubscribed",
          orgName
            ? `${payload.email} will no longer receive emails from ${orgName}.`
            : `${payload.email} will no longer receive emails from this organization.`,
          orgName,
        ),
      );
  });

  done();
};

export default unsubscribeRoute;
