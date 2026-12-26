import type {
  ExportCsvInputType,
  ExportCsvResponseType,
  getAllOptionsType,
  IAuthKeyPayload,
} from '../../../../../libs/common/src';
import {
  getAllOptions,
  idSchema,
  exportCsvInput,
  exportCsvResponse,
  MAX_BULK_IDS,
} from '../../../../../libs/common/src';
import { z } from 'zod';
import { authProcedure } from '../../trpc';

/**
 * What the router needs of a `BaseController` subclass. The type parameters carry what that subclass
 * really answers through to the client, so `RouterOutputs['companies']['getById']` is a company.
 */
interface CrudController<TPage, TRecord, TAdded, TUpdated> {
  getAllWithCounts(tenant: string, options?: getAllOptionsType): Promise<TPage>;
  getOneById(input: { tenant_id: string; id: string }): Promise<TRecord>;
  add(row: Record<string, unknown>): Promise<TAdded>;
  update(input: { tenant_id: string; id: string; row: Record<string, unknown> }): Promise<TUpdated>;
  delete(tenant_id: string, id: string, userId?: string): Promise<boolean>;
  deleteManyAndLog(tenant_id: string, ids: string[], userId: string): Promise<boolean>;
  getCount(tenant_id: string): Promise<number>;
  exportCsv(input: ExportCsvInputType & { tenant_id: string }, auth?: IAuthKeyPayload): Promise<ExportCsvResponseType>;
}

export function createCrudRouter<
  TPage,
  TRecord,
  TAdded,
  TUpdated,
  TInsertSchema extends z.ZodTypeAny,
  TUpdateSchema extends z.ZodTypeAny,
>(
  controller: CrudController<TPage, TRecord, TAdded, TUpdated>,
  insertSchema: TInsertSchema,
  updateSchema: TUpdateSchema,
  // Plan-gated modules pass authProcedure.use(planFeatureGate(...)) so every CRUD mutation is
  // gated in one place; the gate middleware lets queries through untouched.
  procedure: typeof authProcedure = authProcedure,
) {
  return {
    getAll: procedure
      .input(getAllOptions)
      .query(({ input, ctx }) => controller.getAllWithCounts(ctx.auth.tenant_id, input)),
    getAllWithCounts: procedure
      .input(getAllOptions)
      .query(({ input, ctx }) => controller.getAllWithCounts(ctx.auth.tenant_id, input)),
    getById: procedure
      .input(idSchema)
      .query(({ input, ctx }) => controller.getOneById({ tenant_id: ctx.auth.tenant_id, id: input })),
    add: procedure.input(insertSchema).mutation(({ input, ctx }) =>
      controller.add({
        ...(input as Record<string, unknown>),
        tenant_id: ctx.auth.tenant_id,
        createdby_id: ctx.auth.user_id,
        updatedby_id: ctx.auth.user_id,
      }),
    ),
    create: procedure.input(insertSchema).mutation(({ input, ctx }) =>
      controller.add({
        ...(input as Record<string, unknown>),
        tenant_id: ctx.auth.tenant_id,
        createdby_id: ctx.auth.user_id,
        updatedby_id: ctx.auth.user_id,
      }),
    ),
    update: procedure.input(z.object({ id: idSchema, data: updateSchema })).mutation(({ input, ctx }) => {
      const { id, data } = input as unknown as { id: string; data: Record<string, unknown> };
      return controller.update({
        tenant_id: ctx.auth.tenant_id,
        id,
        row: { ...data, updatedby_id: ctx.auth.user_id },
      });
    }),
    delete: procedure
      .input(idSchema)
      .mutation(({ input, ctx }) => controller.delete(ctx.auth.tenant_id, input, ctx.auth.user_id)),
    deleteMany: procedure
      .input(
        z
          .array(idSchema)
          .min(1, 'At least one ID is required')
          .max(MAX_BULK_IDS, 'Too many items selected for one action'),
      )
      .mutation(({ input, ctx }) => controller.deleteManyAndLog(ctx.auth.tenant_id, input, ctx.auth.user_id)),
    count: procedure.query(({ ctx }) => controller.getCount(ctx.auth.tenant_id)),
    exportCsv: procedure
      .input(exportCsvInput)
      .output(exportCsvResponse)
      .mutation(({ input, ctx }) =>
        controller.exportCsv({ tenant_id: ctx.auth.tenant_id, ...(input ?? {}) }, ctx.auth),
      ),
  };
}
