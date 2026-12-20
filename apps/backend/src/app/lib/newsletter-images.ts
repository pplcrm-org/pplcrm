import type { Kysely } from 'kysely';

import { extractNewsletterImagePublicIds } from '../../../../../libs/common/src/lib/newsletter-images';
import type { Models } from '../../../../../libs/common/src/lib/kysely.models';

/**
 * Record that the uploaded newsletter images in this HTML went out in an email.
 *
 * Called by every path that sends newsletter-editor HTML: the newsletter send job, the test email
 * and each automation email. Once `first_sent_at` is set the nightly sweep never deletes the image,
 * because a sent email cannot be recalled and the image must keep loading in it.
 *
 * Lives in lib/ rather than the newsletters module because the automation send (workflows) needs
 * it too, and modules may not import each other.
 *
 * Pass the caller's transaction when there is one, so the mark commits or rolls back with the
 * send. Errors are not caught: inside a transaction a failed statement aborts it anyway.
 */
export async function markNewsletterImagesSent(
  db: Kysely<Models>,
  tenantId: string,
  html: string | null | undefined,
): Promise<void> {
  const publicIds = extractNewsletterImagePublicIds(html);
  if (publicIds.length === 0) return;
  const now = new Date();
  await db
    .updateTable('newsletter_images')
    .set({ first_sent_at: now, updated_at: now })
    .where('tenant_id', '=', tenantId)
    .where('public_id', 'in', publicIds)
    .where('first_sent_at', 'is', null)
    .execute();
}
