import { createSigner, createVerifier } from 'fast-jwt';
import type { Kysely, Transaction } from 'kysely';

import { env } from '../../../env';
import { BadRequestError, InternalError } from '../../errors/app-errors';
import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { logger } from '../../logger';
import { EmailOptOutsRepo } from '../../lib/email-opt-outs.repo';

/**
 * The email with a link that confirms a subscription. It is sent for a new subscriber when the workspace
 * uses double opt-in, and always to a person who had unsubscribed: anybody can type an address into a
 * form, or give it to a volunteer at the door, so only the click proves that the person wants the emails.
 */

const PURPOSE = 'confirm-subscription';
const LINK_VALID_FOR = '7d';
const MS_PER_SECOND = 1000;

const optOuts = new EmailOptOutsRepo();

export interface ConfirmationLink {
  tenantId: string;
  email: string;
  /** The campaign the person asked for. Null in older links, which do not name one: those confirm pending rows only. */
  campaignId: string | null;
  /** When the person asked. An unsubscribe after this moment makes the link useless. */
  askedAt: Date;
}

function signingKey(): string | undefined {
  return process.env['SHARED_SECRET'] || env.sharedSecret;
}

/**
 * Whether this person must confirm by email before this campaign can subscribe them: they unsubscribed
 * from all email of the organization, or from this campaign.
 */
export async function mustConfirmByEmail(
  db: Kysely<Models> | Transaction<Models>,
  input: { tenant_id: string; campaign_id: string; person_id: string; email: string | null },
): Promise<{ unsubscribed_at: Date } | null> {
  const optOut = await optOuts.findActive(input, db);
  if (optOut) return { unsubscribed_at: optOut.opted_out_at };
  const row = await db
    .selectFrom('campaign_subscriptions')
    .select(['unsubscribed_at', 'updated_at'])
    .where('tenant_id', '=', input.tenant_id)
    .where('campaign_id', '=', input.campaign_id)
    .where('person_id', '=', input.person_id)
    .where('status', '=', 'unsubscribed')
    .executeTakeFirst();
  return row ? { unsubscribed_at: row.unsubscribed_at ?? row.updated_at } : null;
}

/**
 * Queue the email with the link, in the transaction of the request that asks for it. The caller has
 * already counted it with `maySendConfirmationLink`, which needs a database connection of its own and
 * so must run before the transaction.
 */
export async function queueSubscriptionConfirmation(
  trx: Transaction<Models>,
  args: { tenantId: string; campaignId: string; personId: string; email: string; firstName: string | null },
): Promise<void> {
  const key = signingKey();
  if (!key) {
    logger.error('Cannot send subscription confirmation: SHARED_SECRET is missing.');
    return;
  }
  const signer = createSigner({ algorithm: 'HS256', key, expiresIn: LINK_VALID_FOR });
  const token = signer({
    tenant_id: args.tenantId,
    campaign_id: args.campaignId,
    person_id: args.personId,
    email: args.email.toLowerCase().trim(),
    // `iat` counts whole seconds, too coarse to compare with an unsubscribe in the same second.
    asked_at: Date.now(),
    purpose: PURPOSE,
  });
  await trx
    .insertInto('background_jobs')
    .values({
      tenant_id: args.tenantId,
      queue: 'default',
      status: 'pending',
      payload: JSON.stringify({
        type: 'send-subscription-confirmation',
        tenantId: args.tenantId,
        email: args.email,
        firstName: args.firstName,
        confirmUrl: `${env.appUrl}/confirm-subscription?token=${token}`,
      }),
      run_at: new Date(),
    })
    .execute();
}

/** Check a confirmation link and return what it says. Throws `BadRequestError` when it is not valid. */
export function readConfirmationLink(token: string): ConfirmationLink {
  const key = signingKey();
  if (!key) throw new InternalError('Server misconfiguration: SHARED_SECRET is missing.');

  let payload: unknown;
  try {
    payload = createVerifier({ algorithms: ['HS256'], key, ignoreExpiration: false })(token);
  } catch {
    throw new BadRequestError('This confirmation link is invalid or has expired.');
  }
  const link = parseLink(payload);
  if (!link) throw new BadRequestError('This confirmation link is invalid. Open the full link in your email.');
  return link;
}

function parseLink(payload: unknown): ConfirmationLink | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const claims = new Map<string, unknown>(Object.entries(payload));
  const email = claims.get('email');
  if (claims.get('purpose') !== PURPOSE || !claims.get('tenant_id')) return null;
  if (typeof email !== 'string' || !email.trim()) return null;
  const askedAt = claims.get('asked_at');
  const issuedAt = claims.get('iat');
  const campaignId = claims.get('campaign_id');
  return {
    tenantId: String(claims.get('tenant_id')),
    email: email.trim().toLowerCase(),
    campaignId: campaignId ? String(campaignId) : null,
    askedAt: new Date(typeof askedAt === 'number' ? askedAt : Number(issuedAt ?? 0) * MS_PER_SECOND),
  };
}
