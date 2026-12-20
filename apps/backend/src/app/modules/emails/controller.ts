import { env } from '../../../env';
import { getAllEmailFolders } from '../../config/email-folders.config';
import { AppError, BadRequestError, InternalError, NotFoundError } from '../../errors/app-errors';
import { EmailAttachmentsRepo } from './repositories/email-attachments.repo';
import { EmailBodiesRepo } from './repositories/email-body.repo';
import { EmailCommentsRepo } from './repositories/email-comments.repo';
import { EmailDraftsRepo } from './repositories/email-drafts.repo';
import { EmailImageSendersRepo } from './repositories/email-image-senders.repo';
import { EmailRepo } from './repositories/email.repo';
import { BaseController } from '../../lib/base.controller';
import type { EmailStatus } from '../../../../../../libs/common/src/lib/emails';
import { ALL_FOLDERS } from '../../../../../../libs/common/src/lib/emails';
import type { Models, TypeTenantId } from '../../../../../../libs/common/src/lib/kysely.models';
import type { Selectable } from 'kysely';
import type { EmailDraftType } from '../../../../../../libs/common/src/lib/models';
import { NotificationsRepo } from '../notifications/repositories/notifications.repo';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { notificationEnabled } from '../../lib/profile-preferences';
import { UserActivityRepo } from '../../lib/user-activity.repo';
import { purgeUnreferencedFiles } from '../../lib/file-references';
import { sanitizeHtml } from '../../lib/mail/sanitize-util';
import { StorageService } from '../../lib/storage.service';
import { signedEmailAttachmentUrl } from '../../lib/signed-download';
import { sql } from 'kysely';
import { logger } from '../../logger';
import { resolveCampaignPin } from '../../lib/campaign-pin';
import { pinnedCampaignId } from '../../lib/tenant-context';
import { signInlineImageUrls } from './services/inline-image-urls';
import { assertDraftInCampaign, assertMailInCampaign, assertManyMailInCampaign } from './inbox-campaign-scope';
import { html } from '../../lib/html-escape';

export class EmailsController extends BaseController<'emails', EmailRepo> {
  private attachmentsRepo = new EmailAttachmentsRepo();
  private bodiesRepo = new EmailBodiesRepo();
  private commentsRepo = new EmailCommentsRepo();
  private draftsRepo = new EmailDraftsRepo();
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
    const user = await this.getRepo()
      .db.selectFrom('authusers')
      .select('campaign_id')
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', user_id)
      .executeTakeFirst();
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
      throw new BadRequestError('Comment cannot be empty');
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

        const email = await trx
          .selectFrom('emails')
          .select('campaign_id')
          .where('tenant_id', '=', tenant_id)
          .where('id', '=', email_id)
          .executeTakeFirst();

        // Queued, not detached — see tasks/comments.controller.ts for the same reasoning.
        await trx
          .insertInto('background_jobs')
          .values({
            tenant_id,
            queue: 'default',
            status: 'pending',
            payload: JSON.stringify({
              type: 'process_mentions',
              tenant_id,
              commentText: comment,
              commentLink: `${env.appUrl}/emails/${email_id}`,
              authorId: author_id,
              campaignId: email?.campaign_id == null ? null : String(email.campaign_id),
            }),
            run_at: new Date(),
            max_attempts: 3,
          })
          .execute();

        return created;
      });

      return row;
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new InternalError('Failed to add comment', undefined, { cause: err });
    }
  }

  /** Mail is assigned only to a current member who can open its campaign (Campaigns §15). */
  private async assertCanBeAssigned(tenant_id: string, user_id: string, email_id: string): Promise<void> {
    const { db } = this.getRepo();
    const assignee = await db
      .selectFrom('authusers')
      .select(['role', 'campaign_id'])
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', user_id)
      .where('deactivated_at', 'is', null)
      .where('deleted_at', 'is', null)
      .executeTakeFirst();
    if (!assignee) throw new BadRequestError('This person is no longer an active member of the workspace.');

    const pin = await resolveCampaignPin(db, { tenant_id, ...assignee });
    if (pin === null) return;
    const email = await db
      .selectFrom('emails')
      .select('campaign_id')
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', email_id)
      .executeTakeFirst();
    // A missing email is reported by the assignment itself.
    if (email && String(email.campaign_id) !== pin) {
      throw new BadRequestError("This person can't open the campaign this email belongs to. Choose someone else.");
    }
  }

  public async assignEmail(
    tenant_id: string,
    id: string,
    user_id: string | null,
    actor_id?: string,
    assigned_to_name?: string | null,
    actor_role?: string | null,
  ) {
    if (actor_id) {
      await this.assertInboxCampaignScope(tenant_id, actor_id, actor_role, id);
    }
    if (user_id) await this.assertCanBeAssigned(tenant_id, user_id, id);
    try {
      const updated = await this.getRepo().assignEmail(tenant_id, id, user_id);

      if (!updated) throw new NotFoundError('Email not found');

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

      // Notify the assignee (in-app + email, each behind its own preference).
      // Self-assignment ("I'll take it") stays silent — you already know.
      if (user_id && user_id !== actor_id) {
        try {
          const email = (await this.getRepo().getOneBy('id', { tenant_id, value: id })) as
            Selectable<Models['emails']> | undefined;
          if (email) {
            const subject = email.subject || '(No Subject)';
            const assignee = await this.getRepo()
              .db.selectFrom('authusers')
              .leftJoin('profiles', 'profiles.auth_id', 'authusers.id')
              .select(['authusers.email', 'authusers.first_name', 'profiles.preferences as profile_preferences'])
              .where('authusers.tenant_id', '=', tenant_id)
              .where('authusers.id', '=', user_id)
              .executeTakeFirst();
            if (assignee && notificationEnabled(assignee.profile_preferences, 'email_assigned_in_app')) {
              const notificationsRepo = new NotificationsRepo();
              await notificationsRepo.pushNotification({
                tenant_id,
                user_id,
                title: 'Email Assigned',
                message: `You have been assigned the email: "${subject}"`,
                type: 'email',
                link: `/inbox?email=${id}`,
              });
            }
            if (assignee?.email && notificationEnabled(assignee.profile_preferences, 'email_assigned')) {
              await this.mailService.sendMail({
                to: assignee.email,
                // The assignee is one of this workspace's own users — staff mail by definition,
                // overriding the service's contact default. Classified explicitly so it is not
                // withheld in demo mode and does not draw down the contact hourly cap.
                audience: 'staff',
                subject: `New email assigned: ${subject}`,
                notificationSettingsLink: true,
                text: `Hi ${assignee.first_name},\n\nAn inbox conversation has been assigned to you: "${subject}".\n\nView it: ${env.appUrl}/inbox?email=${id}`,
                html: html`<h2>Email assigned to you</h2>
                  <p>Hi ${assignee.first_name},</p>
                  <p>An inbox conversation has been assigned to you: <strong>"${subject}"</strong>.</p>
                  <div class="btn-container">
                    <a href="${env.appUrl}/inbox?email=${id}" class="btn">Open in Inbox</a>
                  </div>`,
                tenant_id,
              });
            }
          }
        } catch (nErr) {
          logger.error({ err: nErr }, 'Failed to notify assignee of email assignment');
        }
      }

      return updated;
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new InternalError('Failed to assign email', undefined, { cause: err });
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
    user_id?: string,
    role?: string | null,
  ) {
    try {
      // Scope by the comment's OWN email, not the client-supplied email_id — otherwise a pinned
      // user could pass an in-scope email_id alongside an out-of-scope comment_id.
      if (user_id) {
        const comment = await this.commentsRepo.db
          .selectFrom('email_comments')
          .select('email_id')
          .where('tenant_id', '=', tenant_id)
          .where('id', '=', comment_id)
          .executeTakeFirst();
        if (comment) {
          await this.assertInboxCampaignScope(tenant_id, user_id, role, String(comment.email_id));
        }
      }
      const deleted = await this.commentsRepo.delete({ tenant_id, id: comment_id /*, email_id */ });
      if (!deleted) throw new NotFoundError('Comment not found');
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
      const deleted = await this.draftsRepo.delete({ tenant_id, id });
      if (!deleted) throw new NotFoundError('Draft not found');
      return deleted;
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new InternalError('Failed to delete draft', undefined, { cause: err });
    }
  }

  public override async deleteMany(
    tenant_id: TypeTenantId<'emails'>,
    idsToDelete: string[],
    user_id?: string,
    role?: string | null,
  ) {
    if (user_id) {
      await this.assertInboxCampaignScopeMany(tenant_id as string, user_id, role, idsToDelete);
    }
    // Go through idsToDelete and check which ones are in the trash folder (hard delete)
    // and which ones are not (soft delete - move to trash)
    const emailsInTrash = await this.getRepo().getByIdsInFolder(tenant_id as string, idsToDelete, ALL_FOLDERS.TRASH);
    const idsInTrash = emailsInTrash.map((e) => String(e.id));
    const idsNotInTrash = idsToDelete.filter((id) => !idsInTrash.includes(id));

    const numTrashed =
      idsNotInTrash.length > 0 ? await this.getRepo().moveToTrash(tenant_id as string, idsNotInTrash) : 0;

    let numDeleted: number | boolean = false;
    if (idsInTrash.length > 0) {
      // Capture the attachment file and body blob references BEFORE the cascade removes the
      // email_attachments / email_bodies rows, so we can clean up storage afterwards.
      const fileIds = await this.getAttachmentFileIds(tenant_id as string, idsInTrash);
      const bodyKeys = await this.getBodyStorageKeys(tenant_id as string, idsInTrash);
      numDeleted = await super.deleteMany(tenant_id, idsInTrash);
      // Hard delete is permanent — purge orphaned attachment blobs + file rows, and the bodies.
      await this.purgeOrphanedFiles(tenant_id as string, fileIds);
      await this.purgeBodyBlobs(bodyKeys);
    }

    return numTrashed !== 0 || numDeleted;
  }

  /** Blob keys for the given emails' bodies, captured before the rows are deleted. */
  private async getBodyStorageKeys(tenant_id: string, emailIds: string[]): Promise<string[]> {
    if (emailIds.length === 0) return [];
    const rows = await this.bodiesRepo.db
      .selectFrom('email_bodies')
      .select('storage_key')
      .where('tenant_id', '=', tenant_id)
      .where('email_id', 'in', emailIds)
      .where('storage_key', 'is not', null)
      .execute();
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
  private async getAttachmentFileIds(tenant_id: string, emailIds: string[]): Promise<string[]> {
    if (emailIds.length === 0) return [];
    const rows = await this.attachmentsRepo.db
      .selectFrom('email_attachments')
      .select('file_id')
      .distinct()
      .where('tenant_id', '=', tenant_id)
      .where('email_id', 'in', emailIds)
      .where('file_id', 'is not', null)
      .execute();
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
      const draft = await this.draftsRepo.getByIdForTenant(tenant_id, value);
      if (!draft) throw new NotFoundError('Draft not found');
      return {
        id: draft.id,
        to_list: jsonStringArray(draft.to_list),
        cc_list: jsonStringArray(draft.cc_list),
        bcc_list: jsonStringArray(draft.bcc_list),
        subject: draft.subject ?? undefined,
        body_html: draft.body_html ?? undefined,
        body_delta: draft.body_delta ?? undefined,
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
        const html = await this.bodiesRepo.getBodyHtml(tenant_id, value);
        return {
          ...email,
          body_html: signInlineImageUrls(sanitizeHtml(html), {
            apiUrl: env.apiUrl,
            emailId: String(value),
            tenantId: tenant_id,
          }),
        };
      }

      // If no body exists, attempt to load from drafts table
      const draft = (await this.draftsRepo.getOneBy('id', { tenant_id, value })) as EmailDraftType | undefined;
      if (draft)
        return {
          email_id: value,
          body_html: sanitizeHtml(draft.body_html),
          body_delta: draft.body_delta ?? null,
        } as any;

      throw new NotFoundError('Failed to fetch email body');
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new InternalError('Failed to fetch email body', undefined, { cause: err });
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
      const email = await this.getRepo()
        .db.selectFrom('emails')
        .select('from_email')
        .where('tenant_id', '=', tenant_id)
        .where('id', '=', email_id)
        .executeTakeFirst();
      if (!email) throw new NotFoundError('Email not found');

      const sender_email = (email.from_email ?? '').trim().toLowerCase();
      if (!sender_email) throw new BadRequestError('This email has no sender address');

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
      const attachments = ((rawAttachments ?? []) as Array<Record<string, unknown>>).map((a) => ({
        ...a,
        download_url: signedEmailAttachmentUrl(String(id), String(a['id']), tenant_id),
      }));
      if (emailWithHeaders) {
        let person: Record<string, unknown> | null = null;
        if (emailWithHeaders.from_email) {
          const fromEmail = emailWithHeaders.from_email.trim().toLowerCase();
          const matchedPerson = await this.getRepo()
            .db.selectFrom('persons')
            .leftJoin('companies', 'companies.id', 'persons.company_id')
            .select([
              'persons.id',
              'persons.first_name',
              'persons.last_name',
              'persons.email',
              'persons.mobile',
              'persons.notes',
              'companies.name as company_name',
            ])
            .where('persons.tenant_id', '=', tenant_id)
            .where((eb) =>
              eb.or([eb(sql`lower(persons.email)`, '=', fromEmail), eb(sql`lower(persons.email2)`, '=', fromEmail)]),
            )
            .executeTakeFirst();

          if (matchedPerson) {
            const tagsAndIssues = await this.getRepo()
              .db.selectFrom('map_peoples_tags')
              .innerJoin('tags', 'tags.id', 'map_peoples_tags.tag_id')
              .select(['tags.name', 'tags.color', 'tags.type'])
              .where('map_peoples_tags.tenant_id', '=', tenant_id)
              .where('map_peoples_tags.person_id', '=', matchedPerson.id)
              .execute();

            person = {
              ...matchedPerson,
              tags: tagsAndIssues.filter((t) => t.type === 'tag').map((t) => ({ name: t.name, color: t.color })),
              issues: tagsAndIssues.filter((t) => t.type === 'issue').map((t) => ({ name: t.name, color: t.color })),
            };
          }
        }
        return { email: emailWithHeaders, comments, attachments, person };
      }

      // Fallback to draft if regular email not found
      const draft = (await this.draftsRepo.getOneBy('id', { tenant_id, value: id })) as EmailDraftType | undefined;
      if (draft)
        return {
          email: {
            id: draft.id,
            to_list: (draft.to_list || []).map((e: string) => ({ email: e })),
            cc_list: (draft.cc_list || []).map((e: string) => ({ email: e })),
            bcc_list: (draft.bcc_list || []).map((e: string) => ({ email: e })),
            from_email: null,
            subject: draft.subject,
          },
          comments: [],
          attachments: [],
        } as any;

      throw new NotFoundError('Email not found');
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
  ) {
    try {
      if (folder_id === ALL_FOLDERS.DRAFTS) {
        const drafts = await this.draftsRepo.listByUser(tenant_id, campaign_id, user_id, limit, offset);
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

  public async restoreFromTrash(tenant_id: string, idsToRestore: string[], user_id: string, role?: string | null) {
    await this.assertInboxCampaignScopeMany(tenant_id, user_id, role, idsToRestore);
    return this.getRepo().restoreFromTrash(tenant_id, idsToRestore);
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
      const deleted_at = isTrash ? new Date() : null;

      const updated = await this.getRepo()
        .getUpdate()
        .set({ folder_id, deleted_at })
        .where('tenant_id', '=', tenant_id)
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirst();

      if (!updated) throw new NotFoundError('Email not found');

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
    },
  ) {
    if (draft.id) {
      await assertDraftInCampaign(this.getRepo().db, { tenant_id, pin: pinnedCampaignId(), id: draft.id });
    }
    try {
      if (draft.body_html) {
        draft.body_html = sanitizeHtml(draft.body_html);
      }
      const saved = await this.draftsRepo.saveDraft(tenant_id, campaign_id, user_id, draft);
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
      return this.getRepo().setFavourite(tenant_id, id, favourite);
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new InternalError('Failed to set favourite', undefined, { cause: err });
    }
  }

  public async setStatus(tenant_id: string, id: string, status: EmailStatus, actor_id?: string) {
    await assertMailInCampaign(this.getRepo().db, { tenant_id, pin: pinnedCampaignId(), id });
    try {
      const updated = await this.getRepo().setStatus(tenant_id, id, status);
      if (!updated) throw new NotFoundError('Email not found');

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

  public async setEmailReadStatus(tenant_id: string, user_id: string, email_id: string, is_read: boolean) {
    await assertMailInCampaign(this.getRepo().db, { tenant_id, pin: pinnedCampaignId(), id: email_id });
    try {
      const email = await this.getRepo().getOneBy('id', { tenant_id, value: email_id });
      if (!email) throw new NotFoundError('Email not found');

      await this.getRepo()
        .db.insertInto('email_read_states')
        .values({
          tenant_id,
          user_id,
          email_id,
          is_read,
        })
        .onConflict((oc) =>
          oc.columns(['tenant_id', 'user_id', 'email_id']).doUpdateSet({
            is_read,
          }),
        )
        .execute();

      return { success: true, email_id, is_read };
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new InternalError('Failed to set email read status', undefined, { cause: err });
    }
  }
}

/** The recipient lists are jsonb columns; keep only the string entries the draft contract promises. */
function jsonStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}
