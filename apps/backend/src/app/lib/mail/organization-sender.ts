import { publicOrgName } from '../public-tenant';
import { BaseRepository } from '../base.repo';

/** How a workspace appears on mail to its own supporters. */
export interface OrganizationSender {
  name: string;
  /** For the From header, ready to be quoted. */
  displayName: string;
  /** Their contact address, or null when they gave none. */
  replyTo: string | null;
}

/** Longer names are cut: an inbox shows about 25 characters of a sender. */
const MAX_SENDER_NAME = 60;

/** One address and nothing else, so that a stored setting cannot add recipients or headers. */
const SINGLE_ADDRESS = /^[^\s@<>",;:]+@[^\s@<>",;:]+\.[^\s@<>",;:]+$/;

/**
 * Safe inside a quoted display name. Quotes, backslashes, angle brackets and control characters would end
 * or break the header. An @ goes too, so that a name cannot pose as another address.
 */
export function senderName(name: string): string {
  return name
    .replace(/[\p{Cc}\p{Cf}"\\<>@]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_SENDER_NAME)
    .trim();
}

/** "via pplCRM" because the address in From is ours, whatever the name says. */
export async function loadOrganizationSender(tenantId: string): Promise<OrganizationSender> {
  const name = await publicOrgName(tenantId);
  const row = await BaseRepository.dbInstance
    .selectFrom('settings')
    .select('value')
    .where('tenant_id', '=', tenantId)
    .where('key', '=', 'organization.contact_email')
    .executeTakeFirst();
  const contact = typeof row?.value === 'string' ? row.value.trim() : '';
  return {
    name,
    displayName: `${senderName(name) || 'Your organization'} via pplCRM`,
    replyTo: SINGLE_ADDRESS.test(contact) ? contact : null,
  };
}
