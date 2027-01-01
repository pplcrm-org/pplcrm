import { folderIdSchema, idSchema, MAX_BULK_IDS } from '../../../../../../libs/common/src';
import { MAX_SEARCH_LENGTH } from '../../../../../../libs/common/src/lib/schemas/core.schema';
import {
  inboxSearchSchema,
  inboxSortSchema,
  MAX_DRAFT_RECIPIENTS,
  movableFolderIdSchema,
  SaveDraftObj,
} from '../../../../../../libs/common/src/lib/schemas/emails.schema';
import { z } from 'zod';

import { authProcedure as baseAuthProcedure, router } from '../../../trpc';
import { inboxAccessGate } from '../../lib/plan-gate';
import { EmailsController } from './controller';

// Shared-inbox access requires Movement+ (demo mode exempt) — reads included, see
// `inboxAccessGate`. Every procedure in this router goes through the gate.
const authProcedure = baseAuthProcedure.use(inboxAccessGate());

function addComment() {
  return authProcedure
    .input(
      z.object({
        id: idSchema,
        // Accepted for backward compatibility but IGNORED: the comment author is
        // always the authenticated session user, never a client-supplied id.
        author_id: idSchema.optional(),
        comment: z.string().trim().min(1, 'Write a comment first').max(5000, 'Comment too long'),
      }),
    )
    .mutation(({ input, ctx }) =>
      emails.addComment(ctx.auth.tenant_id, input.id, ctx.auth.user_id, input.comment, ctx.auth.role),
    );
}

function assign() {
  return authProcedure
    .input(
      z.object({
        id: idSchema,
        user_id: idSchema.nullable(),
        // Accepted for backward compatibility but IGNORED: the name recorded in the activity log
        // is read from the assignee's user row, never taken from the client.
        assigned_to_name: z.string().max(200).optional(),
      }),
    )
    .mutation(({ input, ctx }) =>
      emails.assignEmail(ctx.auth.tenant_id, input.id, input.user_id, ctx.auth.user_id, undefined, ctx.auth.role),
    );
}

/** The emails one action is applied to together. */
const bulkIdsSchema = z
  .array(idSchema)
  .min(1, 'At least one ID is required')
  .max(MAX_BULK_IDS, 'Too many items selected for one action');

/** Answers with the ids that changed. */
function assignMany() {
  return authProcedure
    .input(z.object({ ids: bulkIdsSchema, user_id: idSchema.nullable() }))
    .mutation(({ input, ctx }) =>
      emails.assignMany(ctx.auth.tenant_id, input.ids, input.user_id, ctx.auth.user_id, ctx.auth.role),
    );
}

function deleteComment() {
  return authProcedure
    .input(z.object({ email_id: idSchema, comment_id: idSchema }))
    .mutation(({ input, ctx }) =>
      emails.deleteComment(ctx.auth.tenant_id, input.email_id, input.comment_id, ctx.auth.user_id, ctx.auth.role),
    );
}

function deleteDraft() {
  return authProcedure
    .input(z.object({ id: idSchema }))
    .mutation(({ input, ctx }) => emails.deleteDraft(ctx.auth.tenant_id, ctx.auth.user_id, input.id, ctx.auth.role));
}

/** An id alone only moves the email to Trash. */
const deleteEmailSchema = z.union([
  idSchema.transform((id) => ({ id, permanent: false })),
  z.object({ id: idSchema, permanent: z.boolean().default(false) }),
]);

function deleteEmail() {
  return authProcedure.input(deleteEmailSchema).mutation(({ input, ctx }) =>
    emails.deleteMany(ctx.auth.tenant_id, [input.id], ctx.auth.user_id, ctx.auth.role, {
      permanent: input.permanent,
    }),
  );
}

/** A list of ids alone only moves the emails to Trash. */
const deleteEmailsSchema = z.union([
  bulkIdsSchema.transform((ids) => ({ ids, permanent: false })),
  z.object({ ids: bulkIdsSchema, permanent: z.boolean().default(false) }),
]);

function deleteEmails() {
  return authProcedure.input(deleteEmailsSchema).mutation(({ input, ctx }) =>
    emails.deleteMany(ctx.auth.tenant_id, input.ids, ctx.auth.user_id, ctx.auth.role, {
      permanent: input.permanent,
    }),
  );
}

function getAllAttachments() {
  return authProcedure
    .input(z.object({ email_id: idSchema, options: z.object({ includeInline: z.boolean() }).optional() }))
    .query(({ input, ctx }) =>
      emails.getAllAttachments(ctx.auth.tenant_id, input.email_id, ctx.auth.user_id, ctx.auth.role, input.options),
    );
}

function getAttachmentsByEmailId() {
  return authProcedure
    .input(idSchema)
    .query(({ input, ctx }) =>
      emails.getAttachmentsByEmailId(ctx.auth.tenant_id, input, ctx.auth.user_id, ctx.auth.role),
    );
}

function getDraft() {
  return authProcedure
    .input(idSchema)
    .query(({ input, ctx }) => emails.getDraft(ctx.auth.tenant_id, ctx.auth.user_id, input, ctx.auth.role));
}

function getEmailBody() {
  return authProcedure
    .input(idSchema)
    .query(({ input, ctx }) => emails.getEmailBody(ctx.auth.tenant_id, input, ctx.auth.user_id, ctx.auth.role));
}

function getEmailHeader() {
  return authProcedure
    .input(idSchema)
    .query(({ input, ctx }) => emails.getEmailHeader(ctx.auth.tenant_id, input, ctx.auth.user_id, ctx.auth.role));
}

function getImageSenders() {
  return authProcedure.query(({ ctx }) => emails.getImageSenders(ctx.auth.tenant_id, ctx.auth.user_id));
}

function getEmailWithHeaders() {
  return authProcedure.input(idSchema).query(async ({ input, ctx }) => {
    const tenantId = ctx.auth.tenant_id;

    const [body, header] = await Promise.all([
      emails.getEmailBody(tenantId, input, ctx.auth.user_id, ctx.auth.role),
      emails.getEmailHeader(tenantId, input, ctx.auth.user_id, ctx.auth.role),
    ]);

    return { body, header };
  });
}

function getEmails() {
  return authProcedure
    .input(
      z.object({
        campaignId: idSchema,
        folderId: folderIdSchema,
        limit: z.number().int().min(1).max(100).optional(),
        offset: z.number().int().min(0).optional(),
        /** Order by date sent; omitted means newest first. */
        sort: inboxSortSchema.optional(),
        /** Keeps only the emails whose sender or subject contains this text. */
        search: inboxSearchSchema.optional(),
      }),
    )
    .query(({ input, ctx }) =>
      emails.getEmails(
        ctx.auth.user_id,
        ctx.auth.tenant_id,
        input.campaignId,
        input.folderId,
        input.limit,
        input.offset,
        input.sort,
        input.search,
      ),
    );
}

function countAssignedOpen() {
  return authProcedure
    .input(z.object({ campaignId: idSchema }))
    .query(({ input, ctx }) => emails.countAssignedOpen(ctx.auth.user_id, ctx.auth.tenant_id, input.campaignId));
}

/** To, Cc and Bcc each hold at most MAX_DRAFT_RECIPIENTS addresses. */
const MAX_CHECKED_RECIPIENTS = MAX_DRAFT_RECIPIENTS * 3;

/**
 * Which of a message's recipients are do-not-contact — the composer warns before sending.
 * Read-only, but a mutation so the address list travels in a POST body: up to 300 addresses do
 * not fit reliably in a GET query string. Viewers are refused as for any mutation; they cannot
 * send mail, so they never need it.
 */
function checkRecipients() {
  return authProcedure
    .input(
      z.object({
        campaignId: idSchema,
        addresses: z.array(z.string().trim().email().max(320)).max(MAX_CHECKED_RECIPIENTS),
      }),
    )
    .mutation(({ input, ctx }) => emails.checkRecipients(ctx.auth.tenant_id, input.addresses));
}

function suggestRecipients() {
  return authProcedure
    .input(z.object({ text: z.string().trim().min(2).max(MAX_SEARCH_LENGTH) }))
    .query(({ input, ctx }) => emails.suggestRecipients(ctx.auth.tenant_id, input.text));
}

function getFolders() {
  return authProcedure.query(({ ctx }) => emails.getFolders(ctx.auth.tenant_id));
}

function getFoldersWithCounts() {
  return authProcedure
    .input(z.object({ campaignId: idSchema }))
    .query(({ input, ctx }) => emails.getFoldersWithCounts(ctx.auth.user_id, ctx.auth.tenant_id, input.campaignId));
}

function hasAttachment() {
  return authProcedure
    .input(idSchema)
    .query(({ input, ctx }) => emails.hasAttachment(ctx.auth.tenant_id, input, ctx.auth.user_id, ctx.auth.role));
}

function hasAttachmentByEmailIds() {
  return authProcedure
    .input(z.array(idSchema).max(MAX_BULK_IDS, 'Too many items selected for one action'))
    .query(({ input, ctx }) =>
      emails.hasAttachmentByEmailIds(ctx.auth.tenant_id, input, ctx.auth.user_id, ctx.auth.role),
    );
}

function restoreFromTrash() {
  return authProcedure
    .input(z.array(idSchema).max(MAX_BULK_IDS, 'Too many items selected for one action'))
    .mutation(({ input, ctx }) => emails.restoreFromTrash(ctx.auth.tenant_id, input, ctx.auth.user_id, ctx.auth.role));
}

function moveToFolder() {
  return authProcedure
    .input(z.object({ id: idSchema, folderId: movableFolderIdSchema }))
    .mutation(({ input, ctx }) =>
      emails.moveToFolder(ctx.auth.tenant_id, input.id, input.folderId, ctx.auth.user_id, ctx.auth.role),
    );
}

/**
 * The composer saves through the REST route (`POST /api/emails/drafts`), because a JSON body here is
 * limited to 1 MiB. Kept for browser tabs opened before that route existed.
 */
function saveDraft() {
  return authProcedure.input(SaveDraftObj).mutation(({ input, ctx }) =>
    emails.saveDraft(ctx.auth.tenant_id, input.campaignId, ctx.auth.user_id, {
      id: input.id,
      to_list: input.to,
      cc_list: input.cc ?? [],
      bcc_list: input.bcc ?? [],
      subject: input.subject ?? undefined,
      body_html: input.html ?? undefined,
      answering: input.answering,
    }),
  );
}

function setAlwaysShowImages() {
  return authProcedure
    .input(z.object({ id: idSchema, show: z.boolean() }))
    .mutation(({ input, ctx }) =>
      emails.setAlwaysShowImages(ctx.auth.tenant_id, ctx.auth.user_id, ctx.auth.role, input.id, input.show),
    );
}

function setFavourite() {
  return authProcedure
    .input(z.object({ id: idSchema, favourite: z.boolean() }))
    .mutation(({ input, ctx }) =>
      emails.setFavourite(ctx.auth.tenant_id, input.id, input.favourite, ctx.auth.user_id, ctx.auth.role),
    );
}

function setStatus() {
  return authProcedure
    .input(z.object({ id: idSchema, status: z.enum(['open', 'closed']) }))
    .mutation(({ input, ctx }) => emails.setStatus(ctx.auth.tenant_id, input.id, input.status, ctx.auth.user_id));
}

/** Answers with the ids that changed. */
function setStatusMany() {
  return authProcedure
    .input(z.object({ ids: bulkIdsSchema, status: z.enum(['open', 'closed']) }))
    .mutation(({ input, ctx }) =>
      emails.setStatusMany(ctx.auth.tenant_id, input.ids, input.status, ctx.auth.user_id, ctx.auth.role),
    );
}

function getActivities() {
  return authProcedure
    .input(idSchema)
    .query(({ input, ctx }) => emails.getActivitiesForEmail(ctx.auth.tenant_id, input));
}

function setEmailReadStatus() {
  return authProcedure
    .input(z.object({ id: idSchema, isRead: z.boolean() }))
    .mutation(({ input, ctx }) =>
      emails.setEmailReadStatus(ctx.auth.tenant_id, ctx.auth.user_id, input.id, input.isRead),
    );
}

const emails = new EmailsController();

export const EmailsRouter = router({
  checkRecipients: checkRecipients(),
  suggestRecipients: suggestRecipients(),
  countAssignedOpen: countAssignedOpen(),
  getFolders: getFolders(),
  getFoldersWithCounts: getFoldersWithCounts(),
  getEmails: getEmails(),
  getEmailBody: getEmailBody(),
  getDraft: getDraft(),
  getEmailHeader: getEmailHeader(),
  getEmailWithHeaders: getEmailWithHeaders(),
  getImageSenders: getImageSenders(),
  getActivities: getActivities(),
  addComment: addComment(),
  deleteComment: deleteComment(),
  deleteDraft: deleteDraft(),
  delete: deleteEmail(),
  deleteMany: deleteEmails(),
  assign: assign(),
  assignMany: assignMany(),
  setAlwaysShowImages: setAlwaysShowImages(),
  setFavourite: setFavourite(),
  setStatus: setStatus(),
  setStatusMany: setStatusMany(),
  setEmailReadStatus: setEmailReadStatus(),
  saveDraft: saveDraft(),
  restoreFromTrash: restoreFromTrash(),
  moveToFolder: moveToFolder(),
  hasAttachment: hasAttachment(),
  getAllAttachments: getAllAttachments(),
  hasAttachmentByEmailIds: hasAttachmentByEmailIds(),
  getAttachmentsByEmailId: getAttachmentsByEmailId(),
});
