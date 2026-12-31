import { z } from 'zod';

import {
  AddCustomFieldObj,
  ReorderCustomFieldsObj,
  UpdateCustomFieldObj,
  idSchema,
} from '../../../../../../libs/common/src';
import { adminOrOwnerProcedure, authProcedure, router } from '../../../trpc';
import { CustomFieldsController } from './controller';

const customFields = new CustomFieldsController();
const byId = z.object({ id: idSchema });

export const CustomFieldsRouter = router({
  list: authProcedure.query(({ ctx }) => customFields.list(ctx.auth)),
  usesOf: adminOrOwnerProcedure.input(byId).query(({ input, ctx }) => customFields.usesOf(input.id, ctx.auth)),
  add: adminOrOwnerProcedure.input(AddCustomFieldObj).mutation(({ input, ctx }) => customFields.add(input, ctx.auth)),
  update: adminOrOwnerProcedure
    .input(UpdateCustomFieldObj)
    .mutation(({ input, ctx }) => customFields.update(input, ctx.auth)),
  reorder: adminOrOwnerProcedure
    .input(ReorderCustomFieldsObj)
    .mutation(({ input, ctx }) => customFields.reorder(input.ids, ctx.auth)),
  delete: adminOrOwnerProcedure.input(byId).mutation(({ input, ctx }) => customFields.delete(input.id, ctx.auth)),
});
