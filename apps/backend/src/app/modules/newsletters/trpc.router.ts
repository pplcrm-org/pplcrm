import {
  AddMarketingEmailObj,
  AddNewsletterTemplateObj,
  RunPreflightObj,
  UpdateMarketingEmailObj,
  UpdateNewsletterTemplateObj,
  WorkflowTestEmailObj,
  idSchema,
} from '../../../../../../libs/common/src';
import { z } from 'zod';

import { authProcedure, router } from '../../../trpc';
import { NewslettersController } from './controller';
import { NewsletterTemplatesController } from './templates.controller';
import { createCrudRouter } from '../../lib/crud-router';
import { planFeatureGate } from '../../lib/plan-gate';
import { NewsletterImagesService } from './services/newsletter-images.service';

const newsletters = new NewslettersController();
const templates = new NewsletterTemplatesController();
const images = new NewsletterImagesService();

const crud = createCrudRouter(newsletters, AddMarketingEmailObj, UpdateMarketingEmailObj);

const sendTestSchema = z.object({
  subject: z.string(),
  html: z.string(),
  text: z.string().optional(),
  to: z.email(),
  fromName: z.string().optional(),
  fromEmail: z.email().optional(),
});

const MAX_LINK_LENGTH = 2048;

export const NewslettersRouter = router({
  ...crud,

  // Replaces the shared update: the composer saves the draft every few seconds while someone types,
  // and those saves (`autosave`) are not written to the activity log. `loadedAt` is the `updated_at` the
  // page last read: when somebody else changed the draft since, the save is refused. `beforeSend` marks
  // the save that Send makes first; it is refused also when somebody else scheduled the newsletter.
  update: authProcedure
    .input(
      z.object({
        id: idSchema,
        data: UpdateMarketingEmailObj,
        autosave: z.boolean().optional(),
        loadedAt: z.date().optional(),
        beforeSend: z.boolean().optional(),
      }),
    )
    .mutation(({ input, ctx }) => {
      const data: Record<string, unknown> = input.data;
      return newsletters.update(
        { tenant_id: ctx.auth.tenant_id, id: input.id, row: { ...data, updatedby_id: ctx.auth.user_id } },
        { skipActivity: input.autosave === true, loadedAt: input.loadedAt, beforeSend: input.beforeSend },
      );
    }),

  getReport: authProcedure.input(idSchema).query(({ input, ctx }) => newsletters.getReport(ctx.auth.tenant_id, input)),

  /** Every bounced address, for the export. The report holds the first 500 only. */
  getBounces: authProcedure
    .input(idSchema)
    .query(({ input, ctx }) => newsletters.getBounces(ctx.auth.tenant_id, input)),

  createClickersList: authProcedure
    .input(idSchema)
    .mutation(({ input, ctx }) => newsletters.createClickersList(ctx.auth, input)),

  /** The same for one link of the newsletter. */
  createLinkClickersList: authProcedure
    .input(z.object({ id: idSchema, url: z.string().min(1).max(MAX_LINK_LENGTH) }))
    .mutation(({ input, ctx }) => newsletters.createClickersList(ctx.auth, input.id, input.url)),

  send: authProcedure
    .input(idSchema)
    .mutation(async ({ input, ctx }) => newsletters.sendNewsletter(ctx.auth.tenant_id, input, ctx.auth.user_id)),

  cancelSchedule: authProcedure
    .input(idSchema)
    .mutation(async ({ input, ctx }) => newsletters.cancelSchedule(ctx.auth.tenant_id, input, ctx.auth.user_id)),

  resendToNonOpeners: authProcedure
    .input(z.object({ id: idSchema, subject: z.string().min(1).max(200) }))
    .mutation(async ({ input, ctx }) =>
      newsletters.resendToNonOpeners(ctx.auth.tenant_id, input.id, input.subject, ctx.auth.user_id),
    ),

  /** A new draft with the same content, audience and sender. */
  duplicate: authProcedure
    .input(idSchema)
    .mutation(({ input, ctx }) => newsletters.duplicate(ctx.auth.tenant_id, input, ctx.auth.user_id)),

  /**
   * Make an uploaded file (already registered through files.registerFile) a newsletter image with a
   * permanent public address, for the editor's image block. `newsletterId` is informational and
   * absent for a draft that has not been saved yet or an automation step.
   */
  addImage: authProcedure
    .input(z.object({ fileId: idSchema, newsletterId: idSchema.nullish() }))
    .mutation(({ input, ctx }) => images.addImage(ctx.auth, input)),

  sendTest: authProcedure
    .input(sendTestSchema)
    .mutation(async ({ input, ctx }) => newsletters.sendTestEmail(ctx.auth, input)),

  // The email of one automation step. Always to the caller's own address, so the input has no recipient.
  sendAutomationTest: authProcedure
    .use(planFeatureGate('automations'))
    .input(WorkflowTestEmailObj)
    .mutation(({ input, ctx }) => newsletters.sendAutomationTestEmail(ctx.auth, input)),

  runPreflight: authProcedure
    .input(RunPreflightObj)
    .mutation(async ({ input, ctx }) => newsletters.runPreflight(ctx.auth.tenant_id, input)),

  sendQuota: authProcedure.query(({ ctx }) => newsletters.getSendQuota(ctx.auth.tenant_id)),

  /** User-saved templates — the wizard's "Save as template" / "Your templates" library. */
  templates: router({
    getAll: authProcedure.query(({ ctx }) => templates.listTemplates(ctx.auth.tenant_id)),

    add: authProcedure
      .input(AddNewsletterTemplateObj)
      .mutation(({ input, ctx }) => templates.addTemplate(ctx.auth, input)),

    rename: authProcedure
      .input(z.object({ id: idSchema, data: UpdateNewsletterTemplateObj }))
      .mutation(({ input, ctx }) => templates.renameTemplate(ctx.auth, input.id, input.data)),

    delete: authProcedure.input(idSchema).mutation(({ input, ctx }) => templates.deleteTemplate(ctx.auth, input)),
  }),
});
