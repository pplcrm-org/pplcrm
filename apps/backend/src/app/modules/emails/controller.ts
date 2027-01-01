import { emailsAssignedEmail } from '../../lib/mail/messages/staff';
import { env } from '../../../env';
import { getAllEmailFolders } from '../../config/email-folders.config';
import { AppError, BadRequestError, ForbiddenError, InternalError, NotFoundError } from '../../errors/app-errors';
import { EmailAttachmentsRepo } from './repositories/email-attachments.repo';
import { EmailBodiesRepo } from './repositories/email-body.repo';
import { EmailCommentsRepo } from './repositories/email-comments.repo';
import { EmailDraftsRepo, answeringOfDraftMeta } from './repositories/email-drafts.repo';
import type { EmailAnswerLink } from '../../../../../../libs/common/src/lib/schemas/emails.schema';
import { EmailImageSendersRepo } from './repositories/email-image-senders.repo';
import { EmailRecipientsRepo } from './repositories/email-recipients.repo';
import { EmailRepo, type InboxSortOrder, type SenderStanding } from './repositories/email.repo';
import { BaseController } from '../../lib/base.controller';
import type { EmailStatus } from '../../../../../../libs/common/src/lib/emails';
import { ALL_FOLDERS } from '../../../../../../libs/common/src/lib/emails';
import { isPrivilegedRole } from '../../../../../../libs/common/src';
import type { Models, OperationDataType, TypeTenantId } from '../../../../../../libs/common/src/lib/kysely.models';
import type { Selectable, Transaction } from 'kysely';
import type { EmailDraftType } from '../../../../../../libs/common/src/lib/models';
import { NotificationsRepo } from '../notifications/repositories/notifications.repo';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { notificationEnabled } from '../../lib/profile-preferences';
import { UserActivityRepo, type UserActivityType } from '../../lib/user-activity.repo';
import { purgeUnreferencedFiles } from '../../lib/file-references';
import { sanitizeComposedHtml, sanitizeHtml } from '../../lib/mail/sanitize-util';
import { StorageService } from '../../lib/storage.service';
import { signedEmailAttachmentUrl } from '../../lib/signed-download';
import { logger } from '../../logger';
import { resolveCampaignPin } from '../../lib/campaign-pin';
import { pinnedCampaignId } from '../../lib/tenant-context';
import { linkInlineImages, signInlineImageUrls } from './services/inline-image-urls';
import {
  assertDraftInCampaign,
  assertMailInCampaign,
  assertManyMailInCampaign,
  campaignForAnswer,
} from './inbox-campaign-scope';

const MAX_SUGGESTED_RECIPIENTS = 20;

type NamedTag = { name: string; color: string | null };

/** The person an email came from, as its header shows them. */
type EmailSender = NonNullable<Awaited<ReturnType<EmailRepo['findPersonByEmailAddress']>>> & {
  tags: NamedTag[];
  issues: NamedTag[];
  standing: SenderStanding;
};

export class EmailsController extends BaseController<'emails', EmailRepo> {
  private attachmentsRepo = new EmailAttachmentsRepo();
  private bodiesRepo = new EmailBodiesRepo();
  private commentsRepo = new EmailCommentsRepo();
  private draftsRepo = new EmailDraftsRepo();
  private recipientsRepo = new EmailRecipientsRepo();
  private imageSendersRepo = new EmailImageSendersRepo();
  private activityRepo = new UserActivityRepo();
  private mailService = new TransactionalEmailService({ defaultAudience: 'contact' });
  private storageService = new StorageService();

  constructor() {
    super(new EmailRepo());
  }

  /**
   * Campaigns §15 — the single campaign an Editor/Viewer is pinned to. Admins and
   * owners are unrestricted (cross-campaign inbox access is intentional for them),
   * so this returns `null` for them. A non-admin's scope is their admin-assigned
   * `authusers.campaign_id`, or the office campaign when unassigned (mirrors the
   * `isAuthed` campaign guard in `apps/backend/src/trpc.ts`).
   */
  private async resolveCampaignScope(
    tenant_id: string,
    user_id: string,
    role: string | null | undefined,
  ): Promise<string | null> {
    if (role === 'admin' || role === 'owner') return null;
    const user = await this.getRepo().findUserCampaign(tenant_id, user_id);
    return resolveCampaignPin(this.getRepo().db, { tenant_id, role, campaign_id: user?.campaign_id });
  }

  /** Refuse an email or draft of another campaign. See {@link assertMailInCampaign}. */
  private async assertInboxCampaignScope(
    tenant_id: string,
    user_id: string,
    role: string | null | undefined,
    value: string,
  ): Promise<void> {
    const pin = await this.resolveCampaignScope(tenant_id, user_id, role);
    await assertMailInCampaign(this.getRepo().db, { tenant_id, pin, id: value });
  }

  /**
   * Batch variant of assertInboxCampaignScope for the multi-id email ops (delete, restore,
   * attachment flags). Acts on `emails` rows only — no draft fallback. One out-of-scope id
   * rejects the whole batch; ids that don't exist fall through to the op's own handling.
   */
  private async assertInboxCampaignScopeMany(
    tenant_id: string,
    user_id: string,
    role: string | null | undefined,
    email_ids: string[],
  ): Promise<void> {
    if (email_ids.length === 0) return;
    const pin = await this.resolveCampaignScope(tenant_id, user_id, role);
    await assertManyMailInCampaign(this.getRepo().db, { tenant_id, pin, ids: email_ids });
  }

  public async addComment(
    tenant_id: string,
    email_id: string,
    author_id: string,
    comment: string,
    author_role?: string | null,
  ) {
    if (!comment?.trim()) {
      throw new BadRequestError('Write a comment first.');
    }
    await this.assertInboxCampaignScope(tenant_id, author_id, author_role, email_id);
    try {
      // Comment + mention job in one transaction (the transactional-outbox rule): a rolled-back
      // comment must not leave a ghost notification, and a failed job insert must not report an
      // error for a comment that was already saved.
      const row = await this.commentsRepo.transaction().execute(async (trx) => {
        const created = await this.commentsRepo.add(
          {
            row: {
              tenant_id,
              email_id,
              author_id,
              comment,
              createdby_id: author_id,
              updatedby_id: author_id,
            },
          },
          trx,
        );
        if (!created) throw new InternalError('Failed to add comment');

        const email = await this.getRepo().findCampaignId(tenant_id, email_id, trx);

        // Queued, not detached — see tasks/comments.controller.ts for the same reasoning.
        await this.commentsRepo.insertBackgroundJob(
          {
            tenant_id,
            queue: 'default',
            status: 'pending',
            payload: JSON.stringify({
              type: 'process_mentions',
              tenant_id,
              commentText: comment,
              // The inbox opens a conversation from `?email=`; there is no /emails/:id route.
              commentLink: `${env.appUrl}/inbox?email=${email_id}`,
              authorId: author_id,
              campaignId: email?.campaign_id == null ? null : String(email.campaign_id),
            }),
            run_at: new Date(),
            max_attempts: 3,
          },
          trx,
        );

        return created;
      });

      this.logEmailActivity(tenant_id, author_id, 'update', [email_id], { action: 'comment', comment_id: row.id });
      return row;
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new InternalError('Failed to add comment', undefined, { cause: err });
    }
  }

  /**
   * Record one activity row per email, after the change has been committed. Best-effort, like the
   * other activity logging in this controller: a failed log is reported, never surfaced to the user.
   */
  private logEmailActivity(
    tenant_id: string,
    actor_id: string | undefined,
    activity: UserActivityType,
    email_ids: string[],
    metadata: Record<string, unknown>,
  ): void {
    if (!actor_id || email_ids.length === 0) return;
    const rows = email_ids.map(
      (entity_id) =>
        ({
          tenant_id,
          user_id: actor_id,
          activity,
          entity: 'email',
          entity_id,
          quantity: 0,
          metadata,
          createdby_id: actor_id,
          updatedby_id: actor_id,
        }) as OperationDataType<'user_activity', 'insert'>,
    );
    this.activityRepo
      .addManyChunked({ rows })
      .catch((e: unknown) => logger.error({ err: e }, `Failed to log email ${activity} activity`));
  }

  /**
   * Mail is assigned only to a current member who can open its campaign (Campaigns §15).
   * Returns the assignee's display name, read from their user row, for the activity log.
   */
  private async assertCanBeAssigned(tenant_id: string, user_id: string, email_ids: string[]): Promise<string> {
    const { db } = this.getRepo();
    const assignee = await this.getRepo().findActiveAssignee(tenant_id, user_id);
    if (!assignee) throw new BadRequestError('This person is no longer an active member of the workspace.');
    // A Viewer can open the email but cannot close it, comment on it or change it, so an assignment
    // would sit in their list with nothing they can do about it.
    if (assignee.role === 'viewer') {
      throw new BadRequestError('Viewers can read the inbox but cannot act on an email. Choose someone else.');
    }
    const name = [assignee.first_name, assignee.last_name]
      .map((part) => (part ?? '').trim())
      .filter((part) => part.length > 0)
      .join(' ');

    const pin = await resolveCampaignPin(db, { tenant_id, role: assignee.role, campaign_id: assignee.campaign_id });
    if (pin === null) return name;
    // A missing email is reported by the assignment itself.
    const campaignIds = await this.getRepo().findCampaignIds(tenant_id, email_ids);
    if (campaignIds.some((campaign_id) => campaign_id !== pin)) {
      throw new BadRequestError(
        email_ids.length === 1
          ? "This person can't open the campaign this email belongs to. Choose someone else."
          : "This person can't open the campaign some of these emails belong to. Choose someone else.",
      );
    }
    return name;
  }

  /**
   * `_client_name` is no longer used — the assignee's name is read from their user row. The slot is
   * kept so existing positional callers keep passing the actor's role in the right place.
   */
  public async assignEmail(
    tenant_id: string,
    id: string,
    user_id: string | null,
    actor_id?: string,
    _client_name?: string | null,
    actor_role?: string | null,
  ) {
    if (actor_id) {
      await this.assertInboxCampaignScope(tenant_id, actor_id, actor_role, id);
    }
    const assigned_to_name = user_id ? await this.assertCanBeAssigned(tenant_id, user_id, [id]) : '';
    try {
      const updated = await this.getRepo().assignEmail(tenant_id, id, user_id);

      if (!updated) throw new NotFoundError('We couldn’t find that email. It may have been deleted.');

      // --- Log activity ---
      if (actor_id) {
        const activityType = user_id ? 'assign' : 'unassign';
        const metadata: Record<string, unknown> = {};
        if (user_id) metadata['assigned_to_id'] = user_id;
        if (assigned_to_name) metadata['assigned_to_name'] = assigned_to_name;

        this.activityRepo
          .log({
            tenant_id,
            user_id: actor_id,
            activity: activityType,
            entity: 'email',
            entity_id: id,
            metadata,
          })
          .catch((e) => logger.error({ err: e }, 'Failed to log email assign activity'));
      }

      if (user_id) await this.notifyAssignee(tenant_id, user_id, [id], actor_id);

      return updated;
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new InternalError('Failed to assign email', undefined, { cause: err });
    }
  }

  /**
   * Gives several emails to one person, or to nobody. Returns the ids that changed: an email that
   * already had this owner is left as it is and not announced again. The new owner gets one notice
   * for the whole group.
   */
  public async assignMany(
    tenant_id: string,
    ids: string[],
    user_id: string | null,
    actor_id: string,
    actor_role?: string | null,
  ): Promise<string[]> {
    await this.assertInboxCampaignScopeMany(tenant_id, actor_id, actor_role, ids);
    const assigned_to_name = user_id ? await this.assertCanBeAssigned(tenant_id, user_id, ids) : '';
    try {
      const changed = await this.getRepo().assignMany(tenant_id, ids, user_id);
      this.logEmailActivity(
        tenant_id,
        actor_id,
        user_id ? 'assign' : 'unassign',
        changed,
        user_id ? { assigned_to_id: user_id, ...(assigned_to_name ? { assigned_to_name } : {}) } : {},
      );
      if (user_id) await this.notifyAssignee(tenant_id, user_id, changed, actor_id);
      return changed;
    } catch (err) {
      throw new InternalError('Failed to assign emails', undefined, { cause: err });
    }
  }

  /**
   * Tells the new owner of one or more emails, in the app and by email, each behind its own
   * preference. Assigning to yourself ("I'll take it") stays silent. Best-effort: the assignment
   * is already saved, so a failure here is logged and never reaches the user.
   */
  private async notifyAssignee(
    tenant_id: string,
    user_id: string,
    email_ids: string[],
    actor_id: string | undefined,
  ): Promise<void> {
    const [first, ...others] = email_ids;
    if (first === undefined || user_id === actor_id) return;
    try {
      const assignee = await this.getRepo().findUserContactAndPreferences(tenant_id, user_id);
      if (!assignee) return;
      const notice = others.length > 0 ? noticeOfMany(email_ids.length) : await this.noticeOfOne(tenant_id, first);
      if (!notice) return;

      if (notificationEnabled(assignee.profile_preferences, 'email_assigned_in_app')) {
        await new NotificationsRepo().pushNotification({
          tenant_id,
          user_id,
          title: notice.title,
          message: notice.message,
          type: 'email',
          link: notice.link,
        });
      }
      if (assignee.email && notificationEnabled(assignee.profile_preferences, 'email_assigned')) {
        const actor = actor_id ? await this.getRepo().findUserContactAndPreferences(tenant_id, actor_id) : null;
        await this.mailService.sendMail({
          to: assignee.email,
          notificationSettingsLink: true,
          // The assignee is one of this workspace's own users — staff mail by definition,
          // overriding the service's contact default. Classified explicitly so it is not
          // withheld in demo mode and does not draw down the contact hourly cap.
          audience: 'staff',
          ...emailsAssignedEmail({
            firstName: assignee.first_name,
            assignedBy: actor?.first_name ?? null,
            emailSubject: notice.emailSubject,
            count: email_ids.length,
            url: `${env.appUrl}${notice.link}`,
          }),
          tenant_id,
        });
      }
    } catch (err) {
      logger.error({ err }, 'Failed to notify assignee of email assignment');
    }
  }

  private async noticeOfOne(tenant_id: string, id: string): Promise<AssignmentNotice | null> {
    const email = (await this.getRepo().getOneBy('id', { tenant_id, value: id })) as
      Selectable<Models['emails']> | undefined;
    if (!email) return null;
    const subject = email.subject || '(No Subject)';
    return {
      title: 'Email Assigned',
      message: `You have been assigned the email: "${subject}"`,
      link: `/inbox?email=${id}`,
      emailSubject: subject,
    };
  }

  /**
   * The lower-cased addresses among `addresses` that are do-not-contact for email (see
   * {@link EmailRecipientsRepo.findDoNotContactAddresses}). People are a tenant-wide rolodex, so
   * the answer does not depend on the campaign; the router's campaign guard still refuses a
   * pinned user naming another campaign.
   */
  public async checkRecipients(tenant_id: string, addresses: string[]): Promise<{ doNotContact: string[] }> {
    const unique = [...new Set(addresses.map((a) => a.trim().toLowerCase()).filter((a) => a !== ''))];
    try {
      return { doNotContact: await this.recipientsRepo.findDoNotContactAddresses(tenant_id, unique) };
    } catch (err) {
      throw new InternalError('Failed to check recipients', undefined, { cause: err });
    }
  }

  /** People to offer while an address is typed in the compose window. */
  public async suggestRecipients(tenant_id: string, text: string): Promise<{ email: string; name: string }[]> {
    try {
      return await this.recipientsRepo.findPeopleStartingWith(tenant_id, text, MAX_SUGGESTED_RECIPIENTS);
    } catch (err) {
      throw new InternalError('Failed to suggest recipients', undefined, { cause: err });
    }
  }

  /** Sidebar Inbox badge: open Inbox conversations assigned to this user. */
  public async countAssignedOpen(user_id: string, tenant_id: string, campaign_id: string) {
    try {
      return await this.getRepo().countAssignedOpen(user_id, tenant_id, campaign_id);
    } catch (err) {
      throw new InternalError('Failed to count assigned open emails', undefined, { cause: err });
    }
  }

  public async getActivitiesForEmail(tenant_id: string, email_id: string) {
    await assertMailInCampaign(this.getRepo().db, { tenant_id, pin: pinnedCampaignId(), id: email_id });
    try {
      const res = await this.activityRepo.getForEntity(tenant_id, 'email', email_id);
      return res.rows;
    } catch (err) {
      throw new InternalError('Failed to fetch email activities', undefined, { cause: err });
    }
  }

  public override async delete(tenant_id: TypeTenantId<'emails'>, idToDelete: string) {
    return this.deleteMany(tenant_id, [idToDelete]);
  }

  public async deleteComment(
    tenant_id: string,
    _email_id: string,
    comment_id: string,
    user_id: string,
    role?: string | null,
  ) {
    try {
      // Scope by the comment's OWN email, not the client-supplied email_id — otherwise a pinned
      // user could pass an in-scope email_id alongside an out-of-scope comment_id.
      const comment = await this.commentsRepo.findEmailAndAuthorOfComment(tenant_id, comment_id);
      if (!comment) throw new NotFoundError('We couldn’t find that comment. It may have been deleted already.');
      await this.assertInboxCampaignScope(tenant_id, user_id, role, String(comment.email_id));
      // A comment is removed by the person who wrote it. Admins and owners may also remove one,
      // so an unwanted comment can be taken down after its author has left.
      if (String(comment.author_id) !== String(user_id) && !isPrivilegedRole(role)) {
        throw new ForbiddenError('You can only delete your own comments.');
      }
      const deleted = await this.commentsRepo.delete({ tenant_id, id: comment_id /*, email_id */ });
      if (!deleted) throw new NotFoundError('We couldn’t find that comment. It may have been deleted already.');
      return deleted;
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new InternalError('Failed to delete comment', undefined, { cause: err });
    }
  }

  public async deleteDraft(tenant_id: string, user_id: string, id: string, role?: string | null) {
    const pin = await this.resolveCampaignScope(tenant_id, user_id, role);
    await assertDraftInCampaign(this.getRepo().db, { tenant_id, pin, id });
    try {
      const deleted = await this.draftsRepo.deleteOwnDraft(tenant_id, user_id, id);
      if (!deleted) throw new NotFoundError('We couldn’t find that draft. It may have been deleted or sent.');
      return deleted;
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new InternalError('Failed to delete draft', undefined, { cause: err });
    }
  }

  /**
   * Moves emails to Trash. With `permanent`, the emails that are in Trash are deleted for good
   * instead; one that is no longer there, for example because a colleague restored it, only moves
   * back to Trash. Without it an email that is in Trash is left as it is, so a delete that is sent
   * twice can never remove an email the user was not asked about.
   */
  public override async deleteMany(
    tenant_id: TypeTenantId<'emails'>,
    idsToDelete: string[],
    user_id?: string,
    role?: string | null,
    opts?: { permanent?: boolean },
  ) {
    if (user_id) {
      await this.assertInboxCampaignScopeMany(tenant_id as string, user_id, role, idsToDelete);
    }
    const tenant = tenant_id as string;
    const repo = this.getRepo();

    // One transaction for the whole request. A failure part-way leaves every email where it was.
    const result = await repo.transaction().execute(async (trx) => {
      const emailsInTrash = await repo.getByIdsInFolder(tenant, idsToDelete, ALL_FOLDERS.TRASH, trx);
      const idsInTrash = emailsInTrash.map((e) => String(e.id));
      const idsNotInTrash = idsToDelete.filter((id) => !idsInTrash.includes(id));

      const trashedIds = await repo.moveToTrash(tenant, idsNotInTrash, trx);

      let deleted = false;
      let fileIds: string[] = [];
      let bodyKeys: string[] = [];
      if (opts?.permanent && idsInTrash.length > 0) {
        // Capture the attachment file and body blob references BEFORE the cascade removes the
        // email_attachments / email_bodies rows, so we can clean up storage afterwards.
        fileIds = await this.getAttachmentFileIds(tenant, idsInTrash, trx);
        bodyKeys = await this.getBodyStorageKeys(tenant, idsInTrash, trx);
        // The next sync of the mailbox must not bring them back.
        await repo.rememberDeletedMessages(tenant, idsInTrash, trx);
        deleted = await repo.deleteMany({ tenant_id, ids: idsInTrash }, trx);
      }
      return { trashedIds, deletedIds: deleted ? idsInTrash : [], fileIds, bodyKeys };
    });

    // Storage is not transactional, so blobs are purged only once the rows are gone for good.
    await this.purgeOrphanedFiles(tenant, result.fileIds);
    await this.purgeBodyBlobs(result.bodyKeys);

    this.logEmailActivity(tenant, user_id, 'delete', result.trashedIds, { folder_id: ALL_FOLDERS.TRASH });
    this.logEmailActivity(tenant, user_id, 'delete', result.deletedIds, { permanent: true });

    return result.trashedIds.length > 0 || result.deletedIds.length > 0;
  }

  /** Blob keys for the given emails' bodies, captured before the rows are deleted. */
  private async getBodyStorageKeys(
    tenant_id: string,
    emailIds: string[],
    trx?: Transaction<Models>,
  ): Promise<string[]> {
    if (emailIds.length === 0) return [];
    const rows = await this.bodiesRepo.findStorageKeysForEmails(tenant_id, emailIds, trx);
    return rows.map((r) => String(r.storage_key)).filter((k) => k !== 'null');
  }

  /**
   * Delete body blobs. Unlike attachment files these are not deduped — one blob belongs to exactly
   * one email — so deletion is unconditional. Best-effort, as with attachment blobs.
   */
  private async purgeBodyBlobs(storageKeys: string[]): Promise<void> {
    for (const key of storageKeys) {
      try {
        await this.storageService.delete(key);
      } catch (err) {
        logger.error({ err }, `Failed to delete email body blob ${key}`);
      }
    }
  }

  /** Distinct, non-null file_ids referenced by the given emails' attachments. */
  private async getAttachmentFileIds(
    tenant_id: string,
    emailIds: string[],
    trx?: Transaction<Models>,
  ): Promise<string[]> {
    if (emailIds.length === 0) return [];
    const rows = await this.attachmentsRepo.findDistinctFileIdsForEmails(tenant_id, emailIds, trx);
    return rows.map((r) => String(r.file_id)).filter((id) => id !== 'null');
  }

  /**
   * Delete file rows + storage blobs for files nothing points at any more.
   *
   * "Nothing" means every column in the schema that holds a files.id, plus the entity-ownership
   * tag — not just the email attachments this controller knows about. Attachment uploads are
   * sha256-deduped, so a row reached from an email can equally be somebody's avatar, a person
   * photo or a newsletter image; asking only about email attachments deleted those.
   */
  private async purgeOrphanedFiles(tenant_id: string, fileIds: string[]): Promise<void> {
    if (fileIds.length === 0) return;
    await purgeUnreferencedFiles(this.attachmentsRepo.db, this.storageService, tenant_id, fileIds);
  }

  public async getAllAttachments(
    tenant_id: string,
    email_id: string,
    user_id: string,
    role: string | null | undefined,
    options?: { includeInline: boolean },
  ) {
    await this.assertInboxCampaignScope(tenant_id, user_id, role, email_id);
    try {
      return await this.attachmentsRepo.getAllAttachments(tenant_id, email_id, options);
    } catch (err) {
      throw new InternalError('Failed to fetch attachments', undefined, { cause: err });
    }
  }

  public async getAttachmentsByEmailId(
    tenant_id: string,
    email_id: string,
    user_id: string,
    role: string | null | undefined,
  ) {
    await this.assertInboxCampaignScope(tenant_id, user_id, role, email_id);
    try {
      return await this.attachmentsRepo.getByEmailId(tenant_id, email_id);
    } catch (err) {
      throw new InternalError('Failed to fetch attachments for email', undefined, { cause: err });
    }
  }

  public async getDraft(
    tenant_id: string,
    user_id: string,
    value: string,
    role: string | null | undefined,
  ): Promise<EmailDraftType> {
    const pin = await this.resolveCampaignScope(tenant_id, user_id, role);
    await assertDraftInCampaign(this.getRepo().db, { tenant_id, pin, id: value });
    try {
      const draft = await this.draftsRepo.getOwnDraft(tenant_id, user_id, value);
      if (!draft) throw new NotFoundError('We couldn’t find that draft. It may have been deleted or sent.');
      return {
        id: draft.id,
        campaign_id: String(draft.campaign_id),
        to_list: jsonStringArray(draft.to_list),
        cc_list: jsonStringArray(draft.cc_list),
        bcc_list: jsonStringArray(draft.bcc_list),
        subject: draft.subject ?? undefined,
        body_html: draft.body_html ?? undefined,
        body_delta: draft.body_delta ?? undefined,
        answering: answeringOfDraftMeta(draft.meta),
        updated_at: draft.updated_at,
      };
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new InternalError('Failed to fetch draft', undefined, { cause: err });
    }
  }

  public async getEmailBody(tenant_id: string, value: string, user_id: string, role: string | null | undefined) {
    await this.assertInboxCampaignScope(tenant_id, user_id, role, value);
    try {
      const email = (await this.bodiesRepo.getOneBy('email_id', { tenant_id, value })) as
        Selectable<Models['email_bodies']> | undefined;
      if (email) {
        // The HTML may live in blob storage rather than on the row; getBodyHtml resolves either.
        const html = await sanitizeHtml(await this.bodiesRepo.getBodyHtml(tenant_id, value), {
          tenantId: tenant_id,
          from: 'request',
        });
        // Stored in Spam, a body keeps its own references to its pictures. Once the email has left
        // Spam they are linked here.
        const cids = html.includes('cid:') ? await this.attachmentsRepo.getShownContentIds(tenant_id, value) : [];
        return {
          ...email,
          body_html: signInlineImageUrls(linkInlineImages(html, { apiUrl: env.apiUrl, emailId: String(value), cids }), {
            apiUrl: env.apiUrl,
            emailId: String(value),
            tenantId: tenant_id,
          }),
        };
      }

      // No draft fallback: drafts are numbered apart from emails, so a draft with this id is a
      // different record. Drafts load through getDraft.
      throw new NotFoundError('We couldn’t load this email. It may have been deleted.');
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new InternalError('We couldn’t load this email. It may have been deleted.', undefined, { cause: err });
    }
  }

  /** The From addresses whose remote images this user always wants to see. */
  public async getImageSenders(tenant_id: string, user_id: string): Promise<string[]> {
    try {
      return await this.imageSendersRepo.listForUser(tenant_id, user_id);
    } catch (err) {
      throw new InternalError('Failed to fetch image preferences', undefined, { cause: err });
    }
  }

  /**
   * Remember, or forget, that this user always wants to see remote images from the sender of an email.
   *
   * The address comes from the stored email, never from the client. It is the From address as the
   * mailbox reported it. That address can be forged, and neither sync adapter stores the provider's
   * authentication result, so a forged message from a remembered address also loads its images.
   */
  public async setAlwaysShowImages(
    tenant_id: string,
    user_id: string,
    role: string | null | undefined,
    email_id: string,
    show: boolean,
  ): Promise<{ sender_email: string; show: boolean }> {
    await this.assertInboxCampaignScope(tenant_id, user_id, role, email_id);
    try {
      const email = await this.getRepo().findSenderAddress(tenant_id, email_id);
      if (!email) throw new NotFoundError('We couldn’t find that email. It may have been deleted.');

      const sender_email = (email.from_email ?? '').trim().toLowerCase();
      if (!sender_email) throw new BadRequestError('This email has no sender address.');

      if (show) await this.imageSendersRepo.allow(tenant_id, user_id, sender_email);
      else await this.imageSendersRepo.remove(tenant_id, user_id, sender_email);
      return { sender_email, show };
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new InternalError('Failed to save image preference', undefined, { cause: err });
    }
  }

  public async getEmailHeader(tenant_id: string, id: string, user_id: string, role: string | null | undefined) {
    await this.assertInboxCampaignScope(tenant_id, user_id, role, id);
    try {
      const [emailWithHeaders, comments, rawAttachments] = await Promise.all([
        this.getRepo().getEmailWithHeadersAndRecipients(tenant_id, id, user_id),
        this.commentsRepo.getForEmail(tenant_id, id),
        this.attachmentsRepo.getByEmailId(tenant_id, id),
      ]);
      // Attach a short-lived, email-scoped download URL so the client can link to
      // attachments without putting a session token in the URL (SECURITY-REVIEW.md 1.3).
      const attachments = (rawAttachments ?? []).map((a) => ({
        ...a,
        download_url: signedEmailAttachmentUrl(String(id), String(a.id), tenant_id),
      }));
      if (emailWithHeaders) {
        let person: EmailSender | null = null;
        if (emailWithHeaders.from_email) {
          const fromEmail = emailWithHeaders.from_email.trim().toLowerCase();
          const matchedPerson = await this.getRepo().findPersonByEmailAddress(tenant_id, fromEmail);

          if (matchedPerson) {
            const tagsAndIssues = await this.getRepo().findTagsOfPerson(tenant_id, matchedPerson.id);

            // The campaign whose inbox the email is in, which is the one the reader answers for.
            const standing = await this.getRepo().findStandingOfPerson(
              tenant_id,
              String(matchedPerson.id),
              String(emailWithHeaders.campaign_id),
            );

            person = {
              ...matchedPerson,
              standing,
              tags: tagsAndIssues.filter((t) => t.type === 'tag').map((t) => ({ name: t.name, color: t.color })),
              issues: tagsAndIssues.filter((t) => t.type === 'issue').map((t) => ({ name: t.name, color: t.color })),
            };
          }
        }
        return { email: emailWithHeaders, comments, attachments, person };
      }

      // No draft fallback, for the same reason as getEmailBody: drafts load through getDraft.
      throw new NotFoundError('We couldn’t find that email. It may have been deleted.');
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new InternalError('Failed to fetch email header', undefined, { cause: err });
    }
  }

  public async getEmails(
    user_id: string,
    tenant_id: string,
    campaign_id: string,
    folder_id: string,
    limit?: number,
    offset?: number,
    sort?: InboxSortOrder,
    search?: string,
  ) {
    try {
      if (folder_id === ALL_FOLDERS.DRAFTS) {
        const drafts = await this.draftsRepo.listByUser(tenant_id, campaign_id, user_id, limit, offset, search);
        return drafts.map((d) => ({
          id: d.id,
          folder_id,
          from_email: '',
          to_email: Array.isArray(d.to_list) ? d.to_list.join(', ') : '',
          subject: d.subject,
          preview: '',
          // Drafts are listed from `email_drafts`, which stores no body extract — so there is
          // no honest snippet to show rather than a fabricated one.
          preview_text: null,
          assigned_to: undefined,
          updated_at: d.updated_at,
          date_sent: d.updated_at,
          is_favourite: false,
          attachment_count: 0,
          has_attachment: false,
          status: 'open',
        }));
      }
      return await this.getRepo().getByFolderWithAttachmentFlag(
        user_id,
        tenant_id,
        campaign_id,
        folder_id,
        limit,
        offset,
        sort,
        search,
      );
    } catch (err) {
      throw new InternalError('Failed to fetch emails', undefined, { cause: err });
    }
  }

  public getFolders(_tenant_id: string) {
    // Return hardcoded folders configuration (same for all tenants)
    return Promise.resolve(getAllEmailFolders());
  }

  public async getFoldersWithCounts(user_id: string, tenant_id: string, campaign_id: string) {
    try {
      const [folders, emailCounts, draftCount] = await Promise.all([
        this.getFolders(tenant_id),
        this.getRepo().getEmailCountsByFolder(user_id, tenant_id, campaign_id),
        this.draftsRepo.countByUser(tenant_id, campaign_id, user_id),
      ]);

      return folders.map((folder) => ({
        ...folder,
        email_count: folder.id === ALL_FOLDERS.DRAFTS ? draftCount : emailCounts[folder.id] || 0,
      }));
    } catch (err) {
      throw new InternalError('Failed to fetch folder counts', undefined, { cause: err });
    }
  }

  public async hasAttachment(tenant_id: string, email_id: string, user_id: string, role?: string | null) {
    await this.assertInboxCampaignScope(tenant_id, user_id, role, email_id);
    try {
      return await this.attachmentsRepo.hasAttachment(tenant_id, email_id);
    } catch (err) {
      throw new InternalError('Failed to check attachment flag', undefined, { cause: err });
    }
  }

  public async hasAttachmentByEmailIds(tenant_id: string, email_ids: string[], user_id: string, role?: string | null) {
    if (!email_ids?.length) return Promise.resolve([]);
    await this.assertInboxCampaignScopeMany(tenant_id, user_id, role, email_ids);

    try {
      return this.attachmentsRepo.hasAttachmentByEmailIds(tenant_id, email_ids);
    } catch (err) {
      throw new InternalError('Failed to check attachment flags', undefined, { cause: err });
    }
  }

  public async restoreFromTrash(
    tenant_id: string,
    idsToRestore: string[],
    user_id?: string,
    role?: string | null,
  ): Promise<number> {
    if (user_id) await this.assertInboxCampaignScopeMany(tenant_id, user_id, role, idsToRestore);
    const restored = await this.getRepo().restoreFromTrash(tenant_id, idsToRestore);
    this.logEmailActivity(tenant_id, user_id, 'update', restored, { action: 'restore' });
    return restored.length;
  }

  public async moveToFolder(
    tenant_id: string,
    id: string,
    folder_id: string,
    actor_id?: string,
    actor_role?: string | null,
  ) {
    if (actor_id) {
      await this.assertInboxCampaignScope(tenant_id, actor_id, actor_role, id);
    }
    try {
      const isTrash = folder_id === ALL_FOLDERS.TRASH;
      // Trash moves record provenance (email_trash) so restore works; other moves clear it.
      const updated = await this.getRepo().moveToFolder(tenant_id, id, folder_id);

      if (!updated) throw new NotFoundError('We couldn’t find that email. It may have been deleted.');

      // --- Log activity ---
      if (actor_id) {
        this.activityRepo
          .log({
            tenant_id,
            user_id: actor_id,
            activity: isTrash ? 'delete' : 'update',
            entity: 'email',
            entity_id: id,
            metadata: { folder_id },
          })
          .catch((e) => logger.error({ err: e }, 'Failed to log email move activity'));
      }

      return updated;
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new InternalError('Failed to move email to folder', undefined, { cause: err });
    }
  }

  public async saveDraft(
    tenant_id: string,
    campaign_id: string,
    user_id: string,
    draft: {
      id?: string;
      to_list: string[];
      cc_list?: string[];
      bcc_list?: string[];
      subject?: string;
      body_html?: string;
      answering?: EmailAnswerLink | null;
    },
    /** The one campaign the caller may use, null for any. A REST route passes it: only tRPC records it. */
    pin: string | null = pinnedCampaignId(),
  ) {
    if (draft.id) await assertDraftInCampaign(this.getRepo().db, { tenant_id, pin, id: draft.id });
    // A new draft of an answer is filed with the email it answers. A stored draft keeps its campaign.
    const campaignId = draft.id
      ? campaign_id
      : await campaignForAnswer(this.getRepo().db, {
          tenant_id,
          pin,
          campaign_id,
          email_id: draft.answering?.emailId,
        });
    try {
      if (draft.body_html) {
        draft.body_html = await sanitizeComposedHtml(draft.body_html, { tenantId: tenant_id, from: 'request' });
      }
      const saved = await this.draftsRepo.saveDraft(tenant_id, campaignId, user_id, draft);
      // An update that matched nothing: the draft was deleted, or it is someone else's.
      if (!saved && draft.id) throw new NotFoundError('We couldn’t find that draft. It may have been deleted or sent.');
      if (!saved) throw new InternalError('Failed to save draft');
      return saved;
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new InternalError('Failed to save draft', undefined, { cause: err });
    }
  }

  public async setFavourite(tenant_id: string, id: string, favourite: boolean, user_id?: string, role?: string | null) {
    if (user_id) {
      await this.assertInboxCampaignScope(tenant_id, user_id, role, id);
    }
    try {
      const stored = await this.getRepo().setFavourite(tenant_id, id, favourite);
      if (stored === undefined) throw new NotFoundError('We couldn’t find that email. It may have been deleted.');
      this.logEmailActivity(tenant_id, user_id, 'update', [id], { is_favourite: stored });
      return stored;
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new InternalError('Failed to set favourite', undefined, { cause: err });
    }
  }

  public async setStatus(tenant_id: string, id: string, status: EmailStatus, actor_id?: string) {
    await assertMailInCampaign(this.getRepo().db, { tenant_id, pin: pinnedCampaignId(), id });
    try {
      const updated = await this.getRepo().setStatus(tenant_id, id, status);
      if (!updated) throw new NotFoundError('We couldn’t find that email. It may have been deleted.');

      // --- Log activity ---
      if (actor_id) {
        const activityType = status === 'closed' ? 'close' : 'reopen';
        this.activityRepo
          .log({
            tenant_id,
            user_id: actor_id,
            activity: activityType,
            entity: 'email',
            entity_id: id,
            metadata: { status },
          })
          .catch((e) => logger.error({ err: e }, 'Failed to log email status activity'));
      }

      return updated;
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new InternalError('Failed to set status', undefined, { cause: err });
    }
  }

  /** Closes or reopens several emails. Returns the ids that changed, so an undo touches only those. */
  public async setStatusMany(
    tenant_id: string,
    ids: string[],
    status: EmailStatus,
    actor_id: string,
    actor_role?: string | null,
  ): Promise<string[]> {
    await this.assertInboxCampaignScopeMany(tenant_id, actor_id, actor_role, ids);
    try {
      const changed = await this.getRepo().setStatusMany(tenant_id, ids, status);
      this.logEmailActivity(tenant_id, actor_id, status === 'closed' ? 'close' : 'reopen', changed, { status });
      return changed;
    } catch (err) {
      throw new InternalError('Failed to set status', undefined, { cause: err });
    }
  }

  public async setEmailReadStatus(tenant_id: string, user_id: string, email_id: string, is_read: boolean) {
    await assertMailInCampaign(this.getRepo().db, { tenant_id, pin: pinnedCampaignId(), id: email_id });
    try {
      const email = await this.getRepo().getOneBy('id', { tenant_id, value: email_id });
      if (!email) throw new NotFoundError('We couldn’t find that email. It may have been deleted.');

      await this.getRepo().upsertReadState({ tenant_id, user_id, email_id, is_read });

      return { success: true, email_id, is_read };
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new InternalError('Failed to set email read status', undefined, { cause: err });
    }
  }
}

/** What an assignee is told, in the app and by email. `link` is a path of the app. */
interface AssignmentNotice {
  link: string;
  /** The subject of the assigned email, or null for a group. */
  emailSubject: string | null;
  message: string;
  title: string;
}

/** One notice for a group of emails. The inbox opens on the reader's own emails. */
function noticeOfMany(count: number): AssignmentNotice {
  return {
    title: 'Emails Assigned',
    message: `You have been assigned ${count} emails`,
    link: '/inbox',
    emailSubject: null,
  };
}

/** The recipient lists are jsonb columns; keep only the string entries the draft contract promises. */
function jsonStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}
