import type { Kysely, Transaction } from 'kysely';

import { getPlanDef, normFormerWorkspaceAddresses } from '@common';
import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { env } from '../../../env';
import { isValidSendgridKey } from './sendgrid-whitelabel.service';
import { isOwnSharedSendingAddress, isSharedSendingAddress } from './shared-sending-domain';

type Db = Kysely<Models> | Transaction<Models>;

/** The settings key holding the tenant's DKIM-verified sending domains. */
const VERIFIED_DOMAINS_KEY = 'communications.verified_domains';

const API_KEY_KEY = 'communications.sendgrid_api_key';
const SUBUSER_KEY = 'communications.sendgrid_subuser_username';

/** One entry of `communications.verified_domains`, narrowed to the fields this rule reads. */
interface VerifiedDomainRow {
  domain?: string;
  status?: string;
  subuserAssociated?: boolean;
}

/** The verified status a domain entry must carry for its addresses to be sendable. */
const VERIFIED_STATUS = 'verified';

/**
 * Everything the rule needs about one tenant: its slug (which determines its own address on the
 * platform sending domain), its verified-domain list, and how its mail is sent.
 */
export interface FromAddressPolicy {
  slug: string | null;
  /**
   * Addresses the workspace used before. They stay its own (nobody else can take them), so a
   * newsletter that was being sent when the address changed is not refused halfway.
   */
  formerSlugs?: string[];
  verifiedDomains: VerifiedDomainRow[];
  /**
   * True when this workspace's mail goes out through the shared free-tier subuser. SendGrid signs that
   * mail only for a domain associated with the subuser, so a domain verified while the workspace was
   * on a paid plan is not sendable until it has been associated (mail2-7).
   */
  usesFreeTierSubuser: boolean;
}

/** Narrow an untyped settings value into the verified-domain rows the rule reads. */
function toVerifiedDomains(value: unknown): VerifiedDomainRow[] {
  if (!Array.isArray(value)) return [];
  const rows: VerifiedDomainRow[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue;
    const record: Record<string, unknown> = entry as Record<string, unknown>;
    rows.push({
      domain: typeof record['domain'] === 'string' ? record['domain'] : undefined,
      status: typeof record['status'] === 'string' ? record['status'] : undefined,
      subuserAssociated: record['subuserAssociated'] === true,
    });
  }
  return rows;
}

/**
 * The single rule for "may this tenant put this address in the From header of bulk mail?".
 *
 * An address qualifies only if its domain is DKIM-verified for this tenant, or it is this tenant's
 * own address on the platform sending domain. Single-address ("click the link we emailed you")
 * verification is deliberately NOT enough: it proves the address is yours, but DMARC aligns on the
 * DOMAIN, so bulk mail from an address on a domain we cannot sign is filtered or rejected.
 *
 * The platform branch compares the tenant's own address rather than just the domain — the platform
 * domain is shared, so a domain-only test would let one tenant send as another.
 *
 * Every caller that decides a From address must use this function, so that an address which saves
 * is an address that sends.
 */
export function isSendableFromAddress(email: string, policy: FromAddressPolicy): boolean {
  const address = email.toLowerCase().trim();
  if (!address) return false;

  if (isSharedSendingAddress(address)) {
    return [policy.slug, ...(policy.formerSlugs ?? [])].some((slug) => isOwnSharedSendingAddress(address, slug));
  }

  const verified = verifiedDomainOf(address, policy);
  return verified !== undefined && (!policy.usesFreeTierSubuser || verified.subuserAssociated === true);
}

function verifiedDomainOf(address: string, policy: FromAddressPolicy): VerifiedDomainRow | undefined {
  const domain = address.toLowerCase().trim().split('@')[1];
  if (!domain) return undefined;
  return policy.verifiedDomains.find((d) => d.domain?.toLowerCase().trim() === domain && d.status === VERIFIED_STATUS);
}

/**
 * The message for an address whose domain is verified but not yet associated with the free-tier
 * subuser, or null when that is not what is wrong with it.
 */
export function freeTierSetupMessage(email: string, policy: FromAddressPolicy): string | null {
  if (isSharedSendingAddress(email) || !policy.usesFreeTierSubuser) return null;
  const verified = verifiedDomainOf(email, policy);
  if (!verified || verified.subuserAssociated === true) return null;
  return (
    `${verified.domain ?? 'Your domain'} is being set up for sending on the Free plan. If this takes more than a ` +
    'few minutes, open Workspace → Domain verification and select Check DNS records.'
  );
}

/** Load the tenant slug and verified-domain list the rule needs, for callers holding only a db handle. */
export async function loadFromAddressPolicy(db: Db, tenantId: string): Promise<FromAddressPolicy> {
  const [tenant, rows] = await Promise.all([
    db
      .selectFrom('tenants')
      .select(['slug', 'former_slugs', 'subscription_plan'])
      .where('id', '=', tenantId)
      .executeTakeFirst(),
    db
      .selectFrom('settings')
      .select(['key', 'value'])
      .where('tenant_id', '=', tenantId)
      .where('key', 'in', [VERIFIED_DOMAINS_KEY, API_KEY_KEY, SUBUSER_KEY])
      .execute(),
  ]);
  const stored = new Map(rows.map((row) => [row.key, row.value as unknown]));
  const isSet = (key: string): boolean => {
    const value = stored.get(key);
    return typeof value === 'string' && value.trim() !== '';
  };

  return {
    slug: tenant?.slug ?? null,
    formerSlugs: normFormerWorkspaceAddresses(tenant?.former_slugs).map((entry) => entry.slug),
    verifiedDomains: toVerifiedDomains(stored.get(VERIFIED_DOMAINS_KEY)),
    // The same choice the send jobs make (newsletter.handlers.ts, automation-mail.handlers.ts).
    usesFreeTierSubuser:
      (getPlanDef(tenant?.subscription_plan)?.key ?? 'free') === 'free' &&
      !isSet(API_KEY_KEY) &&
      !isSet(SUBUSER_KEY) &&
      !!env.sendgridFreeTierSubuser &&
      isValidSendgridKey(env.sendgridApiKey),
  };
}

/**
 * What to tell a user whose chosen From address fails the rule. Names both ways forward, because
 * "not allowed" without a next step is where people get stuck.
 */
export function unsendableFromAddressMessage(email: string, policy: FromAddressPolicy): string {
  if (isSharedSendingAddress(email)) {
    return 'That pplCRM sending address belongs to another workspace.';
  }
  const setup = freeTierSetupMessage(email, policy);
  if (setup) return setup;
  const domain = email.split('@')[1] ?? 'that domain';
  return (
    'Bulk email can only be sent from a domain you have verified, or from your own pplCRM sending ' +
    `address. Verify ${domain} under Workspace → Domain verification, or choose your pplCRM address and set this one as your Reply-to.`
  );
}
