import { z } from 'zod';
import { adminOrOwnerProcedure, router } from '../../../trpc';
import type { ZapierEventType } from '../../lib/jobs/job-payloads';
import { ZAPIER_EVENT_TYPES } from '../../lib/jobs/job-payloads';
import { ZapierService } from './zapier.service';

const zapierService = new ZapierService();

const eventTypeSchema = z.enum(ZAPIER_EVENT_TYPES);

export const ZapierRouter = router({
  // Zapier authenticates with the workspace API key (settings.generateApiKey / the API Keys
  // settings page) — there is no separate Zapier key. Only Admins and Owners can create that key, so
  // only they may manage webhooks here: a webhook sends every contact change in the workspace to its
  // URL, and anyone who knows the URL can post to it.
  getSubscriptions: adminOrOwnerProcedure.query(({ ctx }) => zapierService.getSubscriptions(ctx.auth.tenant_id)),

  subscribe: adminOrOwnerProcedure
    .input(
      z.object({
        event_type: eventTypeSchema,
        webhook_url: z.string().url('Must be a valid URL').max(2048),
      }),
    )
    .mutation(({ input, ctx }) =>
      zapierService.subscribe(ctx.auth.tenant_id, input.event_type as ZapierEventType, input.webhook_url),
    ),

  unsubscribe: adminOrOwnerProcedure
    .input(z.object({ event_type: eventTypeSchema }))
    .mutation(({ input, ctx }) => zapierService.unsubscribe(ctx.auth.tenant_id, input.event_type as ZapierEventType)),
});
