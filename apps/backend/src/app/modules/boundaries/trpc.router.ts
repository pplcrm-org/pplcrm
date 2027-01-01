import { z } from 'zod';

import { idSchema } from '../../../../../../libs/common/src';
import {
  AddBoundaryFeatureObj,
  AddDrawnBoundarySetObj,
  AddPublishedBoundarySetObj,
  BoundaryAreaColumnsInputObj,
  BoundaryHouseholdPinsInputObj,
  UpdateBoundaryFeatureObj,
  UploadBoundarySetObj,
} from '../../../../../../libs/common/src/lib/schemas/boundaries.schema';
import { adminOrOwnerProcedure, authProcedure, router } from '../../../trpc';
import { planFeatureGate } from '../../lib/plan-gate';
import { BoundariesController } from './controller';

const controller = new BoundariesController();

/**
 * Boundary sets.
 *
 * Reads are open to any signed-in member, because seeing which map a workspace uses is part of
 * reading a household. Every mutation is admin-or-owner: a boundary set is workspace-wide
 * configuration, and one redrawn ward changes which turf every door falls in.
 *
 * Adding, changing and matching maps needs the Movement plan or the Campaign add-on
 * (`GATED_FEATURES.boundaryMaps`), as address lookups do. Reading, checking and deleting stay open on every
 * plan, so a workspace that moved to a smaller plan can still see its maps and remove them. The matcher
 * applies the same rule to its background jobs and to saved addresses (`requiredSetIdsForTenant`).
 */
const mapProcedure = adminOrOwnerProcedure.use(planFeatureGate('boundaryMaps'));

function listSets() {
  return authProcedure.query(({ ctx }) => controller.listSets(ctx.auth));
}

/**
 * The workspace's boundary maps as grid columns. A read like `list`: it says which maps exist and
 * what they are called, which is less than the household list already tells the same caller.
 */
function listAreaColumns() {
  return authProcedure
    .input(BoundaryAreaColumnsInputObj.optional())
    .query(({ ctx, input }) => controller.listAreaColumns(ctx.auth, input?.campaignId ?? null));
}

function listFeatures() {
  return authProcedure
    .input(z.object({ setId: idSchema }))
    .query(({ ctx, input }) => controller.listFeatures(ctx.auth, input.setId));
}

/**
 * What the drawing map should draw for the rectangle it is showing: individual doors where there
 * are few enough, a density grid where there are too many, plus the workspace and in-view counts.
 *
 * The rectangle is optional because the first load happens before the browser has framed anything.
 * A read like the other two: any signed-in member may see where the workspace's doors are, and this
 * returns strictly less about each household than the households list already does.
 */
function householdPins() {
  return authProcedure
    .input(BoundaryHouseholdPinsInputObj.optional())
    .query(({ ctx, input }) => controller.listHouseholdPins(ctx.auth, input?.viewport ?? null));
}

function createDrawn() {
  return mapProcedure
    .input(AddDrawnBoundarySetObj)
    .mutation(({ ctx, input }) => controller.createDrawnSet(ctx.auth, input));
}

/**
 * Add a map from the published catalog — one slug in, one boundary set out.
 *
 * There is no matching read procedure. The catalog is a constant in `@common` that both the picker
 * and this controller import, so the browser filters it directly and the two sides cannot disagree
 * about which maps exist.
 */
function addPublished() {
  return mapProcedure
    .input(AddPublishedBoundarySetObj)
    .mutation(({ ctx, input }) => controller.addPublishedSet(ctx.auth, input));
}

function upload() {
  return mapProcedure.input(UploadBoundarySetObj).mutation(({ ctx, input }) => controller.uploadSet(ctx.auth, input));
}

function deleteSet() {
  return adminOrOwnerProcedure
    .input(z.object({ setId: idSchema }))
    .mutation(({ ctx, input }) => controller.deleteSet(ctx.auth, input.setId));
}

function addFeature() {
  return mapProcedure.input(AddBoundaryFeatureObj).mutation(({ ctx, input }) => controller.addFeature(ctx.auth, input));
}

function updateFeature() {
  return mapProcedure
    .input(z.object({ id: idSchema, data: UpdateBoundaryFeatureObj }))
    .mutation(({ ctx, input }) => controller.updateFeature(ctx.auth, input.id, input.data));
}

function deleteFeature() {
  return adminOrOwnerProcedure
    .input(z.object({ id: idSchema }))
    .mutation(({ ctx, input }) => controller.deleteFeature(ctx.auth, input.id));
}

/** Re-run the match. It calls no paid service and duplicates are coalesced. */
function rematch() {
  return mapProcedure
    .input(z.object({ setId: idSchema.nullable().optional() }))
    .mutation(({ ctx, input }) => controller.requestRematch(ctx.auth, input.setId ?? null));
}

/** How many households this map fails to place, and how many it places in two areas at once. */
function validate() {
  return authProcedure
    .input(z.object({ setId: idSchema }))
    .query(({ ctx, input }) => controller.validateSet(ctx.auth, input.setId));
}

export const BoundariesRouter = router({
  list: listSets(),
  areaColumns: listAreaColumns(),
  features: listFeatures(),
  householdPins: householdPins(),
  createDrawn: createDrawn(),
  addPublished: addPublished(),
  upload: upload(),
  deleteSet: deleteSet(),
  addFeature: addFeature(),
  updateFeature: updateFeature(),
  deleteFeature: deleteFeature(),
  rematch: rematch(),
  validate: validate(),
});
