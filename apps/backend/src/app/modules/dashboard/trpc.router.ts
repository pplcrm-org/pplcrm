import { z } from 'zod';
import { MAX_PAGE_SIZE, idSchema } from '../../../../../../libs/common/src';
import { authProcedure, router } from '../../../trpc';
import { DashboardController } from './controller';

const dashboard = new DashboardController();

/**
 * Page size for the two paginated dashboard panels. `limit` had a minimum but no maximum, which
 * is the same missing-ceiling defect as the list paging fields. (The panels build their candidate
 * list in memory before slicing it, so this bounds the response, not the underlying reads — those
 * are a separate, larger piece of work.)
 */
const dashboardPageInput = z.object({
  page: z.number().int().min(1),
  limit: z.number().int().min(1).max(MAX_PAGE_SIZE),
});

/** The campaign selected in the web app (§15). A user limited to one campaign may name only that one. */
const selectedCampaign = z.object({ campaignId: idSchema.optional() });

export const DashboardRouter = router({
  getStats: authProcedure
    .input(selectedCampaign.optional())
    .query(({ input, ctx }) => dashboard.getStats(ctx.auth, input?.campaignId)),

  // Poll target while a snapshot refresh is pending — a single-row read, so the 4-second poll
  // stops re-running every live dashboard query (REVIEW7 A8).
  getSnapshotStatus: authProcedure.query(({ ctx }) => dashboard.getSnapshotStatus(ctx.auth)),

  // Queue a statistics-snapshot refresh (coalesced server-side; the nightly sweep covers everyone
  // who never clicks it). A mutation because it enqueues a background job.
  refreshStats: authProcedure.mutation(({ ctx }) => dashboard.refreshStats(ctx.auth)),

  getBreachedEmails: authProcedure
    .input(dashboardPageInput.extend(selectedCampaign.shape))
    .query(({ input, ctx }) => dashboard.getBreachedEmails(ctx.auth, input)),

  getBreachedTasks: authProcedure
    .input(dashboardPageInput)
    .query(({ input, ctx }) => dashboard.getBreachedTasks(ctx.auth, input)),
});
