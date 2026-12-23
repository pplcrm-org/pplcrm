import {
  AddWorkflowObj,
  AddWorkflowWithStepsObj,
  SaveWorkflowStepsObj,
  UpdateWorkflowObj,
  UpdateWorkflowWithStepsObj,
  getAllOptions,
  idSchema,
  type UpdateWorkflowType,
} from '../../../../../../libs/common/src';
import { z } from 'zod';
import { authProcedure as baseAuthProcedure, router } from '../../../trpc';
import { WorkflowsController } from './controller';
import { createCrudRouter } from '../../lib/crud-router';
import { planFeatureGate } from '../../lib/plan-gate';

const workflows = new WorkflowsController();

// FEATURE_MATRIX plan gate: automations are Grassroots-and-up; mutations below are blocked on Free.
const authProcedure = baseAuthProcedure.use(planFeatureGate('automations'));

const crud = createCrudRouter(workflows, AddWorkflowObj, UpdateWorkflowObj, authProcedure);

/** The settings as the table stores them: the two jsonb columns as JSON text, absent fields left absent. */
function toStoredSettings<T extends UpdateWorkflowType>(workflow: T) {
  const { conditions, exit_conditions, ...rest } = workflow;
  return {
    ...rest,
    ...(conditions !== undefined && { conditions: conditions && JSON.stringify(conditions) }),
    ...(exit_conditions !== undefined && { exit_conditions: exit_conditions && JSON.stringify(exit_conditions) }),
  };
}

export const WorkflowsRouter = router({
  ...crud,

  // Spec §16 list (/automations) — enriched rows (recipe data + RUNS 30D + LAST RUN) and summary.
  list: authProcedure.query(({ ctx }) => workflows.getWorkflowsList(ctx.auth.tenant_id)),

  getSteps: authProcedure.input(idSchema).query(({ input, ctx }) => workflows.getSteps(ctx.auth.tenant_id, input)),

  // The editor's save: settings and steps in one transaction, so a refusal changes nothing.
  // `create`, `update` and `saveSteps` stay for browser tabs still running an older build.
  addWithSteps: authProcedure.input(AddWorkflowWithStepsObj).mutation(({ input, ctx }) =>
    workflows.addWithSteps(
      {
        ...toStoredSettings(input.workflow),
        status: input.workflow.status ?? 'draft',
        tenant_id: ctx.auth.tenant_id,
        createdby_id: ctx.auth.user_id,
        updatedby_id: ctx.auth.user_id,
      },
      input.steps,
      ctx.auth.user_id,
    ),
  ),

  updateWithSteps: authProcedure.input(UpdateWorkflowWithStepsObj).mutation(({ input, ctx }) =>
    workflows.updateWithSteps(
      {
        tenant_id: ctx.auth.tenant_id,
        id: input.workflowId,
        row: { ...toStoredSettings(input.workflow), updatedby_id: ctx.auth.user_id },
      },
      input.steps,
      ctx.auth.user_id,
      { confirmRemoveAll: input.confirm_remove_all === true },
    ),
  ),

  // An empty `steps` list on an automation that has steps is refused unless the request sets
  // `confirm_remove_all` (see WorkflowsController.saveSteps).
  saveSteps: authProcedure.input(SaveWorkflowStepsObj).mutation(async ({ input, ctx }) =>
    workflows.saveSteps(ctx.auth.tenant_id, input.workflowId, input.steps, ctx.auth.user_id, {
      confirmRemoveAll: input.confirm_remove_all === true,
    }),
  ),

  setStatus: authProcedure
    .input(z.object({ id: idSchema, status: z.enum(['active', 'paused']) }))
    .mutation(async ({ input, ctx }) =>
      workflows.setStatus(ctx.auth.tenant_id, input.id, input.status, ctx.auth.user_id),
    ),

  getRuns: authProcedure
    .input(z.object({ workflowId: idSchema, limit: z.number().int().positive().max(100).optional() }))
    .query(({ input, ctx }) => workflows.getRuns(ctx.auth.tenant_id, input.workflowId, input.limit)),

  getEnrollments: authProcedure
    .input(z.object({ workflowId: idSchema, options: getAllOptions.optional() }))
    .query(({ input, ctx }) => workflows.getEnrollments(ctx.auth.tenant_id, input.workflowId, input.options)),

  // The totals behind the editor's counts: getEnrollments answers one page of rows.
  getEnrollmentCounts: authProcedure
    .input(idSchema)
    .query(({ input, ctx }) => workflows.getEnrollmentCounts(ctx.auth.tenant_id, input)),

  enrollPerson: authProcedure
    .input(z.object({ workflowId: idSchema, personId: idSchema }))
    .mutation(async ({ input, ctx }) =>
      workflows.enrollPerson(ctx.auth.tenant_id, input.personId, input.workflowId, ctx.auth.user_id),
    ),

  cancelEnrollment: authProcedure
    .input(z.object({ enrollmentId: idSchema }))
    .mutation(async ({ input, ctx }) =>
      workflows.cancelEnrollment(ctx.auth.tenant_id, input.enrollmentId, ctx.auth.user_id),
    ),
});
