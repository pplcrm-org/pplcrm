import {
  ChangeWorkspaceAddressObj,
  ConnectCustomDomainObj,
  CheckWorkspaceAddressObj,
  MAX_DNS_LABEL_LENGTH,
  UpsertSettingsInputObj,
  emailSchema,
} from '../../../../../../libs/common/src';
import { z } from 'zod';

import { authProcedure, adminOrOwnerProcedure, publicProcedure, router } from '../../../trpc';
import { SettingsController } from './controller';
import { MAX_KEYS_PER_TENANT } from './repositories/workspace-api-keys.repo';

const settings = new SettingsController();

export const SettingsRouter = router({
  getSnapshot: authProcedure.query(({ ctx }) => settings.getSnapshot(ctx.auth)),
  upsert: adminOrOwnerProcedure
    .input(UpsertSettingsInputObj)
    .mutation(({ ctx, input }) => settings.upsert(ctx.auth, input.entries, input.reauth)),
  getPhoneVerificationStatus: authProcedure.query(({ ctx }) => settings.getPhoneVerificationStatus(ctx.auth)),
  requestPhoneVerification: adminOrOwnerProcedure
    .input(z.object({ phone: z.string().min(7).max(32) }))
    .mutation(({ ctx, input }) => settings.requestPhoneVerification(ctx.auth, input.phone)),
  confirmPhoneVerification: adminOrOwnerProcedure
    .input(z.object({ code: z.string().min(4).max(10) }))
    .mutation(({ ctx, input }) => settings.confirmPhoneVerification(ctx.auth, input.code)),
  requestEmailVerification: adminOrOwnerProcedure
    .input(z.object({ email: emailSchema }))
    .mutation(({ ctx, input }) => settings.requestEmailVerification(ctx.auth, input.email)),
  verifySenderEmail: publicProcedure
    .input(z.object({ token: z.string() }))
    .mutation(({ input }) => settings.verifySenderEmail(input.token)),
  addVerifiedDomain: adminOrOwnerProcedure
    .input(z.object({ domain: z.string().min(1), linkSubdomain: z.string().max(MAX_DNS_LABEL_LENGTH).optional() }))
    .mutation(({ ctx, input }) => settings.addVerifiedDomain(ctx.auth, input.domain, input.linkSubdomain)),
  setLinkSubdomain: adminOrOwnerProcedure
    .input(z.object({ domain: z.string().min(1), subdomain: z.string().min(1).max(MAX_DNS_LABEL_LENGTH) }))
    .mutation(({ ctx, input }) => settings.setLinkSubdomain(ctx.auth, input.domain, input.subdomain)),
  verifyVerifiedDomain: adminOrOwnerProcedure
    .input(z.object({ domain: z.string().min(1) }))
    .mutation(({ ctx, input }) => settings.verifyVerifiedDomain(ctx.auth, input.domain)),
  deleteVerifiedDomain: adminOrOwnerProcedure
    .input(z.object({ domain: z.string().min(1) }))
    .mutation(({ ctx, input }) => settings.deleteVerifiedDomain(ctx.auth, input.domain)),
  getWorkspaceAddress: authProcedure.query(({ ctx }) => settings.getWorkspaceAddress(ctx.auth)),
  checkWorkspaceAddress: adminOrOwnerProcedure
    .input(CheckWorkspaceAddressObj)
    .query(({ ctx, input }) => settings.checkWorkspaceAddress(ctx.auth, input.slug)),
  changeWorkspaceAddress: adminOrOwnerProcedure
    .input(ChangeWorkspaceAddressObj)
    .mutation(({ ctx, input }) => settings.changeWorkspaceAddress(ctx.auth, input.slug)),
  /** The Custom domain add-on and the workspace's own domain. Asks Cloudflare about a pending one. */
  getCustomDomain: adminOrOwnerProcedure.query(({ ctx }) => settings.getCustomDomain(ctx.auth)),
  connectCustomDomain: adminOrOwnerProcedure
    .input(ConnectCustomDomainObj)
    .mutation(({ ctx, input }) => settings.connectCustomDomain(ctx.auth, input.domain)),
  disconnectCustomDomain: adminOrOwnerProcedure.mutation(({ ctx }) => settings.disconnectCustomDomain(ctx.auth)),
  createApiKey: adminOrOwnerProcedure.mutation(({ ctx }) => settings.createApiKey(ctx.auth)),
  listApiKeys: authProcedure.query(({ ctx }) => settings.listApiKeys(ctx.auth)),
  revokeApiKey: adminOrOwnerProcedure
    .input(z.object({ slot: z.number().int().min(1).max(MAX_KEYS_PER_TENANT) }))
    .mutation(({ ctx, input }) => settings.revokeApiKey(ctx.auth, input.slot)),
});
