import type { FastifyBaseLogger } from 'fastify';
import type { Kysely } from 'kysely';

import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import type { EmailAnswerMark } from '../../../../../../../libs/common/src/lib/schemas/emails.schema';
import { UserActivityRepo } from '../../../lib/user-activity.repo';

/**
 * The "replied / forwarded" marker on an email the CRM answered.
 *
 * Written only after the provider ACCEPTED the reply or forward (the success path of the send
 * route, after recordAsSent). A refused or unconfirmed send marks nothing. The original is looked
 * up in the send's own tenant AND campaign, like the reply-threading lookup. The send route has
 * already taken that campaign from the original (campaignForAnswer); an id that does not exist
 * marks nothing.
 */

/** What the composer said the email answers: a reply (also reply all) or a forward. */
export interface AnswerTarget {
  emailId: string;
  kind: 'reply' | 'forward';
}

const EMAIL_ID_PATTERN = /^\d{1,19}$/;

/** The email a Forward forwards, from the `forwardOfEmailId` multipart field; undefined when absent or malformed. */
export function parseForwardTarget(fields: Record<string, string>): string | undefined {
  const id = fields['forwardOfEmailId'];
  return id && EMAIL_ID_PATTERN.test(id) ? id : undefined;
}

/**
 * Marks the original as replied to / forwarded by `userId`, now, and records an activity row on
 * it. Never throws: the email has already gone out, so a failure here must not be reported as a
 * failed send. Returns what was written, or undefined when nothing was (out of scope, or an error).
 */
export async function markOriginalAnswered(
  db: Kysely<Models>,
  log: FastifyBaseLogger,
  input: { tenantId: string; campaignId: string; userId: string; target: AnswerTarget },
): Promise<EmailAnswerMark | undefined> {
  const { tenantId, campaignId, userId, target } = input;
  const at = new Date();
  try {
    const set =
      target.kind === 'reply'
        ? { replied_at: at, replied_by_id: userId }
        : { forwarded_at: at, forwarded_by_id: userId };
    const row = await db
      .updateTable('emails')
      .set(set)
      .where('tenant_id', '=', tenantId)
      .where('campaign_id', '=', campaignId)
      .where('id', '=', target.emailId)
      .returning('id')
      .executeTakeFirst();
    if (!row) return undefined;

    const user = await db
      .selectFrom('authusers')
      .select(['first_name', 'last_name'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', userId)
      .executeTakeFirst();
    const name = user ? `${user.first_name ?? ''} ${user.last_name ?? ''}`.trim() : '';

    await new UserActivityRepo()
      .log({
        tenant_id: tenantId,
        user_id: userId,
        activity: 'update',
        entity: 'email',
        entity_id: target.emailId,
        metadata: { action: target.kind },
      })
      .catch((err: unknown) => log.error(err, `Could not log the ${target.kind} of email ${target.emailId}`));

    return {
      email_id: String(row.id),
      kind: target.kind,
      at: at.toISOString(),
      by_id: userId,
      by_name: name || null,
    };
  } catch (err) {
    log.error(err, `Email answering ${target.emailId} was sent, but the original could not be marked`);
    return undefined;
  }
}
