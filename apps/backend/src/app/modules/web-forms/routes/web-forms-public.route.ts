import type { FastifyPluginCallback } from 'fastify';
import { TRPCError } from '@trpc/server';
import { getHTTPStatusCodeFromError } from '@trpc/server/http';
import { WebFormsController } from '../controller';
import { DonationsController } from '../../donations/controller';
import formBody from '@fastify/formbody';
import {
  publicOrgNameOrNull,
  publicPageUrl,
  publicWorkspaceCurrency,
  resolveTenantById,
  resolveTenantFromRequest,
  type PublicTenant,
} from '../../../lib/public-tenant';
import { previewTokenOf, samePreviewToken } from '../../../lib/preview-link';
import { renderPublicMessage } from '../../../lib/public-page-shell';
import { sendsContactMail } from '../../../lib/mail/transactional-send-guard';
import { readPaidAmount } from '../paid-amount-link';
import {
  renderDonationForm,
  renderDonationThanks,
  renderFormNotAvailable,
  renderSecurityCheck,
  renderSubmissionThanks,
  type DonationThanks,
} from './donation-page';
import { checkKeyedSubmissionRateLimit, tenantIdFromOptionalApiKey } from '../../../lib/validate-api-key';
import { env } from '../../../../env';
import { checkRateLimit } from '../../../lib/rate-limiter';
import { donationAmountLabel, safeRedirectUrl } from '../../../../../../../libs/common/src';
import { PublicPageClosedError } from '../../../lib/public-submission';
import { submissionErrorMessageOf } from '../../../lib/public-route-errors';
import { donationPageHelmetOptions } from '../../../plugins/security-headers';
import { DonationCheckError } from '../../../lib/turnstile';
import { DONATION_PAGE_SCRIPT } from './donation-page-script';
import { bindRequestTenant } from '../../../lib/tenant-context';

/** Per-IP ceiling on the read-only public pages (form config, donation page). Generous:
 *  a refresh or a slow page with several assets must never trip it. */
const PUBLIC_PAGE_MAX = 60;
const PUBLIC_PAGE_WINDOW_MS = 60 * 1000;
/** The mock-donation confirmation can WRITE, so it gets a tighter ceiling. */
const PUBLIC_WRITE_MAX = 10;
/**
 * Per-route body ceiling for a public form submission, well below the server-wide 1 MiB limit in
 * fastify.server.ts. The answer count and per-answer length are bounded again in the controller by
 * FormSubmissionPayloadObj; this stops an oversized body being buffered and parsed at all.
 */
const SUBMIT_BODY_LIMIT_BYTES = 64 * 1024;

const BAD_REQUEST = 400;
const NOT_FOUND = 404;
const TOO_MANY_REQUESTS = 429;

const webFormsController = new WebFormsController();
const donationsController = new DonationsController();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * HTTP status for an error thrown behind a public REST route. The controller layer throws
 * TRPCError (it also backs the tRPC router), whose string `code` carries no numeric status —
 * without the explicit mapping every BAD_REQUEST/TOO_MANY_REQUESTS surfaced as a 500 and the
 * visitor lost the actionable message. AppError `.status` and Fastify `.statusCode` still win.
 */
function httpStatusOf(err: unknown): number | undefined {
  if (isRecord(err) && typeof err['status'] === 'number') return err['status'];
  if (isRecord(err) && typeof err['statusCode'] === 'number') return err['statusCode'];
  if (err instanceof TRPCError) return getHTTPStatusCodeFromError(err);
  return undefined;
}

/** A refused or failed submission, or a form that is closed. */
function failurePage(heading: string, message: string, orgName: string | null): string {
  return renderPublicMessage({ heading, outcome: 'failed', orgName, paragraphs: [message] });
}

const THANKS_WITHOUT_DETAILS: DonationThanks = {
  orgName: null,
  amount: null,
  monthly: false,
  receiptByEmail: false,
  givingPageUrl: null,
};

type DonationForm = NonNullable<Awaited<ReturnType<WebFormsController['getDonationFormPublic']>>>;

/** What the thank-you page can say about this gift. Every part it cannot find out is left out. */
async function donationThanks(
  tenant: PublicTenant | null,
  form: DonationForm | null | undefined,
  link: { paid: string | undefined; sig: string | undefined },
): Promise<DonationThanks> {
  if (!tenant) return THANKS_WITHOUT_DETAILS;
  const cents = form ? readPaidAmount({ tenantSlug: tenant.slug, formSlug: form.slug, ...link }) : null;
  return {
    orgName: await publicOrgNameOrNull(tenant.id),
    amount: cents === null ? null : donationAmountLabel(cents, await publicWorkspaceCurrency(tenant.id)),
    monthly: form?.form_type === 'recurring_donation',
    receiptByEmail: await sendsContactMail(tenant.id),
    givingPageUrl: publicPageUrl(tenant.slug, '/g'),
  };
}

const webFormsPublicRoute: FastifyPluginCallback = (fastify, _, done) => {
  // Register form URL-encoded parser
  fastify.register(formBody);

  // These are per-tenant, transactional public pages (donation forms, submit
  // endpoints, success/error confirmations) — thin and not search content, so
  // keep them all out of search-engine indexes.
  fastify.addHook('onRequest', (_req, reply, hookDone) => {
    reply.header('X-Robots-Tag', 'noindex');
    hookDone();
  });

  fastify.get<{
    Querystring: {
      checkout_session_id?: string;
      is_mock?: string;
      person_id?: string;
      amount_cents?: string;
      /** Mock Mode only, a monthly gift: its amount and the made-up subscription it is recorded under. */
      monthly_amount_cents?: string;
      mock_sub_id?: string;
      province?: string;
      country?: string;
      tenant_id?: string;
      user_id?: string;
      form_mail_job_id?: string;
      /** Mock Mode only: the donation form that was paid for, to record the gift under. */
      form_id?: string;
      /** The donation form that was paid for, and `t` for its workspace. */
      form?: string;
      t?: string;
      /** The amount of the gift in cents, signed by `sig`. */
      paid?: string;
      sig?: string;
    };
  }>('/success', async (req, reply) => {
    // Unauthenticated and it can WRITE a donation row in mock mode, so it is throttled
    // harder than the read-only pages (finding M3).
    checkRateLimit(`public-donation-success:${req.ip}`, PUBLIC_WRITE_MAX, PUBLIC_PAGE_WINDOW_MS);
    const { checkout_session_id, is_mock, person_id, amount_cents, province, country, tenant_id, user_id } = req.query;
    const { form: formSlug, form_mail_job_id, form_id, monthly_amount_cents, mock_sub_id } = req.query;
    // Mock-donation confirmation is a local/dev convenience only. This endpoint is
    // unauthenticated and every parameter (tenant_id, person_id, amount) is
    // attacker-controlled, so it must NEVER record donations unless mock payments are EXPLICITLY
    // enabled (ALLOW_MOCK_PAYMENTS=true) — an unset NODE_ENV must not fail open (SECURITY-REVIEW 4.2).
    // Real payments are confirmed via the signed Stripe webhook / authenticated tRPC path.
    if (env.allowMockPayments && is_mock === 'true' && checkout_session_id && person_id && tenant_id) {
      try {
        bindRequestTenant(tenant_id);
        const { DonationsController } = await import('../../donations/controller');
        const donationsController = new DonationsController();
        if (monthly_amount_cents && mock_sub_id) {
          // A monthly gift is a pledge, not a gift: the address of its checkout carries these two.
          await donationsController.confirmMockPledge(
            tenant_id,
            user_id || '1',
            person_id,
            Number(monthly_amount_cents),
            mock_sub_id,
            province || '',
            country || '',
            form_mail_job_id,
            form_id,
          );
        } else {
          await donationsController.confirmMockDonation(
            tenant_id,
            user_id || '1',
            person_id,
            Number(amount_cents),
            checkout_session_id,
            province || '',
            country || '',
            form_mail_job_id,
            form_id,
          );
        }
      } catch (err) {
        fastify.log.error(err as Error, 'Failed to confirm mock donation on public success page:');
      }
    }
    // A failure from here on must not turn a finished payment into an error page, so the donor then
    // sees the page without what could not be read.
    let tenant: PublicTenant | null = null;
    let thanks: DonationThanks | null = null;
    try {
      tenant = await resolveTenantFromRequest(req);
      const form = tenant && formSlug ? await webFormsController.getDonationFormPublic(tenant.id, formSlug) : null;
      // Always the address saved on the form, never one from this link.
      const thankYouUrl = form ? safeRedirectUrl(form.redirect_url) : null;
      if (thankYouUrl) return reply.redirect(thankYouUrl);
      if (checkout_session_id) {
        thanks = await donationThanks(tenant, form, { paid: req.query.paid, sig: req.query.sig });
      }
    } catch (err) {
      fastify.log.error(err, 'Could not read the details for a thank-you page');
    }
    reply.type('text/html');
    if (checkout_session_id) return reply.send(renderDonationThanks(thanks ?? THANKS_WITHOUT_DETAILS));
    return reply.send(renderSubmissionThanks(tenant ? await publicOrgNameOrNull(tenant.id) : null));
  });

  // JSON config for the SPA public page (/f/:slug). The tenant is identified by its subdomain — from
  // the explicit `?t=` param (the SPA passes its own subdomain, robust across hosts) or the Host
  // header. Published forms return their render config; unpublished/archived slugs return a "closed"
  // status; unknown tenant/slug 404s.
  fastify.get<{ Params: { slug: string } }>('/f/:slug', async (req, reply) => {
    const { slug } = req.params;
    try {
      // Throttled like every sibling public surface (finding M3): this resolves a tenant
      // from the subdomain and then looks up the form, so it was an unauthenticated way to
      // make the backend do two DB queries per request. Generous enough that a refresh
      // never trips it.
      checkRateLimit(`public-form-config:${req.ip}`, PUBLIC_PAGE_MAX, PUBLIC_PAGE_WINDOW_MS);

      const tenant = await resolveTenantFromRequest(req);
      if (!tenant) {
        return reply.status(404).send({ error: 'We couldn’t find that form. It may have been deleted.' });
      }
      // A private preview link (`?preview=`) opens a draft: never stored by a cache, never listed.
      const previewToken = previewTokenOf(req.query);
      if (previewToken !== null) void reply.header('Cache-Control', 'no-store').header('X-Robots-Tag', 'noindex');
      const result = await webFormsController.getPublicFormBySlug(String(slug), tenant.id, previewToken);
      return reply.status(200).send(result);
    } catch (err) {
      const statusCode = httpStatusOf(err) ?? 404;
      return reply.status(statusCode).send({ error: 'We couldn’t find that form. It may have been deleted.' });
    }
  });

  fastify.get('/donation-page.js', async (_req, reply) => {
    reply.type('text/javascript; charset=utf-8').header('Cache-Control', 'public, max-age=300');
    return reply.send(DONATION_PAGE_SCRIPT);
  });

  // Server-rendered public donation page. Donation forms deliberately stay off the /f/:slug SPA
  // page (they carry the amount field + Stripe checkout); the lookup is tenant-scoped by slug like
  // every other public surface.
  fastify.get<{
    Params: { slug: string };
    /** `checkout_cancel` is set when the donor comes back from the payment page without paying. */
    Querystring: { checkout_cancel?: string; preview?: string };
  }>('/d/:slug', { helmet: donationPageHelmetOptions }, async (req, reply) => {
    const { slug } = req.params;
    let orgName: string | null = null;
    try {
      checkRateLimit(`public-donation-page:${req.ip}`, PUBLIC_PAGE_MAX, PUBLIC_PAGE_WINDOW_MS);

      const tenant = await resolveTenantFromRequest(req);
      if (tenant) orgName = await publicOrgNameOrNull(tenant.id);
      const form = tenant ? await webFormsController.getDonationFormPublic(tenant.id, String(slug)) : undefined;
      // A draft is shown only to a request that carries the word of its private preview link. The
      // page then takes no gifts; the submit route refuses a draft in any case.
      const previewToken = previewTokenOf(req.query);
      const preview =
        form?.status === 'draft' &&
        previewToken !== null &&
        !!form.preview_token &&
        samePreviewToken(previewToken, form.preview_token);
      if (previewToken !== null) void reply.header('Cache-Control', 'no-store').header('X-Robots-Tag', 'noindex');
      if (!tenant || !form || (form.status !== 'published' && !preview)) {
        reply.status(404).type('text/html');
        return reply.send(renderFormNotAvailable(orgName));
      }

      if (await webFormsController.isClosedToVisitors(form)) {
        reply.status(403).type('text/html');
        return reply.send(
          renderPublicMessage({
            heading: 'This donation page is closed',
            orgName,
            paragraphs: ['It isn’t taking new gifts.', orgName ? `To give in another way, contact ${orgName}.` : null],
          }),
        );
      }

      // Fail-closed residency gate: don't render a live donation form for an org that hasn't
      // confirmed its residency settings. Friendly copy, not the generic 404.
      if (!preview && !(await donationsController.mayAcceptDonations(tenant.id))) {
        reply.status(403).type('text/html');
        return reply.send(
          renderPublicMessage({
            heading: 'Online donations are not open',
            orgName,
            paragraphs: [
              `${orgName ?? 'This organization'} isn’t accepting online donations yet.`,
              'You were not charged. Try this page again later.',
            ],
          }),
        );
      }

      // Extract fields configuration, default to all fields if null/empty
      const fields: string[] = form.fields
        ? Array.isArray(form.fields)
          ? (form.fields as string[])
          : JSON.parse(String(form.fields))
        : ['first_name', 'last_name', 'email', 'mobile', 'notes'];

      reply.type('text/html');
      return reply.send(
        renderDonationForm({
          orgName,
          submitAction: `/api/forms/submit/${encodeURIComponent(String(slug))}?t=${encodeURIComponent(tenant.slug)}`,
          name: form.name,
          description: form.description || '',
          fields,
          monthly: form.form_type === 'recurring_donation',
          currency: await donationsController.getWorkspaceCurrency(tenant.id),
          countries: await donationsController.donorCountries(tenant.id),
          paymentCancelled: req.query.checkout_cancel === 'true',
          preview,
        }),
      );
    } catch (err) {
      // Never surface internal error detail to an unauthenticated visitor — log it, show generic
      // copy (SECURITY-REVIEW 5.2, consistent with the tRPC sanitization boundary).
      fastify.log.error(err, 'Failed to render public form');
      const statusCode = httpStatusOf(err) ?? 500;
      reply.status(statusCode).type('text/html');
      return reply.send(
        renderPublicMessage({
          heading: 'We couldn’t load this page',
          outcome: 'failed',
          orgName,
          paragraphs: [
            statusCode === TOO_MANY_REQUESTS
              ? 'This page was opened too many times in a short time. Wait a minute, then try again.'
              : 'Try again. You were not charged.',
          ],
          links: [{ label: 'Try again', href: req.url }],
        }),
      );
    }
  });

  // The body is deliberately typed `unknown`: it arrives from anyone on the internet, and the
  // shape is enforced at runtime by FormSubmissionPayloadObj inside the controller (field count,
  // key length, per-answer length). The old `Record<string, string>` generic was a compile-time
  // claim about untrusted input that nothing checked.
  //
  // `bodyLimit` overrides the server-wide 1 MiB ceiling for this route only. A form submission is
  // a few kilobytes; refusing anything larger at the socket keeps a flood of megabyte bodies from
  // being buffered and parsed before validation ever runs.
  fastify.post<{ Params: { slug: string }; Body: unknown }>(
    '/submit/:slug',
    // The policy of the donation page, because the answer can be the page with the bot check.
    { bodyLimit: SUBMIT_BODY_LIMIT_BYTES, helmet: donationPageHelmetOptions },
    async (req, reply) => {
      const { slug } = req.params;
      // req.ip is derived from X-Forwarded-For per the trusted-proxy config; never
      // read the raw header, which a client can spoof to defeat rate limiting.
      const clientIp = req.ip;
      const isJsonExpected =
        req.headers.accept?.includes('application/json') || req.headers['content-type'] === 'application/json';
      let tenant: PublicTenant | null = null;

      try {
        // Optional workspace API key (server-side "bring your own form" integrations): the key
        // identifies the tenant and swaps the anonymous per-IP limit for a per-tenant one.
        // Anonymous browser/embed submissions carry no key and take the subdomain/?t= path.
        const keyTenantId = await tenantIdFromOptionalApiKey(req);
        if (keyTenantId) checkKeyedSubmissionRateLimit(keyTenantId, 'forms');

        tenant = keyTenantId ? await resolveTenantById(keyTenantId) : await resolveTenantFromRequest(req);
        if (!tenant) {
          if (isJsonExpected) return reply.status(404).send({ error: 'Web form not found or inactive.' });
          reply.status(404).type('text/html');
          return reply.send(renderFormNotAvailable(null));
        }
        const result = await webFormsController.submitFormPublic(tenant, String(slug), req.body, clientIp, {
          skipIpRateLimit: keyTenantId != null,
          skipBotCheck: keyTenantId != null,
        });

        if (isJsonExpected) {
          // The SPA/JSON caller follows `redirect_url` (Stripe hosted checkout / plain form redirect).
          return reply.status(200).send({
            success: true,
            redirect_url: result.redirect_url ?? null,
          });
        }

        // Re-checked at the sink as well as at the source. A Location header carrying
        // `javascript:` is not executed by a browser, so this path is an open-redirect problem
        // rather than script execution — but sending a visitor from the workspace's own address to
        // an arbitrary one still has phishing value, and a stored value written before
        // redirectUrlSchema existed is never re-validated when it is read.
        //
        // Cross-origin redirects stay allowed: "send people to my own thank-you page" is the whole
        // point of the field, and confining it to this origin would remove the feature. What is
        // refused is the part with no legitimate use — a non-http(s) scheme, and a URL carrying
        // credentials, which makes a link read as a host it does not go to.
        const redirectTarget = safeRedirectUrl(result.redirect_url);
        if (redirectTarget) {
          return reply.redirect(redirectTarget);
        }

        return reply.redirect(`/api/forms/success?t=${encodeURIComponent(tenant.slug)}`);
      } catch (err) {
        const orgName = tenant && !isJsonExpected ? await publicOrgNameOrNull(tenant.id) : null;
        if (err instanceof DonationCheckError && !isJsonExpected) {
          reply.type('text/html');
          return reply.send(renderSecurityCheck(req.url, req.body, orgName));
        }
        fastify.log.error(err);
        const statusCode = httpStatusOf(err) ?? 500;
        // Client errors (4xx: validation, rate limit) carry user-actionable copy; anything 5xx is an
        // unexpected internal failure whose detail must not leak to the public (SECURITY-REVIEW 5.2).
        // Gate on the error's TYPE, not just its status: a framework error with a sub-500
        // statusCode is not client copy.
        const message = submissionErrorMessageOf(err, statusCode, {
          refused: 'Your response wasn’t submitted. Check your answers and try again.',
          unconfirmed: 'We couldn’t confirm your response. Check with the organizer before submitting it again.',
        });

        if (isJsonExpected) {
          return reply.status(statusCode).send({ error: message });
        }

        reply.status(statusCode).type('text/html');
        if (err instanceof PublicPageClosedError) return reply.send(failurePage(err.heading, err.detail, orgName));
        if (statusCode === NOT_FOUND) return reply.send(renderFormNotAvailable(orgName));
        return reply.send(
          statusCode === BAD_REQUEST
            ? failurePage(
                'We couldn’t send your form',
                `${message} To change your answers, go back in your browser.`,
                orgName,
              )
            : failurePage('Something went wrong', message, orgName),
        );
      }
    },
  );

  done();
};

export default webFormsPublicRoute;
