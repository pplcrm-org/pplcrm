import { UpdateAuthUserInputObj, idSchema } from '../../../../../../libs/common/src';

import { authProcedure, router } from '../../../trpc';
import { AuthController } from '../auth/controller';

const controller = new AuthController();

function getUsers() {
  return authProcedure.query(({ ctx }) => controller.getUsersList(ctx.auth));
}

function getProfileById() {
  return authProcedure.input(idSchema).query(({ input, ctx }) => controller.getUserById(ctx.auth, input));
}

function updateUserProfile() {
  return authProcedure
    .input(UpdateAuthUserInputObj)
    .mutation(({ input, ctx }) => controller.updateUser(ctx.auth, input.id, input.data, input.reauth));
}

export const UsersRouter = router({
  getUsers: getUsers(),
  getProfileById: getProfileById(),
  updateUserProfile: updateUserProfile(),
});
