import { SaveSiteObj } from '../../../../../../libs/common/src';
import { adminOrOwnerProcedure, router } from '../../../trpc';
import { planFeatureGate } from '../../lib/plan-gate';
import { SitesController } from './controller';

const sites = new SitesController();

// A site is built from forms, and is on the plans that have them. Reading has no plan gate, so that
// a workspace that moved to Free still sees what it made.
const editProcedure = adminOrOwnerProcedure.use(planFeatureGate('forms'));

export const SitesRouter = router({
  editor: adminOrOwnerProcedure.query(({ ctx }) => sites.getEditor(ctx.auth)),
  save: editProcedure.input(SaveSiteObj).mutation(({ input, ctx }) => sites.saveFromEditor(input, ctx.auth)),
  publish: editProcedure.mutation(({ ctx }) => sites.publish(ctx.auth)),
  unpublish: editProcedure.mutation(({ ctx }) => sites.unpublish(ctx.auth)),
  sharePreview: editProcedure.mutation(({ ctx }) => sites.sharePreview(ctx.auth)),
  // Turning the link off is never refused for the plan: a workspace that moved to Free can still close it.
  stopPreview: adminOrOwnerProcedure.mutation(({ ctx }) => sites.stopPreview(ctx.auth)),
});
