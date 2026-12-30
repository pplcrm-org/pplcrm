import { z } from 'zod';

import { env } from '../../../env';
import { authProcedure, router } from '../../../trpc';
import { NotFoundError } from '../../errors/app-errors';
import { redirectWithAnswer } from './ai-connector.route';
import { connectionStore, type AuthorizationRequest } from './connection-store';

const requestIdSchema = z.string().regex(/^[0-9a-f]{64}$/, 'This connection link is not valid.');

function found(request: AuthorizationRequest | null): AuthorizationRequest {
  if (!env.aiConnectorEnabled || !request) {
    throw new NotFoundError('This request has expired. Start the connection again from your AI app.');
  }
  return request;
}

/** The approval page: what is asking, and the person's answer. */
export const AiConnectorRouter = router({
  getRequest: authProcedure.input(requestIdSchema).query(({ input }) => {
    const request = found(connectionStore.getRequest(input));
    return { clientName: request.clientName, returnHost: new URL(request.redirectUri).host };
  }),

  /** The connection is for the signed-in caller. The app that asked cannot name anyone else. */
  approve: authProcedure.input(requestIdSchema).mutation(({ input, ctx }) => {
    const request = found(connectionStore.takeRequest(input));
    const code = connectionStore.issueCode(request, { tenantId: ctx.auth.tenant_id, userId: ctx.auth.user_id });
    return { redirectTo: redirectWithAnswer(request.redirectUri, { code }, request.state) };
  }),

  decline: authProcedure.input(requestIdSchema).mutation(({ input }) => {
    const request = found(connectionStore.takeRequest(input));
    return { redirectTo: redirectWithAnswer(request.redirectUri, { error: 'access_denied' }, request.state) };
  }),
});
