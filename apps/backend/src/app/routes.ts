import type { FastifyPluginCallback } from 'fastify';

import { env } from '../env';
import { healthRoutes } from './health-routes';
import aiConnectorRoute from './modules/ai-connector/ai-connector.route';
import emailsApiRoute from './modules/emails/routes/emails-api.route';
import msSyncCallbackRoute from './modules/ms-sync/ms-callback.route';
import googleSyncCallbackRoute from './modules/google-sync/google-callback.route';
import filesRoute from './modules/files/routes/files.route';
import exportsDownloadRoute from './modules/exports/routes/exports-download.route';
import importsDownloadRoute from './modules/imports/routes/imports-download.route';
import webFormsPublicRoute from './modules/web-forms/routes/web-forms-public.route';
import volunteerEventsPublicRoute from './modules/volunteer-events/routes/volunteer-events-public.route';
import eventsPublicRoute from './modules/events/routes/events-public.route';
import checkinPublicRoute from './modules/events/routes/checkin-public.route';
import billingWebhookRoute from './modules/billing/routes/billing-webhook.route';
import newslettersWebhookRoute from './modules/newsletters/routes/newsletters-webhook.route';
import unsubscribeRoute from './modules/newsletters/routes/unsubscribe.route';
import newsletterImagesPublicRoute from './modules/newsletters/routes/newsletter-images-public.route';
import tenantApprovalRoute from './modules/auth/routes/tenant-approval.route';
import postmarkWebhookRoute from './modules/mail/routes/postmark-webhook.route';
import donationsWebhookRoute from './modules/donations/routes/donations-webhook.route';
import zapierInboundRoute from './modules/zapier/zapier-inbound.route';
import canvassPublicRoute from './modules/canvassing/routes/canvass-public.route';
import companionPublicRoute from './modules/companion-access/routes/companion-public.route';
import { CompanionAccessController } from './modules/companion-access/controller';
import stallPublicRoute from './modules/stall/routes/stall-public.route';
import { stallController } from './modules/stall.wiring';
import donorPortalPublicRoute from './modules/donor-portal/routes/donor-portal-public.route';

export const routes: FastifyPluginCallback = (fastify, _opts, done) => {
  // --- Public REST routes (No Auth required) ---

  // Register public web forms submission REST routes
  fastify.register(webFormsPublicRoute, { prefix: '/api/forms' });

  // Register public volunteer events REST routes
  fastify.register(volunteerEventsPublicRoute, { prefix: '/api/events' });

  // Register public Canvass Companion REST routes (tokenised, no account — §13.4)
  fastify.register(canvassPublicRoute, { prefix: '/api/canvass' });

  // Register public RSVP event pages REST routes
  fastify.register(eventsPublicRoute, { prefix: '/api/event-pages' });

  // Companion access layer: verify + approve gate for both volunteer companions
  fastify.register(companionPublicRoute, { prefix: '/api/companion' });

  // Event check-in in the companion (/c/:code): one event's guest list for a door volunteer. The
  // events module serves it; the volunteer access layer says who is asking, and is handed over here
  // because neither module may import the other.
  const companionAccess = new CompanionAccessController();
  fastify.register(checkinPublicRoute, {
    prefix: '/api/checkin',
    resolveAccess: (code, sessionToken) => companionAccess.resolveEventCheckinAccess(code, sessionToken),
  });

  // Sign-up sheet mode of the companion: a tablet at a stall uploads form entries (device session).
  // The controller is handed over because the stall module may not import the modules it calls.
  fastify.register(stallPublicRoute, { prefix: '/api/stall', controller: stallController });

  // Donor self-service portal (/g/:token pages; the token is the credential)
  fastify.register(donorPortalPublicRoute, { prefix: '/api/donor-portal' });

  // Register Stripe billing webhook route
  fastify.register(billingWebhookRoute, { prefix: '/api/billing' });

  // Register Stripe donations webhook route
  fastify.register(donationsWebhookRoute, { prefix: '/api/donations' });

  // Register SendGrid newsletters event webhook route
  fastify.register(newslettersWebhookRoute, { prefix: '/api/newsletters' });

  // One-click unsubscribe for automation emails (signed token, no session)
  fastify.register(unsubscribeRoute, { prefix: '/api/unsubscribe' });

  // Images inside sent newsletters, loaded by recipients' mail programs (no sign-in, no expiry).
  // PERMANENT: this prefix is written into sent emails and must never change.
  fastify.register(newsletterImagesPublicRoute, { prefix: '/api/newsletter-images' });

  // Closed-beta gate: the ops approve/decline link mailed on every new signup
  fastify.register(tenantApprovalRoute, { prefix: '/api/tenant-approval' });

  // Register Postmark transactional bounce/spam-complaint webhook route
  fastify.register(postmarkWebhookRoute, { prefix: '/api/postmark' });

  // Register Zapier inbound action routes (API key auth handled inside route)
  fastify.register(zapierInboundRoute, { prefix: '/api/zapier' });

  // Microsoft OAuth2 callback (must be a REST route — browser is redirected here by Microsoft)
  fastify.register(msSyncCallbackRoute, { prefix: '/auth/ms' });

  // Google OAuth2 callback (must be a REST route — browser is redirected here by Google)
  fastify.register(googleSyncCallbackRoute, { prefix: '/auth/google' });

  // Register exports download REST route (auth handled inside route via query token)
  fastify.register(exportsDownloadRoute, { prefix: '/api/exports' });

  // Register imports download REST routes — retained source file + skipped-rows CSV (spec §17)
  fastify.register(importsDownloadRoute, { prefix: '/api/imports' });

  // Register email attachments REST routes (auth handled inside route via token/query token)
  fastify.register(emailsApiRoute, { prefix: '/api/emails' });

  // Register files download REST route (auth handled inside route via token/query token)
  fastify.register(filesRoute, { prefix: '/api/files' });

  // The AI connector and its OAuth endpoints (spike, off by default). OAuth fixes some of these paths,
  // so there is no prefix.
  if (env.aiConnectorEnabled) fastify.register(aiConnectorRoute);

  fastify.register(healthRoutes);

  done();
};
