import type { Kysely } from 'kysely';

import { newsletterFilesTooLarge, newsletterFilesTooLargeMessage } from '../../../../../../libs/common/src';
import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { logger } from '../../logger';
import { getPlanLimits } from '../billing/usage-limits';

interface NewsletterFile {
  filename: string;
  storage_key: string;
  mime_type: string | null;
  size_bytes: number | string | null;
}

/** The files of a newsletter keep it from being sent. The message is written for the user. */
export class NewsletterFilesError extends Error {
  public override readonly name = 'NewsletterFilesError';
}

/** Where the files of a newsletter can be deleted at any time, also when it is paused. */
export const DELETE_IN_STORAGE = 'delete it in Workspace settings → Storage';

/**
 * The files that go out with a newsletter. None when the workspace is at or over its storage quota: the
 * newsletter is then sent without them, as the Storage settings and the Help Center say.
 *
 * A resend is a newsletter row of its own, so it also gets the files of the newsletter it repeats
 * (`resendOfId`). The file rows are not copied: two rows sharing a stored file make deleting unsafe.
 */
export async function findNewsletterFiles(
  db: Kysely<Models>,
  tenantId: string,
  newsletterId: string,
  resendOfId?: string,
): Promise<NewsletterFile[]> {
  const files: NewsletterFile[] = [];
  for (const entityId of resendOfId ? [resendOfId, newsletterId] : [newsletterId]) {
    const rows = await db
      .selectFrom('files')
      .select(['filename', 'storage_key', 'mime_type', 'size_bytes'])
      .where('tenant_id', '=', tenantId)
      .where('entity_type', '=', 'newsletter')
      .where('entity_id', '=', entityId)
      .orderBy('id', 'desc')
      .execute();
    files.push(...rows);
  }
  if (files.length === 0) return [];

  const tenant = await db
    .selectFrom('tenants')
    .select(['subscription_plan', 'subscription_quantity'])
    .where('id', '=', tenantId)
    .executeTakeFirst();
  const quotaBytes = getPlanLimits(tenant?.subscription_plan, tenant?.subscription_quantity ?? 1).storageBytes;
  const used = await db
    .selectFrom('files')
    .select((eb) => eb.fn.sum('size_bytes').as('bytes'))
    .where('tenant_id', '=', tenantId)
    .executeTakeFirst();
  if (Number(used?.bytes ?? 0) >= quotaBytes) {
    logger.warn(`Newsletter ${newsletterId} for tenant ${tenantId} is at/over its storage quota — no attachments.`);
    return [];
  }
  return files;
}

/** The files attached to these newsletters themselves, without those a resend takes from its original. */
export async function findNewsletterFileIds(
  db: Kysely<Models>,
  tenantId: string,
  newsletterIds: readonly string[],
): Promise<string[]> {
  const rows = await db
    .selectFrom('files')
    .select('id')
    .where('tenant_id', '=', tenantId)
    .where('entity_type', '=', 'newsletter')
    .where('entity_id', 'in', newsletterIds)
    .execute();
  return rows.map((row) => String(row.id));
}

/** The refusal for files that are too large together, or null when they can be sent. */
export function newsletterFilesRefusal(files: readonly NewsletterFile[]): string | null {
  if (!newsletterFilesTooLarge(files)) return null;
  return `${newsletterFilesTooLargeMessage(files)} Remove a file from the newsletter, or ${DELETE_IN_STORAGE}, and send again.`;
}
