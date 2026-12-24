import type { ExpressionBuilder, ExpressionWrapper, SqlBool } from 'kysely';

import { isPrivilegedRole } from '../../../../../libs/common/src';
import type { Models } from '../../../../../libs/common/src/lib/kysely.models';
import { pinnedCampaignId } from './tenant-context';

/** Every receipt PDF is stored under this prefix (jobs/handlers/receipts.handlers.ts), and nothing else is. */
const RECEIPT_KEY_PREFIX = 'receipts/';

/** Who is asking for a file. Every value is the server's own answer, never taken from the request. */
export interface FileReader {
  readonly tenant_id: string;
  readonly user_id: string;
  readonly role: string | null | undefined;
  /** The one campaign this caller is limited to, or null (see `resolveCampaignPin`). */
  readonly campaign_pin: string | null;
}

/** The caller of the current tRPC request. REST routes pass the result of `authenticateRest` instead. */
export function currentFileReader(auth: {
  tenant_id: string;
  user_id: string;
  role?: string | null | undefined;
}): FileReader {
  return { tenant_id: auth.tenant_id, user_id: auth.user_id, role: auth.role, campaign_pin: pinnedCampaignId() };
}

/**
 * Campaigns §15 — the condition a `files` row must meet for this caller to open, list, reuse or
 * delete it. `files` has no campaign column, so the campaign comes from the record that uses the row.
 *
 * Admins and owners may open every file of the workspace. Nobody else may open a donation receipt:
 * the receipts screens are for admins only. A caller limited to one campaign may open:
 *  - an attachment of an email in that campaign;
 *  - an attachment or image of a newsletter in that campaign;
 *  - a profile photo or a team's file, which belong to the whole workspace;
 *  - their own upload, while no email or newsletter uses it.
 * Every other file is refused, so a new kind of file stays closed until it is added here.
 *
 * `persons`, `households`, `companies` and `tasks` also have a `file_id`. It holds the id of an
 * import, not of a file, so it must not be used here.
 */
export function fileOpenableBy(
  eb: ExpressionBuilder<Models, 'files'>,
  reader: FileReader,
): ExpressionWrapper<Models, 'files', SqlBool> {
  if (isPrivilegedRole(reader.role)) return eb.lit(true);

  const isReceipt = eb.or([
    eb.exists(
      eb
        .selectFrom('donation_receipts')
        .select('donation_receipts.id')
        .where('donation_receipts.tenant_id', '=', reader.tenant_id)
        .whereRef('donation_receipts.file_id', '=', 'files.id'),
    ),
    // The first PDF of a cancelled receipt, which no receipt points at any more.
    eb('files.storage_key', 'like', `${RECEIPT_KEY_PREFIX}%`),
  ]);
  const pin = reader.campaign_pin;
  if (pin === null) return eb.not(isReceipt);

  const attachments = eb
    .selectFrom('email_attachments')
    .innerJoin('emails', 'emails.id', 'email_attachments.email_id')
    .select('email_attachments.id')
    .where('email_attachments.tenant_id', '=', reader.tenant_id)
    .where('emails.tenant_id', '=', reader.tenant_id)
    .whereRef('email_attachments.file_id', '=', 'files.id');
  const taggedNewsletter = eb
    .selectFrom('newsletters')
    .select('newsletters.id')
    .where('newsletters.tenant_id', '=', reader.tenant_id)
    .whereRef('newsletters.id', '=', 'files.entity_id');
  const imageNewsletter = eb
    .selectFrom('newsletter_images')
    .innerJoin('newsletters', 'newsletters.id', 'newsletter_images.newsletter_id')
    .select('newsletter_images.id')
    .where('newsletter_images.tenant_id', '=', reader.tenant_id)
    .where('newsletters.tenant_id', '=', reader.tenant_id)
    .whereRef('newsletter_images.file_id', '=', 'files.id');
  const isNewsletterFile = eb('files.entity_type', '=', 'newsletter');

  return eb.and([
    eb.not(isReceipt),
    eb.or([
      eb.exists(attachments.where('emails.campaign_id', '=', pin)),
      eb.and([isNewsletterFile, eb.exists(taggedNewsletter.where('newsletters.campaign_id', '=', pin))]),
      eb.exists(imageNewsletter.where('newsletters.campaign_id', '=', pin)),
      eb('files.entity_type', '=', 'team'),
      eb.exists(
        eb
          .selectFrom('profiles')
          .select('profiles.id')
          .where('profiles.tenant_id', '=', reader.tenant_id)
          .whereRef('profiles.avatar_file_id', '=', 'files.id'),
      ),
      eb.and([
        eb('files.uploaded_by', '=', reader.user_id),
        eb.not(eb.exists(attachments)),
        eb.not(eb.and([isNewsletterFile, eb.exists(taggedNewsletter)])),
        eb.not(eb.exists(imageNewsletter)),
      ]),
    ]),
  ]);
}
