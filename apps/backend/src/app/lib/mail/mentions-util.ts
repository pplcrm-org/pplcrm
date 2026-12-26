import { mentionedEmail } from './messages/staff';
import type { Kysely, Transaction } from 'kysely';
import { findMentions } from '@common';
import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { NotificationsRepo } from '../../modules/notifications/repositories/notifications.repo';
import { resolveCampaignPin } from '../campaign-pin';
import { notificationEnabled } from '../profile-preferences';
import { isOpenTransaction } from '../statement-timeout';
import { TransactionalEmailService } from './transactional-mail.service';

/** In-app notification links are app-relative paths; comment links arrive absolute. */
function toRelativeLink(link: string): string {
  try {
    const url = new URL(link);
    return `${url.pathname}${url.search}`;
  } catch {
    return link;
  }
}

/** The notification list clamps long messages; keep the quoted comment short. */
function truncateComment(text: string, limit = 140): string {
  const trimmed = text.trim();
  return trimmed.length <= limit ? trimmed : `${trimmed.slice(0, limit)}…`;
}

/**
 * Tell the people mentioned in one comment: the in-app notice and the email, each behind their own
 * preference.
 *
 * All of it is stored in one transaction, the emails as one queued job per person. So a failure here
 * leaves nothing behind and the caller can try again without a second notice, and a mail provider
 * that does not answer holds up, and repeats, one person's email only.
 */
export async function processMentions(
  db: Kysely<Models>,
  tenantId: string,
  commentText: string,
  commentLink: string,
  authorId: string,
  /** The campaign the commented record belongs to, or null when everyone in the workspace can open it. */
  campaignId: string | null = null,
): Promise<void> {
  if (!commentText || !commentText.trim()) return;

  if (!commentText.includes('@')) return;

  const work = async (trx: Transaction<Models>): Promise<void> => {
    // Retrieve all users in the tenant
    const users = await trx
      .selectFrom('authusers')
      .leftJoin('profiles', 'profiles.auth_id', 'authusers.id')
      .select([
        'authusers.id',
        'authusers.email',
        'authusers.first_name',
        'authusers.role',
        'authusers.campaign_id',
        'profiles.preferences as profile_preferences',
      ])
      .where('authusers.tenant_id', '=', tenantId)
      // Deleted users keep their row for foreign-key integrity, with their identity scrubbed in
      // place. Matching an @mention against a tombstone would address a scrubbed value, so they
      // are excluded here exactly as they are from the users grid and assignee pickers.
      .where('authusers.deleted_at', 'is', null)
      // A deactivated user's access was revoked; emailing them the comment text would leak it.
      .where('authusers.deactivated_at', 'is', null)
      .execute();

    const author = users.find((user) => String(user.id) === String(authorId))?.first_name ?? null;
    const mentioned = new Set(findMentions(commentText, users).flatMap((mention) => mention.users));

    const mailService = new TransactionalEmailService({ defaultAudience: 'staff' });
    const notificationsRepo = new NotificationsRepo();

    // Map over matching users and send them notifications
    for (const user of users) {
      const userIdStr = String(user.id);
      if (userIdStr === String(authorId)) continue; // Don't notify the author

      if (!mentioned.has(user)) continue;

      // Campaigns §15 — the notice quotes the comment and links to the record, so it goes only to
      // people who can open that record's campaign.
      if (campaignId !== null) {
        const pin = await resolveCampaignPin(trx, {
          tenant_id: tenantId,
          role: user.role,
          campaign_id: user.campaign_id,
        });
        if (pin !== null && pin !== campaignId) continue;
      }

      if (notificationEnabled(user.profile_preferences, 'mention_in_comment_in_app')) {
        await notificationsRepo.pushNotification(
          {
            tenant_id: tenantId,
            user_id: userIdStr,
            title: 'Mentioned in a Comment',
            message: `You were mentioned in a comment: "${truncateComment(commentText)}"`,
            type: 'mention',
            link: toRelativeLink(commentLink),
          },
          trx,
        );
      }

      if (user.email && notificationEnabled(user.profile_preferences, 'mention_in_comment')) {
        await mailService.enqueueMail(
          {
            to: user.email,
            ...mentionedEmail({ firstName: user.first_name, author, comment: commentText.trim(), url: commentLink }),
            tenant_id: tenantId,
            notificationSettingsLink: true,
          },
          trx,
        );
      }
    }
  };
  await (isOpenTransaction(db) ? work(db) : db.transaction().execute(work));
}
