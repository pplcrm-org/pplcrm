import { adminOrOwnerProcedure, authProcedure, router } from '../../../trpc';
import { GoogleOAuthService } from './google-oauth.service';
import { GoogleSyncService } from './google-sync.service';
import { BaseRepository } from '../../lib/base.repo';
import { env } from '../../../env';
import { z } from 'zod';
import { idSchema } from '@common';
import { sql } from 'kysely';
import { startOAuthState } from '../../lib/oauth-state';
import { getCallbackUrl } from './google-callback.route';
import { assertNotDemoMode } from '../../lib/demo-guard';
import { assertPlanFeature } from '../../lib/plan-gate';
import { BadRequestError } from '../../errors/app-errors';

let _oauthSvc: GoogleOAuthService | null = null;
let _syncSvc: GoogleSyncService | null = null;

/** Mailbox sync is optional per deployment (the env vars are optional by design). */
function isConfigured(): boolean {
  return !!env.googleClientId && !!env.googleClientSecret;
}

function getServices() {
  // Unlike MSAL, Google's client constructs fine with empty credentials — the
  // failure would surface later as a dead-end Google error page. Same guard,
  // same user-facing copy as the Microsoft router.
  if (!isConfigured()) {
    throw new BadRequestError('Google email sync is not configured on this server.');
  }
  if (!_oauthSvc || !_syncSvc) {
    const db = BaseRepository.dbInstance; // reuse the shared Kysely instance
    _oauthSvc = new GoogleOAuthService(db, {
      clientId: env.googleClientId ?? '',
      clientSecret: env.googleClientSecret ?? '',
      redirectUri: getCallbackUrl(),
    });
    _syncSvc = new GoogleSyncService(db, _oauthSvc);
  }
  return { oauthSvc: _oauthSvc, syncSvc: _syncSvc };
}

// Campaigns §15 — mailbox connections are per-campaign; the client supplies the
// active context (the same activeCampaignId() it passes everywhere).
const campaignInput = z.object({ campaignId: idSchema });
/** `pendingId` names the sign-in on screen, so a newer one is not confirmed unseen. */
const pendingInput = z.object({ campaignId: idSchema, pendingId: idSchema });

// Connecting, disconnecting and resetting a mailbox change it for everyone in its campaign, so only
// Admins and Owners may do it, like the rest of Workspace settings. Reading the status and fetching
// new mail are part of using the inbox: anyone may do those in a campaign they can open (`isAuthed`
// refuses any other `campaignId`).

function getAuthUrl() {
  return adminOrOwnerProcedure
    .input(z.object({ campaignId: idSchema, returnTo: z.string().optional() }))
    .query(async ({ ctx, input }) => {
      // Mailbox sync is configuration — locked during the demo test drive, and paid-only
      // (the shared inbox is Movement+; connecting is the entry point, so the query form
      // of the gate matters here even though planFeatureGate would only catch mutations).
      await assertNotDemoMode(BaseRepository.dbInstance, ctx.auth.tenant_id);
      await assertPlanFeature(BaseRepository.dbInstance, ctx.auth.tenant_id, 'inbox');
      const { oauthSvc } = getServices();
      // Sets the flow's nonce cookie on this response, so only this browser can complete the flow.
      const state = startOAuthState(ctx.res, 'google', getCallbackUrl(), {
        userId: ctx.auth.user_id,
        tenantId: ctx.auth.tenant_id,
        campaignId: input.campaignId,
        returnTo: input.returnTo,
      });
      const url = oauthSvc.getAuthUrl(state);
      return { url };
    });
}

function getConnectionStatus() {
  return authProcedure.input(campaignInput).query(async ({ ctx, input }) => {
    // Unconfigured is a normal state (e.g. local dev): render the section calmly
    // instead of erroring on load.
    if (!isConfigured()) {
      return {
        configured: false,
        connected: false,
        googleEmail: null,
        syncedAt: null,
        lastSyncError: null,
        lastSyncErrorAt: null,
        needsReconnect: false,
        syncing: false,
        pending: null,
      };
    }
    const { oauthSvc } = getServices();
    const db = BaseRepository.dbInstance;
    const status = await oauthSvc.getConnectionStatus(ctx.auth.tenant_id, input.campaignId);

    const activeJob = await db
      .selectFrom('background_jobs')
      .select('id')
      .where('status', 'in', ['pending', 'processing'])
      .where('tenant_id', '=', ctx.auth.tenant_id)
      .where(sql`payload->>'type'`, '=', 'google_sync')
      .where(sql`payload->>'campaignId'`, '=', input.campaignId)
      .executeTakeFirst();

    return {
      configured: true,
      ...status,
      syncing: !!activeJob,
      // Only for the person who signed in: the address may be their personal one.
      pending: await oauthSvc.getPending(ctx.auth.tenant_id, input.campaignId, ctx.auth.user_id),
    };
  });
}

/** The person saw the address they signed in to and lets the team read that mailbox. */
function confirmConnection() {
  return adminOrOwnerProcedure.input(pendingInput).mutation(async ({ ctx, input }) => {
    await assertPlanFeature(BaseRepository.dbInstance, ctx.auth.tenant_id, 'inbox');
    const { oauthSvc } = getServices();
    await oauthSvc.confirmPending(ctx.auth.tenant_id, input.campaignId, ctx.auth.user_id, input.pendingId);
    return { success: true };
  });
}

/** Not plan-gated, like `disconnect`: it takes a credential out of service. */
function cancelConnection() {
  return adminOrOwnerProcedure.input(pendingInput).mutation(async ({ ctx, input }) => {
    const { oauthSvc } = getServices();
    await oauthSvc.cancelPending(ctx.auth.tenant_id, input.campaignId, ctx.auth.user_id, input.pendingId);
    return { success: true };
  });
}

function syncNow() {
  return authProcedure.input(campaignInput).mutation(async ({ ctx, input }) => {
    const db = BaseRepository.dbInstance;
    await assertPlanFeature(db, ctx.auth.tenant_id, 'inbox');

    const existing = await db
      .selectFrom('background_jobs')
      .select('id')
      .where('status', 'in', ['pending', 'processing'])
      .where('tenant_id', '=', ctx.auth.tenant_id)
      .where(sql`payload->>'type'`, '=', 'google_sync')
      .where(sql`payload->>'campaignId'`, '=', input.campaignId)
      .executeTakeFirst();

    if (!existing) {
      await db
        .insertInto('background_jobs')
        .values({
          tenant_id: ctx.auth.tenant_id,
          queue: 'default',
          status: 'pending',
          payload: JSON.stringify({
            type: 'google_sync',
            tenantId: ctx.auth.tenant_id,
            campaignId: input.campaignId,
            requestedBy: ctx.auth.user_id,
          }),
          run_at: new Date(),
          max_attempts: 3,
        })
        .execute();
    }

    return { inserted: 0, queued: true };
  });
}

function disconnect() {
  return adminOrOwnerProcedure
    .input(
      z.object({
        campaignId: idSchema,
        removeLocalEmails: z.boolean().default(false),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { oauthSvc, syncSvc } = getServices();

      // Most of the mail is removed while the mailbox is still connected: if that fails, the user can
      // press Disconnect again.
      if (input.removeLocalEmails) {
        await syncSvc.removeAllLocalEmails(ctx.auth.tenant_id, input.campaignId);
      }

      await oauthSvc.disconnect(ctx.auth.tenant_id, input.campaignId);

      // A sync that was running may have stored more emails until the connection was deleted. It
      // stores none after that (MailboxSyncRun.holdConnection), so this second removal is complete.
      if (input.removeLocalEmails) {
        await syncSvc.removeAllLocalEmails(ctx.auth.tenant_id, input.campaignId);
      }
      return { success: true };
    });
}

function resetSync() {
  return adminOrOwnerProcedure.input(campaignInput).mutation(async ({ ctx, input }) => {
    await assertPlanFeature(BaseRepository.dbInstance, ctx.auth.tenant_id, 'inbox');
    const { oauthSvc } = getServices();
    await oauthSvc.resetDeltaLink(ctx.auth.tenant_id, input.campaignId);
    return { success: true };
  });
}
// `disconnect` and `getConnectionStatus` are deliberately NOT plan-gated: taking a credential
// out of service must never require an upgrade (same principle as revokeApiKey), and the
// settings page renders the status section on every plan.

export const GoogleSyncRouter = router({
  getAuthUrl: getAuthUrl(),
  getConnectionStatus: getConnectionStatus(),
  confirmConnection: confirmConnection(),
  cancelConnection: cancelConnection(),
  syncNow: syncNow(),
  disconnect: disconnect(),
  resetSync: resetSync(),
});
export type GoogleSyncRouterType = typeof GoogleSyncRouter;
