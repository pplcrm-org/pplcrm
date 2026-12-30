import { z } from 'zod';
import {
  adminOrOwnerProcedure as baseAdminOrOwnerProcedure,
  authProcedure as baseAuthProcedure,
  router,
} from '../../../trpc';
import { getAllOptions, idSchema } from '../../../../../../libs/common/src';
import {
  ConfirmMockDonationObj,
  ConfirmMockPledgeObj,
  RecordDonationObj,
  donationAmountCentsSchema,
  stripeConnectCountrySchema,
} from '../../../../../../libs/common/src/lib/schemas/donations.schema';
import { planFeatureGate } from '../../lib/plan-gate';
import { DonationsController } from './controller';
import { createDashboardLoginLink, disconnect, getConnectStatus, startOnboarding } from './stripe-connect';

const controller = new DonationsController();

// FEATURE_MATRIX plan gate: donations are Grassroots-and-up; mutations below are blocked on Free.
const authProcedure = baseAuthProcedure.use(planFeatureGate('donations'));

/**
 * Same plan gate, plus the admin-or-owner role gate every other settings mutation carries. Used by
 * the procedures reachable only from the admin-only donations settings page: the Stripe connection
 * (severing it stops every donation; the Express dashboard link exposes payouts and bank details)
 * and the contribution-limit windows, which are a legal setting.
 */
const adminAuthProcedure = baseAdminOrOwnerProcedure.use(planFeatureGate('donations'));

export const DonationsRouter = router({
  // ── One-time donations ──────────────────────────────────────────────────────

  /** Server-side page of the ledger for the donations grid — search, filters, sort, count. */
  getAll: authProcedure
    .input(getAllOptions)
    .query(({ ctx, input }) => controller.getAllWithCounts(ctx.auth.tenant_id, input)),

  /** Header-tile aggregates (totals, month deltas, thanked count, active pledges). */
  getLedgerSummary: authProcedure
    .input(z.object({ scope: z.enum(['all', 'one-time']) }).optional())
    .query(({ ctx, input }) => controller.getDonationsLedgerSummary(ctx.auth.tenant_id, input?.scope ?? 'all')),

  /** Gifts and money raised for each donation page. */
  getPageTotals: authProcedure.query(({ ctx }) => controller.getDonationPageTotals(ctx.auth.tenant_id)),

  /** Record an offline gift (Fig. 15 "Record donation" dialog) — cash, check, or bank transfer,
   * not run through the public Stripe checkout. */
  recordDonation: authProcedure
    .input(RecordDonationObj)
    .mutation(({ ctx, input }) =>
      controller.recordManualDonation(
        ctx.auth,
        input.personId,
        input.amountCents,
        input.method,
        input.campaign_id,
        input.address,
        input.gift_date,
      ),
    ),

  getPersonDonationHistory: authProcedure
    .input(z.string())
    .query(({ ctx, input }) => controller.getPersonDonationsList(ctx.auth.tenant_id, input)),

  /** What the people of one household or company gave together, for its page. */
  getGroupGiving: authProcedure
    .input(z.union([z.object({ household_id: idSchema }).strict(), z.object({ company_id: idSchema }).strict()]))
    .query(({ ctx, input }) => controller.getGroupGiving(ctx.auth.tenant_id, input)),

  /** One gift + receipt state, for the /donations/:id detail page. */
  getDonation: authProcedure
    .input(z.string())
    .query(({ ctx, input }) => controller.getDonationDetail(ctx.auth.tenant_id, input)),

  getDonationStats: authProcedure
    // Each campaign has its own limit (§15); omitted means the caller's campaign or the office.
    .input(z.object({ personId: idSchema, campaign_id: idSchema.optional() }))
    .query(({ ctx, input }) => controller.getDonationStats(ctx.auth.tenant_id, input.personId, input.campaign_id)),

  checkEligibility: authProcedure
    .input(
      z.object({
        personId: idSchema,
        amountCents: donationAmountCentsSchema,
        address: z.object({
          country: z.string().optional(),
          state: z.string().optional(),
        }),
        isRecurring: z.boolean().optional(),
        remainingMonths: z.number().optional(),
        // Each campaign has its own limit (§15); omitted means the caller's campaign or the office.
        campaign_id: idSchema.optional(),
      }),
    )
    .query(({ ctx, input }) =>
      controller.checkEligibility(ctx.auth.tenant_id, input.personId, input.amountCents, input.address, {
        isRecurring: input.isRecurring,
        remainingMonths: input.remainingMonths,
        campaignId: input.campaign_id,
      }),
    ),

  createCheckout: authProcedure
    .input(
      z.object({
        personId: idSchema,
        amountCents: donationAmountCentsSchema,
        address: z.object({
          country: z.string().optional(),
          state: z.string().optional(),
        }),
        campaign_id: idSchema.optional(),
      }),
    )
    .mutation(({ ctx, input }) =>
      controller.createCheckoutSession(
        ctx.auth,
        input.personId,
        input.amountCents,
        input.address,
        undefined,
        input.campaign_id,
      ),
    ),

  /** Country + residency-acknowledged flag + Connect readiness for the donation UI disclaimer. */
  getResidencyContext: authProcedure.query(({ ctx }) => controller.getResidencyContext(ctx.auth.tenant_id)),

  confirmDonation: authProcedure
    .input(z.object({ sessionId: z.string() }))
    .mutation(({ ctx, input }) => controller.confirmDonation(ctx.auth.tenant_id, ctx.auth.user_id, input.sessionId)),

  /** Local Mock Mode only — the controller refuses it wherever mock payments are not opted into. */
  confirmMockDonation: authProcedure
    .input(ConfirmMockDonationObj)
    .mutation(({ ctx, input }) =>
      controller.confirmMockDonation(
        ctx.auth.tenant_id,
        ctx.auth.user_id,
        input.personId,
        input.amountCents,
        input.sessionId,
        input.province,
        input.country,
      ),
    ),

  // ── Recurring pledges ───────────────────────────────────────────────────────

  createRecurringCheckout: authProcedure
    .input(
      z.object({
        personId: idSchema,
        monthlyAmountCents: donationAmountCentsSchema,
        address: z.object({
          country: z.string().optional(),
          state: z.string().optional(),
        }),
        campaign_id: idSchema.optional(),
      }),
    )
    .mutation(({ ctx, input }) =>
      controller.createRecurringCheckoutSession(
        ctx.auth,
        input.personId,
        input.monthlyAmountCents,
        input.address,
        undefined,
        input.campaign_id,
      ),
    ),

  /** Local Mock Mode only — the controller refuses it wherever mock payments are not opted into. */
  confirmMockPledge: authProcedure
    .input(ConfirmMockPledgeObj)
    .mutation(({ ctx, input }) =>
      controller.confirmMockPledge(
        ctx.auth.tenant_id,
        ctx.auth.user_id,
        input.personId,
        input.monthlyAmountCents,
        input.mockSubId,
        input.province,
        input.country,
      ),
    ),

  listPledges: authProcedure.query(({ ctx }) => controller.getTenantPledgesList(ctx.auth.tenant_id)),

  getPersonPledges: authProcedure
    .input(idSchema)
    .query(({ ctx, input }) => controller.getPersonPledges(ctx.auth.tenant_id, input)),

  cancelPledge: authProcedure
    .input(z.object({ pledgeId: idSchema }))
    .mutation(({ ctx, input }) => controller.cancelPledge(ctx.auth.tenant_id, input.pledgeId, ctx.auth.user_id)),

  // ── Donation periods ────────────────────────────────────────────────────────

  getDonationPeriods: authProcedure.query(({ ctx }) => controller.getDonationPeriods(ctx.auth.tenant_id)),

  createDonationPeriod: adminAuthProcedure
    .input(
      z.object({
        name: z.string().min(1),
        start_date: z.string(),
        end_date: z.string().nullable().optional(),
        limit_amount: z.number().int().positive(),
        // Campaigns §15 — contribution-limit windows are per campaign; defaults to the office.
        campaign_id: idSchema.optional(),
      }),
    )
    .mutation(({ ctx, input }) => controller.createDonationPeriod(ctx.auth.tenant_id, ctx.auth.user_id, input)),

  updateDonationPeriod: adminAuthProcedure
    .input(
      z.object({
        id: idSchema,
        name: z.string().min(1).optional(),
        start_date: z.string().optional(),
        end_date: z.string().nullable().optional(),
        limit_amount: z.number().int().positive().optional(),
        is_active: z.boolean().optional(),
      }),
    )
    .mutation(({ ctx, input }) => {
      const { id, ...payload } = input;
      return controller.updateDonationPeriod(ctx.auth.tenant_id, ctx.auth.user_id, id, payload);
    }),

  deleteDonationPeriod: adminAuthProcedure
    .input(z.object({ id: idSchema }))
    .mutation(({ ctx, input }) => controller.deleteDonationPeriod(ctx.auth.tenant_id, input.id)),

  // ── Stripe Connect (hosted onboarding; no tenant-held secrets) ────────────────

  getStripeConnectStatus: authProcedure.query(({ ctx }) => getConnectStatus(ctx.auth.tenant_id, ctx.auth.user_id)),

  startStripeOnboarding: adminAuthProcedure
    .input(z.object({ country: stripeConnectCountrySchema }))
    .mutation(({ ctx, input }) => startOnboarding(ctx.auth.tenant_id, ctx.auth.user_id, input.country)),

  createStripeLoginLink: adminAuthProcedure.mutation(({ ctx }) => createDashboardLoginLink(ctx.auth.tenant_id)),

  disconnectStripe: adminAuthProcedure.mutation(async ({ ctx }) => {
    await disconnect(ctx.auth.tenant_id);
    return { success: true };
  }),
});
