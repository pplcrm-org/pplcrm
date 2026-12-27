import { z } from 'zod';

import { AcceptStallReviewObj, AddStallLinkObj, idSchema } from '../../../../../../libs/common/src';
import { adminOrOwnerProcedure as baseAdminOrOwnerProcedure, authProcedure, router } from '../../../trpc';
import { planFeatureGate } from '../../lib/plan-gate';
import type { StallController } from './controller';

// Sign-up sheet mode needs both halves it is made of: forms (Grassroots) and the volunteer companion
// (Movement). The companion gate is the higher one, so it runs first and its message names the plan.
const companionsProcedure = authProcedure.use(planFeatureGate('companions')).use(planFeatureGate('forms'));
const adminOrOwnerProcedure = baseAdminOrOwnerProcedure
  .use(planFeatureGate('companions'))
  .use(planFeatureGate('forms'));

/**
 * Staff side of sign-up sheet mode. Reads are open to every signed-in user. Everyone but a Viewer may
 * make a link (a link lets nobody in: an admin approves every volunteer) and decide on waiting
 * entries; `authProcedure` itself refuses a Viewer's mutation. Turning a link off is for admins and
 * owners, as with a join link.
 *
 * A function, because the controller is built outside this module (`modules/stall.wiring.ts`).
 */
export const createStallLinksRouter = (controller: StallController) =>
  router({
    forForm: authProcedure
      .input(z.object({ form_id: z.string().uuid() }))
      .query(({ ctx, input }) => controller.list(ctx.auth, input.form_id)),
    create: companionsProcedure.input(AddStallLinkObj).mutation(({ ctx, input }) => controller.create(ctx.auth, input)),
    revoke: adminOrOwnerProcedure
      .input(z.object({ id: idSchema }))
      .mutation(({ ctx, input }) => controller.revoke(ctx.auth, input.id)),
    reviewList: authProcedure
      .input(z.object({ form_id: z.string().uuid() }))
      .query(({ ctx, input }) => controller.reviewList(ctx.auth, input.form_id)),
    acceptReview: companionsProcedure
      .input(AcceptStallReviewObj)
      .mutation(({ ctx, input }) => controller.acceptReview(ctx.auth, input)),
    discardReview: companionsProcedure
      .input(z.object({ id: idSchema }))
      .mutation(({ ctx, input }) => controller.discardReview(ctx.auth, input.id)),
    // How many entries this volunteer's tablets last said they hold, shown before their access is ended.
    waitingForVolunteer: authProcedure
      .input(z.object({ volunteer_id: idSchema }))
      .query(({ ctx, input }) => controller.waitingForVolunteer(ctx.auth, input.volunteer_id)),
  });
