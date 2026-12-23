import { z } from 'zod';
import { authProcedure, router } from '../../../trpc';
import { idSchema, AddConnectionObj } from '../../../../../../libs/common/src';
import { PersonConnectionsController } from './controller';

const ctrl = new PersonConnectionsController();
const withoutZeros = (id: string): string => id.replace(/^0+/, '');

export const PersonConnectionsRouter = router({
  getForPerson: authProcedure.input(idSchema).query(({ input, ctx }) => ctrl.getForPerson(input, ctx.auth)),

  countForPerson: authProcedure.input(idSchema).query(({ input, ctx }) => ctrl.countForPerson(input, ctx.auth)),

  add: authProcedure
    .input(
      z
        .object({ person_id: idSchema, data: AddConnectionObj })
        // Without zeros in front: '7' and '07' are the same record. Not BigInt: this also runs for a value
        // that idSchema has refused, and BigInt('abc') throws.
        .refine(({ person_id, data }) => withoutZeros(person_id) !== withoutZeros(data.to_person_id), {
          message: 'A person cannot be connected to themselves',
          path: ['data', 'to_person_id'],
        }),
    )
    .mutation(({ input, ctx }) => ctrl.addConnection(input.person_id, input.data, ctx.auth)),

  remove: authProcedure.input(idSchema).mutation(({ input, ctx }) => ctrl.removeConnection(input, ctx.auth)),
});
