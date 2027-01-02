import type { Kysely, Selectable, Transaction } from 'kysely';

import type { Models, PendingMailboxConnections } from '../../../../../../../libs/common/src/lib/kysely.models';
import { ConflictError } from '../../../errors/app-errors';

/**
 * A mailbox someone signed in to, before they confirm that the team may read it. The tokens stay in
 * `pending_mailbox_connections`, which no sync or send reads, so no mail arrives until the person has
 * seen the address. Only the person who signed in can see, confirm or cancel it.
 */

/** How long a sign-in can be confirmed. After this the person signs in again. */
export const PENDING_MAILBOX_TTL_MS = 60 * 60 * 1000;

type Db = Kysely<Models> | Transaction<Models>;

export interface PendingMailboxKey {
  tenantId: string;
  campaignId: string;
  userId: string;
  provider: 'google' | 'ms';
}

/** What the settings page shows before the person confirms. */
export interface PendingMailbox {
  id: string;
  /** Null when the provider did not say which address was signed in to. */
  email: string | null;
  /** The address is also this person's own pplCRM login, so it is probably their personal mailbox. */
  isOwnLogin: boolean;
}

/** `connected`: the campaign's own mailbox was reconnected. `pending`: the person must confirm first. */
export type MailboxCallbackResult = 'connected' | 'pending';

/** Tokens as they are stored: already encrypted. */
export interface PendingMailboxTokens {
  email: string | null;
  access_token: string;
  refresh_token: string;
  token_expires_at: Date;
}

/** Whether both are known and the same. An unknown address is never the same as another. */
export function isSameMailbox(a: string | null | undefined, b: string | null | undefined): boolean {
  return !!a && !!b && a.toLowerCase() === b.toLowerCase();
}

/** Keep a new sign-in, in place of an earlier one for the same campaign and provider. */
export async function holdPendingMailbox(
  db: Kysely<Models>,
  key: PendingMailboxKey,
  tokens: PendingMailboxTokens,
): Promise<void> {
  const values = {
    tenant_id: key.tenantId,
    campaign_id: key.campaignId,
    provider: key.provider,
    user_id: key.userId,
    ...tokens,
    expires_at: new Date(Date.now() + PENDING_MAILBOX_TTL_MS),
  };
  await db.transaction().execute(async (trx) => {
    // Replaced, not updated: a page that still shows the earlier address must not confirm this one.
    await trx
      .deleteFrom('pending_mailbox_connections')
      .where('tenant_id', '=', key.tenantId)
      .where('campaign_id', '=', key.campaignId)
      .where('provider', '=', key.provider)
      .execute();
    await trx.insertInto('pending_mailbox_connections').values(values).execute();
  });
}

export async function findPendingMailbox(db: Db, key: PendingMailboxKey): Promise<PendingMailbox | null> {
  const row = await db
    .selectFrom('pending_mailbox_connections')
    .select(['id', 'email'])
    .where('tenant_id', '=', key.tenantId)
    .where('campaign_id', '=', key.campaignId)
    .where('provider', '=', key.provider)
    .where('user_id', '=', key.userId)
    .where('expires_at', '>', new Date())
    .executeTakeFirst();
  if (!row) return null;

  const user = await db
    .selectFrom('authusers')
    .select('email')
    .where('tenant_id', '=', key.tenantId)
    .where('id', '=', key.userId)
    .executeTakeFirst();
  return { id: String(row.id), email: row.email, isOwnLogin: isSameMailbox(row.email, user?.email) };
}

/** Remove the sign-in with this id and return it, or undefined when it is gone, expired or someone else's. */
export async function takePendingMailbox(
  db: Db,
  key: PendingMailboxKey,
  id: string,
): Promise<Selectable<PendingMailboxConnections> | undefined> {
  return db
    .deleteFrom('pending_mailbox_connections')
    .where('tenant_id', '=', key.tenantId)
    .where('campaign_id', '=', key.campaignId)
    .where('provider', '=', key.provider)
    .where('user_id', '=', key.userId)
    .where('id', '=', id)
    .where('expires_at', '>', new Date())
    .returningAll()
    .executeTakeFirst();
}

export function pendingMailboxGoneError(): ConflictError {
  return new ConflictError('This sign-in has expired or was replaced by a newer one. Connect the mailbox again.');
}
